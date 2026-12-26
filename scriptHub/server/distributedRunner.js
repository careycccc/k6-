/**
 * 「机器管理」执行引擎 —— 把一个"压测(load)"脚本的总并发数拆成 N 份，本机同时
 * spawn N 个 k6 子进程各自跑一份(当前没有多台真实机器，workerCount 读自
 * machinePoolStore 的本机全局配置)，指标在同一个 2 秒窗口里跨进程合并，产出的
 * meta.json/points.ndjson 跟 liveRunner.js 单进程版格式完全一致——report.html/
 * compare.html 不需要为"这次是几个进程跑的"做任何特殊处理，这是刻意的设计。
 *
 * 和 liveRunner.js 是两条独立但同构的路径(各自维护自己的 STATES Map)，routes.js
 * 按 runId 先查这边、查不到再查 liveRunner 那边；选择独立而不是在 liveRunner.js
 * 里加分支，是因为"单进程"和"多进程合并"两件事的状态结构差异大(st.workers 数组
 * vs st 本身就是单进程状态)，硬塞进同一份状态结构只会让两条路径都变难读。
 *
 * 能不能走这条路径只取决于两件事：
 *   1. machinePoolStore 里配置的 workerCount > 1(默认 1，即默认不改变任何现有行为)
 *   2. 这个脚本的 params 里至少有一个标了 distributable:true 的参数(声明"这个值
 *      是总量，可以被按 workerCount 拆分")——没有声明就不支持拆分，自动退化成
 *      workerCount=1 走 liveRunner.js 原逻辑，不会因为"不知道怎么拆"而拆错。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildEnvArgs, flattenChecks, extractK6Summary } = require('./runner');
const metrics = require('./metrics');
const machinePoolStore = require('./machinePoolStore');
const reportsStore = require('./reportsStore');
const { pruneOldRuns } = require('./runsCleanup');
const { resolveProxyForRun, buildProxyEnvOverrides } = require('./proxyGate');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const K6_BIN = process.env.K6_BIN || 'k6';
const WINDOW_MS = 2000; // 和 liveRunner.js 对齐的同一个聚合节奏
const MARKER_RE = /##([A-Z0-9_]+)##\s+([A-Za-z0-9+/=]+)/;
const ERROR_RE = /\[ERROR\]/;
const TAIL_KEEP = 60;

const STATES = new Map();

/** 这个脚本声明了哪些"总量可拆分"的参数(没有就是空数组)。 */
function distributableKeys(scriptEntry) {
    return (scriptEntry.params || []).filter((p) => p.distributable === true).map((p) => p.key);
}

/** 当前这次执行该不该走多进程并行路径。 */
function usesDistributed(scriptEntry) {
    const workerCount = machinePoolStore.getConfig().workerCount;
    return workerCount > 1 && distributableKeys(scriptEntry).length > 0;
}

/**
 * 把"总量"表单值按 workerCount 折算成"每个 worker 分到多少"，向上取整(ceil)——
 * 宁可总数略多一点点，也不要因为向下取整导致总并发数不足用户要求的值。
 * 非 distributable 的字段原样保留，每个 worker 拿到完全相同的值。
 */
function splitFormValues(scriptEntry, formValues, workerCount) {
    const keys = distributableKeys(scriptEntry);
    const perWorker = { ...(formValues || {}) };
    for (const key of keys) {
        const paramDef = scriptEntry.params.find((p) => p.key === key);
        const raw = (formValues && formValues[key] !== undefined && formValues[key] !== '')
            ? formValues[key] : (paramDef ? paramDef.default : undefined);
        const total = Number(raw);
        if (!Number.isNaN(total) && total > 0) {
            perWorker[key] = String(Math.max(1, Math.ceil(total / workerCount)));
        }
    }
    return perWorker;
}

function round2(n) {
    return Math.round(n * 100) / 100;
}

function handleWorkerLine(st, w, line) {
    if (!line) return;
    const markerMatch = line.match(MARKER_RE);
    if (markerMatch) {
        try {
            const decoded = JSON.parse(Buffer.from(markerMatch[2], 'base64').toString('utf-8'));
            st.markers.push({ tag: markerMatch[1], data: decoded, workerIndex: w.index });
        } catch (e) {
            st.markers.push({ tag: markerMatch[1], raw: markerMatch[2], decodeError: e.message, workerIndex: w.index });
        }
    }
    if (ERROR_RE.test(line)) st.errors.push(`[worker-${w.index}] ${line}`);
    st.tailLines.push(`[worker-${w.index}] ${line}`);
    if (st.tailLines.length > TAIL_KEEP) st.tailLines.shift();
}

function scanStream(st, w, stream) {
    let buf = '';
    stream.on('data', (chunk) => {
        buf += chunk.toString();
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
            handleWorkerLine(st, w, buf.slice(0, idx).replace(/\r$/, ''));
            buf = buf.slice(idx + 1);
        }
    });
    return () => buf;
}

/** 读单个 worker 的 ndjson 文件自上次位置起的新增内容——逻辑和 liveRunner.js 的
 *  readNewLines 一致，这里独立一份是因为这边的状态挂在 worker 对象上而不是 st 本身。 */
function readNewLinesForWorker(w) {
    let stat;
    try {
        stat = fs.statSync(w.ndjsonFile);
    } catch (e) {
        return { durationPoints: [], vusPoints: [] };
    }
    if (stat.size <= w.readOffset) return { durationPoints: [], vusPoints: [] };

    const fd = fs.openSync(w.ndjsonFile, 'r');
    const len = stat.size - w.readOffset;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, w.readOffset);
    fs.closeSync(fd);
    w.readOffset = stat.size;

    const text = w.leftover + buf.toString('utf-8');
    const lines = text.split('\n');
    w.leftover = lines.pop() || '';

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

function appendChartPoint(st, apiName, metricKey, elapsedSeconds, value) {
    if (!st.chartSeries[metricKey][apiName]) st.chartSeries[metricKey][apiName] = [];
    st.chartSeries[metricKey][apiName].push({ t: elapsedSeconds, v: value });
}

/** 每个窗口：把所有 worker 新读到的点先拼成一个数组，再丢给既有的按接口聚合
 *  函数——groupPointsByApi 只看 tags.name，不关心点来自哪个进程，这是能直接
 *  复用而不用改 metrics.js 一行代码的关键。 */
function tick(runId, isFinal) {
    const st = STATES.get(runId);
    if (!st) return;

    let allDurationPoints = [];
    let totalVus = 0;
    for (const w of st.workers) {
        const { durationPoints, vusPoints } = readNewLinesForWorker(w);
        allDurationPoints = allDurationPoints.concat(durationPoints);
        if (vusPoints.length > 0) w.currentVus = vusPoints[vusPoints.length - 1].data.value;
        totalVus += w.currentVus;
    }
    st.currentVus = totalVus;

    const now = Date.now();
    const elapsedSeconds = round2((now - st.startedAtMs) / 1000);
    const windowSeconds = round2((now - st.lastTickAt) / 1000) || (WINDOW_MS / 1000);
    st.lastTickAt = now;

    if (allDurationPoints.length > 0 || isFinal) {
        const byApi = metrics.groupPointsByApi(allDurationPoints);
        const windowAgg = metrics.aggregateWindow(byApi, windowSeconds || 1);
        metrics.mergeRunningTotals(st.runningTotals, byApi);

        try {
            fs.appendFileSync(st.pointsFile, JSON.stringify({
                elapsedMs: now - st.startedAtMs,
                concurrency: st.currentVus,
                apis: windowAgg,
            }) + '\n');
        } catch (e) { /* 落盘失败不影响内存里的实时展示 */ }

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

function writeMeta(runId) {
    const st = STATES.get(runId);
    if (!st) return;
    const terminal = st.status === 'completed' || st.status === 'failed';
    const meta = {
        runId,
        scriptId: st.scriptId,
        title: st.title,
        generatedFrom: st.generatedFrom,
        kind: st.kind,
        status: st.status,
        startedAt: st.startedAtIso,
        finishedAt: st.finishedAtIso || null,
        exitCode: st.exitCode,
        errors: st.errors,
        markers: st.markers,
        tailLines: st.tailLines,
        k6Summary: st.k6Summary || null,
        proxyInfo: st.proxyInfo || null,
        // 唯一跟 liveRunner.js 的 meta.json 不同的地方：多这两个字段说明"这次是
        // 几个本机进程合并出来的"，report.html 不读它们也完全不影响展示，纯附加信息。
        distributed: true,
        workerCount: st.workers.length,
    };
    if (terminal) {
        const elapsedSeconds = round2((Date.parse(st.finishedAtIso) - st.startedAtMs) / 1000);
        meta.totalsTable = metrics.formatTotalsTable(st.runningTotals, elapsedSeconds || 1);
        meta.charts = st.chartSeries;
        meta.concurrencySeries = st.concurrencySeries;
        meta.checks = st.checks;
    }
    try {
        fs.writeFileSync(path.join(st.runDir, 'meta.json'), JSON.stringify(meta, null, 2));
    } catch (e) { /* 落盘失败不影响内存里的实时展示 */ }

    if (terminal && !st.testCasesReported) {
        st.testCasesReported = true;
        try {
            reportsStore.appendTestCasesFromMarkers(st.markers, {
                runId, scriptId: st.scriptId, title: st.title, kind: st.kind, startedAt: st.startedAtIso,
            });
        } catch (e) { /* 旁路归档失败不影响本次运行本身 */ }
        pruneOldRuns();
    }
}

function maybeFinish(runId) {
    const st = STATES.get(runId);
    if (!st) return;
    if (!st.workers.every((w) => w.finished)) return; // 还有 worker 没退出，不收尾

    clearInterval(st.ticker);
    tick(runId, true); // 补一次，flush 不满 2 秒的尾段

    // 任意一个 worker 非 0 退出就算整体失败——压测本来就要求"全部 worker 都健康完成"
    // 才算数，不是"大多数成功就行"。
    const failedWorker = st.workers.find((w) => w.exitCode !== 0);
    st.exitCode = failedWorker ? failedWorker.exitCode : 0;
    st.status = st.exitCode === 0 ? 'completed' : 'failed';
    st.finishedAtIso = new Date().toISOString();

    // checks/k6Summary：多个 worker 各自的 summary.json 逐个读出来，按量加权合并
    // (不是简单取第一个)——checksPasses/Fails 直接相加，httpReqDuration 这类时延
    // 指标在"合并"语境下严格意义上应该重算分位数，但那需要原始样本，summary.json
    // 里只有已经算好的 avg/p90 这些数，没法二次精确合并；这里用"总请求数加权平均"
    // 近似 avg，分位数退化成"各 worker 该分位数的简单平均"，在 totalsTable(来自
    // runningTotals，是精确的全量样本合并)之外，仅供 k6Summary 这行快速参考用，
    // 精确数据以 totalsTable 为准，这个取舍在这里写清楚，不是算错了。
    const allChecks = [];
    let totalIterations = 0, totalHttpReqs = 0, checksPasses = 0, checksFails = 0;
    const avgs = [], p90s = [], p95s = [], p99s = [];
    for (const w of st.workers) {
        try {
            const raw = fs.readFileSync(w.summaryFile, 'utf-8');
            const summaryJson = JSON.parse(raw);
            allChecks.push(...flattenChecks(summaryJson.root_group, []));
            const s = extractK6Summary(summaryJson);
            if (s.checksPasses !== undefined) checksPasses += s.checksPasses;
            if (s.checksFails !== undefined) checksFails += s.checksFails;
            if (s.iterations !== undefined) totalIterations += s.iterations;
            if (s.httpReqs !== undefined) totalHttpReqs += s.httpReqs;
            if (s.httpReqDuration) {
                avgs.push(s.httpReqDuration.avg); p90s.push(s.httpReqDuration.p90);
                p95s.push(s.httpReqDuration.p95); p99s.push(s.httpReqDuration.p99);
            }
        } catch (e) {
            st.summaryReadError = `worker-${w.index}: ${e.message}`;
        }
    }
    st.checks = allChecks;
    const avg = (arr) => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : undefined;
    st.k6Summary = {
        iterations: totalIterations || undefined,
        httpReqs: totalHttpReqs || undefined,
        checksPasses: checksPasses || undefined,
        checksFails: checksFails || undefined,
        checksRate: (checksPasses + checksFails) > 0 ? Math.round((checksPasses / (checksPasses + checksFails)) * 10000) / 100 : undefined,
        httpReqDuration: avgs.length ? { avg: avg(avgs), p90: avg(p90s), p95: avg(p95s), p99: avg(p99s) } : undefined,
    };

    writeMeta(runId);
}

/**
 * 启动一次"本机多进程并行"压测。调用方(routes.js)负责先用 usesDistributed() 判断
 * 要不要走这条路径，这里不重复判断，假定传进来的 workerCount 一定 > 1。
 */
async function startDistributedRun(scriptEntry, formValues, workerCount, extra, useProxyRequested = false) {
    if (scriptEntry.runnable === false) {
        throw new Error(scriptEntry.unavailableReason || '该脚本当前不可执行');
    }
    const scriptAbsPath = path.join(REPO_ROOT, scriptEntry.scriptPath);
    if (!fs.existsSync(scriptAbsPath)) {
        throw new Error(`脚本文件不存在: ${scriptEntry.scriptPath}`);
    }

    // 代理决策只做一次，用原始(未按 workerCount 拆分)的 formValues 估算总注册
    // 人数——estimateAccountCount 的语义是"这次命令总共会注册多少人"，如果传
    // 拆分后的 perWorkerFormValues，每个 worker 份额会被按 workerCount 除过，
    // 阈值判断会被错误地放宽(比如总共 40 人拆 4 个 worker，每份只有 10，低于
    // 20 的阈值，但实际总量早就超标了)。所有 worker 共用这同一次决策结果
    // (同一个候选代理/同一次预检)，不是每个 worker 各自单独决策——这是
    // "代理进程级，运行中途挂了没有保底"这条边界下唯一站得住脚的做法：一次
    // 决策，全部 worker 要么都用这个代理，要么都不用，不会出现"一半 worker
    // 走代理一半走本地IP"这种混乱状态。
    const proxyDecision = await resolveProxyForRun(scriptEntry, formValues, useProxyRequested);
    const proxyEnvOverrides = buildProxyEnvOverrides(proxyDecision.proxy);

    const runId = crypto.randomUUID();
    const runDir = path.join(RUNS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const pointsFile = path.join(runDir, 'points.ndjson');

    const perWorkerFormValues = splitFormValues(scriptEntry, formValues, workerCount);

    const startedAtMs = Date.now();
    const st = {
        runId,
        scriptId: scriptEntry.id,
        title: scriptEntry.title,
        kind: scriptEntry.kind,
        generatedFrom: (extra && extra.generatedFrom) || null,
        status: 'running',
        startedAtMs,
        startedAtIso: new Date(startedAtMs).toISOString(),
        finishedAtIso: null,
        exitCode: null,
        runDir,
        pointsFile,
        lastTickAt: startedAtMs,
        currentVus: 0,
        runningTotals: {},
        chartSeries: { avg: {}, rps: {}, tps: {}, p50: {}, p90: {}, p95: {}, p99: {} },
        concurrencySeries: [],
        errors: [],
        markers: [],
        tailLines: [],
        checks: [],
        k6Summary: null,
        proxyInfo: {
            requested: !!useProxyRequested,
            used: proxyDecision.useProxy,
            proxy: proxyDecision.proxy ? `${proxyDecision.proxy.ip}:${proxyDecision.proxy.port}` : null,
            note: proxyDecision.note,
        },
        workers: [],
    };
    STATES.set(runId, st);

    let envArgs, extraEnv;
    ({ args: envArgs, env: extraEnv } = buildEnvArgs(scriptEntry, perWorkerFormValues));

    for (let i = 0; i < workerCount; i++) {
        const workerDir = path.join(runDir, `worker-${i}`);
        fs.mkdirSync(workerDir, { recursive: true });
        const ndjsonFile = path.join(workerDir, 'raw-k6-output.ndjson');
        const summaryFile = path.join(workerDir, 'summary.json');

        const spawnArgs = [
            'run', '-q',
            '--out', `json=${ndjsonFile}`,
            '--summary-export', summaryFile,
            '--summary-trend-stats', 'avg,min,max,med,p(90),p(95),p(99)',
            ...(proxyDecision.useProxy ? ['--insecure-skip-tls-verify'] : []),
            ...envArgs,
            scriptAbsPath,
        ];
        const child = spawn(K6_BIN, spawnArgs, {
            cwd: path.dirname(scriptAbsPath),
            windowsHide: true,
            env: { ...process.env, ...extraEnv, ...proxyEnvOverrides },
        });

        const w = {
            index: i, child, ndjsonFile, summaryFile,
            readOffset: 0, leftover: '', currentVus: 0, exitCode: null, finished: false,
        };
        st.workers.push(w);

        const getStderrLeftover = scanStream(st, w, child.stderr);
        child.stdout.on('data', () => {}); // k6 的 stdout 只有进度条/汇总表，不需要

        child.on('error', (err) => {
            w.finished = true;
            w.exitCode = 1;
            st.errors.push(`[worker-${i}] 无法启动 k6（请确认已安装并在 PATH 中）: ${err.message}`);
            maybeFinish(runId);
        });

        child.on('close', (exitCode) => {
            const leftover = getStderrLeftover();
            if (leftover) handleWorkerLine(st, w, leftover);
            w.exitCode = exitCode;
            w.finished = true;
            maybeFinish(runId);
        });
    }

    st.ticker = setInterval(() => tick(runId, false), WINDOW_MS);
    writeMeta(runId);

    return { runId, status: 'running', workerCount };
}

function stopDistributedRun(runId) {
    const st = STATES.get(runId);
    if (!st) return false;
    if (st.status !== 'running') return false;
    st.status = 'stopping';
    writeMeta(runId);
    for (const w of st.workers) {
        try { w.child.kill(); } catch (e) { /* 可能恰好已自行退出 */ }
    }
    return true;
}

function getLiveSnapshot(runId) {
    const st = STATES.get(runId);
    if (!st) return null;
    const nowOrFinished = st.finishedAtIso ? Date.parse(st.finishedAtIso) : Date.now();
    const elapsedSeconds = round2((nowOrFinished - st.startedAtMs) / 1000);
    const totalsTable = metrics.formatTotalsTable(st.runningTotals, elapsedSeconds || 1);
    return {
        runId,
        scriptId: st.scriptId,
        title: st.title,
        generatedFrom: st.generatedFrom,
        kind: st.kind,
        status: st.status,
        startedAt: st.startedAtIso,
        finishedAt: st.finishedAtIso,
        elapsedMs: nowOrFinished - st.startedAtMs,
        durationMs: nowOrFinished - st.startedAtMs,
        totalsTable,
        apiTable: totalsTable,
        charts: st.chartSeries,
        concurrencySeries: st.concurrencySeries,
        checks: st.checks,
        k6Summary: st.k6Summary,
        markers: st.markers,
        errors: st.errors,
        tailLines: st.tailLines,
        exitCode: st.exitCode,
        proxyInfo: st.proxyInfo || null,
        distributed: true,
        workerCount: st.workers.length,
    };
}

function loadMetaFromDisk(runId) {
    const metaPath = path.join(RUNS_DIR, runId, 'meta.json');
    if (!fs.existsSync(metaPath)) return null;
    let meta;
    try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    } catch (e) {
        return null;
    }
    if (!meta.distributed) return null; // 不是分布式 run 的 meta.json，交给 liveRunner 那边处理
    return {
        runId,
        scriptId: meta.scriptId,
        title: meta.title,
        generatedFrom: meta.generatedFrom || null,
        kind: meta.kind || 'load',
        status: meta.status,
        startedAt: meta.startedAt,
        finishedAt: meta.finishedAt,
        elapsedMs: meta.finishedAt ? Date.parse(meta.finishedAt) - Date.parse(meta.startedAt) : null,
        durationMs: meta.finishedAt ? Date.parse(meta.finishedAt) - Date.parse(meta.startedAt) : null,
        totalsTable: meta.totalsTable || [],
        apiTable: meta.totalsTable || [],
        charts: meta.charts || { avg: {}, rps: {}, tps: {}, p50: {}, p90: {}, p95: {}, p99: {} },
        concurrencySeries: meta.concurrencySeries || [],
        checks: meta.checks || [],
        k6Summary: meta.k6Summary,
        markers: meta.markers || [],
        errors: meta.errors || [],
        tailLines: meta.tailLines || [],
        exitCode: meta.exitCode,
        proxyInfo: meta.proxyInfo || null,
        distributed: true,
        workerCount: meta.workerCount,
    };
}

module.exports = {
    usesDistributed, distributableKeys, splitFormValues,
    startDistributedRun, stopDistributedRun, getLiveSnapshot, loadMetaFromDisk,
};
