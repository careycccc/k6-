/**
 * "压测(load)"类脚本的异步执行引擎 —— 对应设计方案二期的 liveRunner。
 *
 * 和 runner.js(同步、等脚本跑完才返回) 的区别：这里 spawn 后立刻返回 runId，
 * 后台用 2 秒一次的 ticker tail k6 `--out json` 的增量输出，按 RunnerGo 同款算法
 * (metrics.js)聚合成"按接口分组的时间序列 + 永不清零的汇总表"，供 report.html
 * 每 3 秒轮询展示——这个 2 秒聚合 / 3 秒前端轮询的节奏是从 RunnerGo 源码实测出来的
 * 真实经验值，不是我们自己拍的。
 *
 * 持久化（和 runner.js 用完即删的临时文件不同，这里是"报告"本身，要留着）：
 *   scriptHub/runs/<runId>/
 *     meta.json           状态/标题/起止时间/exitCode/k6Summary/错误
 *     points.ndjson        每 2 秒一行的聚合桶(前端轮询实际读的就是这些桶的累计)
 *     raw-k6-output.ndjson  k6 --out json 的原始流式输出(留底，供以后重新计算用)
 *     summary.json          k6 --summary-export 的原始内容
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { flattenChecks, extractK6Summary } = require('./runner');
const metrics = require('./metrics');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const K6_BIN = process.env.K6_BIN || 'k6';
const WINDOW_MS = 2000; // 聚合窗口：对齐 RunnerGo collector 的 2 秒 ticker
const ERROR_RE = /\[ERROR\]/;
const TAIL_KEEP = 60;

// runId -> 运行中/已完成的状态对象（进程退出后也留在内存里，直到服务重启）
const STATES = new Map();

function buildEnvArgs(scriptEntry, formValues) {
    const args = [];
    for (const p of scriptEntry.params) {
        const val = formValues && formValues[p.key] !== undefined && formValues[p.key] !== ''
            ? formValues[p.key]
            : p.default;
        if (val === undefined || val === null || val === '') continue;
        args.push('-e', `${p.key}=${val}`);
    }
    return args;
}

function writeMeta(runId) {
    const st = STATES.get(runId);
    if (!st) return;
    const terminal = st.status === 'completed' || st.status === 'failed';
    const meta = {
        runId,
        scriptId: st.scriptId,
        title: st.title,
        generatedFrom: st.generatedFrom,
        kind: 'load',
        status: st.status,
        startedAt: st.startedAtIso,
        finishedAt: st.finishedAtIso || null,
        exitCode: st.exitCode,
        errors: st.errors,
        k6Summary: st.k6Summary || null,
    };
    // 跑完/失败后把完整快照也落进 meta.json：服务重启后没有内存状态时，
    // 报告页/对比页仍然能直接从这份文件读到最终结果，不用重新解析 points.ndjson。
    if (terminal) {
        const elapsedSeconds = round2((Date.parse(st.finishedAtIso) - st.startedAtMs) / 1000);
        meta.totalsTable = metrics.formatTotalsTable(st.runningTotals, elapsedSeconds || 1);
        meta.charts = st.chartSeries;
        meta.concurrencySeries = st.concurrencySeries;
        meta.checks = st.checks;
    }
    try {
        fs.writeFileSync(path.join(st.runDir, 'meta.json'), JSON.stringify(meta, null, 2));
    } catch (e) {
        // 落盘失败不影响内存里的实时展示
    }
}

// groupPointsByApi 已提到 metrics.js 作为共享实现(runner.js 的一期同步执行也要用)，
// 这里不再重复定义，直接用下面 require 进来的 metrics.groupPointsByApi。

function appendChartPoint(st, apiName, metricKey, elapsedSeconds, value) {
    if (!st.chartSeries[metricKey][apiName]) st.chartSeries[metricKey][apiName] = [];
    st.chartSeries[metricKey][apiName].push({ t: elapsedSeconds, v: value });
}

/**
 * 读 ndjsonFile 自 st.readOffset 起的新增内容，解析出完整行（不完整的尾行留到下次），
 * 返回本次新读到的 http_req_duration / vus 两类 Point。
 */
function readNewLines(st) {
    let stat;
    try {
        stat = fs.statSync(st.ndjsonFile);
    } catch (e) {
        return { durationPoints: [], vusPoints: [] };
    }
    if (stat.size <= st.readOffset) return { durationPoints: [], vusPoints: [] };

    const fd = fs.openSync(st.ndjsonFile, 'r');
    const len = stat.size - st.readOffset;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.readOffset);
    fs.closeSync(fd);
    st.readOffset = stat.size;

    const text = st.leftover + buf.toString('utf-8');
    const lines = text.split('\n');
    st.leftover = lines.pop() || ''; // 最后一段可能不完整，留到下次

    const durationPoints = [];
    const vusPoints = [];
    for (const line of lines) {
        if (!line) continue;
        let obj;
        try {
            obj = JSON.parse(line);
        } catch (e) {
            continue;
        }
        if (obj.type !== 'Point') continue;
        if (obj.metric === 'http_req_duration') durationPoints.push(obj);
        else if (obj.metric === 'vus') vusPoints.push(obj);
    }
    return { durationPoints, vusPoints };
}

function tick(runId, isFinal) {
    const st = STATES.get(runId);
    if (!st) return;

    const { durationPoints, vusPoints } = readNewLines(st);
    if (vusPoints.length > 0) {
        st.currentVus = vusPoints[vusPoints.length - 1].data.value;
    }

    const now = Date.now();
    const elapsedSeconds = round2((now - st.startedAtMs) / 1000);
    const windowSeconds = round2((now - st.lastTickAt) / 1000) || (WINDOW_MS / 1000);
    st.lastTickAt = now;

    if (durationPoints.length > 0 || isFinal) {
        const byApi = metrics.groupPointsByApi(durationPoints);
        const windowAgg = metrics.aggregateWindow(byApi, windowSeconds || 1);
        metrics.mergeRunningTotals(st.runningTotals, byApi);

        // 持久化这一个时间桶（供以后重新渲染/二次分析用）
        try {
            fs.appendFileSync(st.pointsFile, JSON.stringify({
                elapsedMs: now - st.startedAtMs,
                concurrency: st.currentVus,
                apis: windowAgg,
            }) + '\n');
        } catch (e) { /* 忽略落盘失败，不影响内存里的实时展示 */ }

        // 累计到内存里的图表序列（前端每次轮询拿到的是全量历史点，不是增量）
        for (const apiName of Object.keys(windowAgg)) {
            const a = windowAgg[apiName];
            appendChartPoint(st, apiName, 'avg', elapsedSeconds, a.avg);
            appendChartPoint(st, apiName, 'rps', elapsedSeconds, a.rps);
            appendChartPoint(st, apiName, 'tps', elapsedSeconds, a.tps);
            appendChartPoint(st, apiName, 'p50', elapsedSeconds, a.p50);
            appendChartPoint(st, apiName, 'p90', elapsedSeconds, a.p90);
            appendChartPoint(st, apiName, 'p95', elapsedSeconds, a.p95);
            appendChartPoint(st, apiName, 'p99', elapsedSeconds, a.p99);
        }
        st.concurrencySeries.push({ t: elapsedSeconds, v: st.currentVus });
    }
}

function round2(n) {
    return Math.round(n * 100) / 100;
}

function handleStderrLine(st, line) {
    if (!line) return;
    if (ERROR_RE.test(line)) st.errors.push(line);
    st.tailLines.push(line);
    if (st.tailLines.length > TAIL_KEEP) st.tailLines.shift();
}

/**
 * 启动一个压测类脚本，不等待完成，立刻返回 {runId, status}。
 * @param {object} extra 可选，目前只用到 generatedFrom —— 当这次运行是"压测计划"
 *   点执行触发的(而不是脚本卡片直接点执行)，记一下是哪个 planId 生成的，
 *   给运行记录列表/报告页标注"这次运行来自哪个计划"用，不影响执行逻辑本身。
 */
function startLoadRun(scriptEntry, formValues, extra) {
    if (scriptEntry.runnable === false) {
        throw new Error(scriptEntry.unavailableReason || '该脚本当前不可执行');
    }

    const scriptAbsPath = path.join(REPO_ROOT, scriptEntry.scriptPath);
    if (!fs.existsSync(scriptAbsPath)) {
        throw new Error(`脚本文件不存在: ${scriptEntry.scriptPath}`);
    }

    const runId = crypto.randomUUID();
    const runDir = path.join(RUNS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });

    const ndjsonFile = path.join(runDir, 'raw-k6-output.ndjson');
    const pointsFile = path.join(runDir, 'points.ndjson');
    const summaryFile = path.join(runDir, 'summary.json');

    const envArgs = buildEnvArgs(scriptEntry, formValues);
    const k6Args = [
        'run', '-q',
        '--out', `json=${ndjsonFile}`,
        '--summary-export', summaryFile,
        '--summary-trend-stats', 'avg,min,max,med,p(90),p(95),p(99)',
        ...envArgs,
        scriptAbsPath,
    ];

    const startedAtMs = Date.now();
    const child = spawn(K6_BIN, k6Args, { cwd: path.dirname(scriptAbsPath), windowsHide: true });

    const st = {
        runId,
        scriptId: scriptEntry.id,
        title: scriptEntry.title,
        generatedFrom: (extra && extra.generatedFrom) || null,
        status: 'running',
        startedAtMs,
        startedAtIso: new Date(startedAtMs).toISOString(),
        finishedAtIso: null,
        exitCode: null,
        runDir,
        ndjsonFile,
        pointsFile,
        summaryFile,
        readOffset: 0,
        leftover: '',
        lastTickAt: startedAtMs,
        currentVus: 0,
        runningTotals: {},
        chartSeries: { avg: {}, rps: {}, tps: {}, p50: {}, p90: {}, p95: {}, p99: {} },
        concurrencySeries: [],
        errors: [],
        tailLines: [],
        checks: [],
        k6Summary: null,
        child,
    };
    STATES.set(runId, st);
    writeMeta(runId);

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString();
        let idx;
        while ((idx = stderrBuf.indexOf('\n')) >= 0) {
            handleStderrLine(st, stderrBuf.slice(0, idx).replace(/\r$/, ''));
            stderrBuf = stderrBuf.slice(idx + 1);
        }
    });
    child.stdout.on('data', () => {});

    st.ticker = setInterval(() => tick(runId, false), WINDOW_MS);

    child.on('error', (err) => {
        st.status = 'failed';
        st.errors.push(`无法启动 k6: ${err.message}`);
        clearInterval(st.ticker);
        st.finishedAtIso = new Date().toISOString();
        writeMeta(runId);
    });

    child.on('close', (exitCode) => {
        clearInterval(st.ticker);
        if (stderrBuf) handleStderrLine(st, stderrBuf);
        tick(runId, true); // 补一次，flush 不满 2 秒的尾段

        st.exitCode = exitCode;
        st.status = exitCode === 0 ? 'completed' : 'failed';
        st.finishedAtIso = new Date().toISOString();

        try {
            const raw = fs.readFileSync(summaryFile, 'utf-8');
            const summaryJson = JSON.parse(raw);
            st.checks = flattenChecks(summaryJson.root_group, []);
            st.k6Summary = extractK6Summary(summaryJson);
        } catch (e) {
            st.summaryReadError = e.message;
        }

        writeMeta(runId);
    });

    return { runId, status: 'running' };
}

/**
 * 终止一个正在运行的压测(对应 RunnerGo"自动化测试计划可以手动停止")。
 * 立刻把状态标成 'stopping' 并持久化，这样用户点按钮后几乎立刻就能在轮询里
 * 看到反馈，不用等到进程真正退出那个空档期还显示"运行中"；k6 收到终止信号后
 * 会尽快退出，既有的 child.on('close') 收尾逻辑会正常触发(exitCode 非 0 或
 * 被信号杀死时都会落到 'failed' 分支)，不需要在这里重复处理。
 * @returns {boolean} 是否成功发出终止请求(找不到这个 run，或它已经结束，返回 false)
 */
function stopRun(runId) {
    const st = STATES.get(runId);
    if (!st) return false;
    if (st.status !== 'running') return false; // 已经是 completed/failed/stopping，不用重复处理
    st.status = 'stopping';
    writeMeta(runId);
    try {
        st.child.kill();
    } catch (e) {
        // 进程可能恰好在这一瞬间已经自行退出，kill 失败不影响最终状态——close 事件会兜底。
    }
    return true;
}

/**
 * 供 /api/runs/:id/live 轮询用：返回该 run 当前的全量快照（不是增量）。
 */
function getLiveSnapshot(runId) {
    const st = STATES.get(runId);
    if (!st) return null;
    const elapsedSeconds = round2(((st.finishedAtIso ? Date.parse(st.finishedAtIso) : Date.now()) - st.startedAtMs) / 1000);
    return {
        runId,
        scriptId: st.scriptId,
        title: st.title,
        generatedFrom: st.generatedFrom,
        kind: 'load',
        status: st.status,
        startedAt: st.startedAtIso,
        finishedAt: st.finishedAtIso,
        elapsedMs: Date.now() - st.startedAtMs,
        totalsTable: metrics.formatTotalsTable(st.runningTotals, elapsedSeconds || 1),
        charts: st.chartSeries,
        concurrencySeries: st.concurrencySeries,
        checks: st.checks,
        k6Summary: st.k6Summary,
        errors: st.errors,
        tailLines: st.tailLines,
        exitCode: st.exitCode,
    };
}

/** 列出全部内存里的 load 运行记录（服务重启后内存清空，靠各自 meta.json 兜底，见 routes.js）。 */
function listInMemoryRuns() {
    return Array.from(STATES.keys());
}

/**
 * 服务重启后内存状态清空时的兜底：直接读磁盘上的 meta.json。
 * 只有"跑完/失败"的 run 才会被 writeMeta 写全量快照(totalsTable/charts)，
 * 重启前还在运行中的 run 在磁盘上只有起始信息，这里如实返回 status 不还原实时数据。
 */
function loadMetaFromDisk(runId) {
    const metaPath = path.join(RUNS_DIR, runId, 'meta.json');
    if (!fs.existsSync(metaPath)) return null;
    try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        return {
            runId,
            scriptId: meta.scriptId,
            title: meta.title,
            generatedFrom: meta.generatedFrom || null,
            kind: 'load',
            status: meta.status,
            startedAt: meta.startedAt,
            finishedAt: meta.finishedAt,
            elapsedMs: meta.finishedAt ? Date.parse(meta.finishedAt) - Date.parse(meta.startedAt) : null,
            totalsTable: meta.totalsTable || [],
            charts: meta.charts || { avg: {}, rps: {}, tps: {}, p50: {}, p90: {}, p95: {}, p99: {} },
            concurrencySeries: meta.concurrencySeries || [],
            checks: meta.checks || [],
            k6Summary: meta.k6Summary,
            errors: meta.errors || [],
            tailLines: [],
            exitCode: meta.exitCode,
        };
    } catch (e) {
        return null;
    }
}

module.exports = { startLoadRun, stopRun, getLiveSnapshot, listInMemoryRuns, loadMetaFromDisk, RUNS_DIR };
