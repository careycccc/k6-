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
 *
 * ⭐2026-12-14 扩展：不再只服务 kind==='load'。判定逻辑统一收在下面
 * usesLiveEngine()这一个函数里，不是在每个脚本条目上手动加开关——用户原话
 * "所有的业务接口都需要，这个应该可以提取到一个公共的功能"：create/seed
 * 这两类本质都是"真实调业务接口"的脚本(和 verify 类"只读查询"、kind==='load'
 * 单独已有整页报告不一样)，只要不是 Node Runner 包装器(没有 k6 --out 这份
 * HTTP 明细数据可画)，默认全部走这条异步路径，不需要逐个脚本登记。真遇到
 * 某个脚本不适合(比如完全不发真实 HTTP 请求)，在它的注册表条目上加
 * `liveMetrics: false` 单独关掉即可，不需要反向维护一份"开启名单"。
 * kind 如实存 scriptEntry.kind(不再硬编码 'load')，report.html/runs.html
 * 原有"只有 kind==='load' 才能看报告/勾选对比"的判断不用动——它们本来就是
 * 按 kind 分支，不是按"是不是走的这条引擎"分支。
 * 同时补齐了 runner.js 同步路径已有、但这里之前没有的两样东西：
 *   1. buildEnvArgs 改成直接复用 runner.js 的实现(含 node-flag/node-env 两种
 *      风格)——之前这里自己写的简化版只认 k6-env 一种风格，真遇到用 node-env
 *      风格传密码类参数的脚本，会错误地把它们当成 -e CLI 参数，反而把敏感值
 *      暴露到进程列表里，比直接复用更不安全。
 *   2. 扫描 stdout 取 ##TAG## 业务标记(Node Runner 脚本的结论载体)——原来
 *      只扫 stderr，是因为 load 类压测脚本从不产出这类标记，没必要。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { flattenChecks, extractK6Summary, buildEnvArgs } = require('./runner');
const metrics = require('./metrics');
const reportsStore = require('./reportsStore');
const { pruneOldRuns } = require('./runsCleanup');
const { resolveProxyForRun, buildProxyEnvOverrides } = require('./proxyGate');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const K6_BIN = process.env.K6_BIN || 'k6';
const WINDOW_MS = 2000; // 聚合窗口：对齐 RunnerGo collector 的 2 秒 ticker
const MARKER_RE = /##([A-Z0-9_]+)##\s+([A-Za-z0-9+/=]+)/;
const ERROR_RE = /\[ERROR\]/;
const TAIL_KEEP = 60;
// ARUPI 批量卖单(adminBatchSell.test.js)专属：日志行 "[ArupiAdminSell] 会员xxx
// 卖出成功 amount=xxx ..." 里的金额，跑完后汇总打印一行方便用户一键复制——不是
// 通用机制，认准这一个脚本固定打的日志前缀；如果以后改了这行文案，要同步改这里。
const SELL_AMOUNT_RE = /\[ArupiAdminSell\].*?amount=(\d+(?:\.\d+)?)/;

// runId -> 运行中/已完成的状态对象（进程退出后也留在内存里，直到服务重启）
const STATES = new Map();

/**
 * 统一判定一个脚本条目该不该走这条异步引擎(供 routes.js 的 /run 分流用)，
 * 不是在每个脚本条目上手动加 liveMetrics:true 这种正向开关清单。
 *   - kind==='load'：一直都是(压测类，整页 report.html)。
 *   - kind==='create'/'seed' 且不是 Node Runner：默认打开——这两类都是真实
 *     调业务接口的脚本，Node Runner 没有 k6 --out 这份 HTTP 明细数据可画，
 *     开了也是空图表，所以排除。
 *   - kind==='verify'：默认不开——这类是"只读查询/核对"脚本，跟"边跑边看
 *     业务接口性能"这个场景不是一回事。
 *   - 任何 kind 显式声明 liveMetrics:false，都能把上面两条默认规则压下去；
 *     显式声明 liveMetrics:true 则能让默认不开的 kind(比如 verify)也走这条路。
 */
function usesLiveEngine(entry) {
    if (entry.liveMetrics === false) return false;
    if (entry.liveMetrics === true) return true;
    if (entry.kind === 'load') return true;
    if ((entry.kind === 'create' || entry.kind === 'seed') && entry.execMode !== 'node') return true;
    return false;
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

    // 报告管理归档 + 运行记录清理：只在跑完/失败这一刻做一次，不是每次 tick 的
    // writeMeta(running 态也会频繁调这个函数)都做；st.testCasesReported 防止
    // error/close 两个事件理论上都可能触发 terminal 分支时重复写一遍报告。
    if (terminal && !st.testCasesReported) {
        st.testCasesReported = true;
        try {
            reportsStore.appendTestCasesFromMarkers(st.markers, {
                runId, scriptId: st.scriptId, title: st.title, kind: st.kind, startedAt: st.startedAtIso,
            });
        } catch (e) {
            // 报告管理是旁路归档，失败不影响这次运行本身的实时展示/落盘。
        }
        pruneOldRuns();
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

function handleLine(st, line) {
    if (!line) return;
    const markerMatch = line.match(MARKER_RE);
    if (markerMatch) {
        try {
            const decoded = JSON.parse(Buffer.from(markerMatch[2], 'base64').toString('utf-8'));
            st.markers.push({ tag: markerMatch[1], data: decoded });
        } catch (e) {
            st.markers.push({ tag: markerMatch[1], raw: markerMatch[2], decodeError: e.message });
        }
    }
    if (ERROR_RE.test(line)) st.errors.push(line);
    const sellAmountMatch = line.match(SELL_AMOUNT_RE);
    if (sellAmountMatch) st.sellAmounts.push(sellAmountMatch[1]);
    st.tailLines.push(line);
    if (st.tailLines.length > TAIL_KEEP) st.tailLines.shift();
}

/**
 * 按行缓冲一个流(stderr/stdout)，每收满一行就调 handleLine。和 runner.js 的
 * scanStream 是同一套逻辑(这里独立一份，不跨文件共享，原因同 ERROR_RE/TAIL_KEEP
 * 已有的重复——两边各自独立可读，不为了"不重复"引入跨文件耦合)。
 * @returns {() => string} 取当前残留的不完整尾行，收尾时再 flush 一次
 */
function scanStream(st, stream) {
    let buf = '';
    stream.on('data', (chunk) => {
        buf += chunk.toString();
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
            handleLine(st, buf.slice(0, idx).replace(/\r$/, ''));
            buf = buf.slice(idx + 1);
        }
    });
    return () => buf;
}

/**
 * 启动一个压测类脚本，不等待完成，立刻返回 {runId, status}。
 * @param {object} extra 可选，目前只用到 generatedFrom —— 当这次运行是"压测计划"
 *   点执行触发的(而不是脚本卡片直接点执行)，记一下是哪个 planId 生成的，
 *   给运行记录列表/报告页标注"这次运行来自哪个计划"用，不影响执行逻辑本身。
 */
async function startLoadRun(scriptEntry, formValues, extra, useProxyRequested = false) {
    if (scriptEntry.runnable === false) {
        throw new Error(scriptEntry.unavailableReason || '该脚本当前不可执行');
    }

    const scriptAbsPath = path.join(REPO_ROOT, scriptEntry.scriptPath);
    if (!fs.existsSync(scriptAbsPath)) {
        throw new Error(`脚本文件不存在: ${scriptEntry.scriptPath}`);
    }

    // 和 runner.js 同步路径一样，代理决策（代理池测速 + 目标域名预检）必须在
    // spawn 之前做完，所以这个函数本身要是 async——它的调用方(routes.js)本来
    // 就同步返回 {runId, status:'running'} 不等待跑完，这里多等一次代理决策
    // 并不违背"立刻返回"的设计初衷，只是把"立刻"从"瞬间"变成"几百毫秒~几秒"。
    const proxyDecision = await resolveProxyForRun(scriptEntry, formValues, useProxyRequested);
    const proxyEnvOverrides = buildProxyEnvOverrides(proxyDecision.proxy);

    const runId = crypto.randomUUID();
    const runDir = path.join(RUNS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });

    const ndjsonFile = path.join(runDir, 'raw-k6-output.ndjson');
    const pointsFile = path.join(runDir, 'points.ndjson');
    const summaryFile = path.join(runDir, 'summary.json');

    let envArgs, extraEnv;
    ({ args: envArgs, env: extraEnv } = buildEnvArgs(scriptEntry, formValues));

    const execMode = scriptEntry.execMode || 'k6'; // 'k6' | 'node'
    const isNodeRunner = execMode === 'node';
    let bin, spawnArgs;
    if (isNodeRunner) {
        // Node Runner 包装器：没有 k6 --out/--summary-export 这类 CLI 参数，
        // ndjsonFile/summaryFile 这两个文件永远不会被写入——points/apiTable/
        // checks/k6Summary 如实保持空，结论完全靠它自己打的 ##TAG##/[ERROR] 行。
        bin = process.execPath;
        spawnArgs = [scriptAbsPath, ...envArgs];
    } else {
        bin = K6_BIN;
        spawnArgs = [
            'run', '-q',
            '--out', `json=${ndjsonFile}`,
            '--summary-export', summaryFile,
            '--summary-trend-stats', 'avg,min,max,med,p(90),p(95),p(99)',
            ...(proxyDecision.useProxy ? ['--insecure-skip-tls-verify'] : []),
            ...envArgs,
            scriptAbsPath,
        ];
    }

    const startedAtMs = Date.now();
    const child = spawn(bin, spawnArgs, {
        cwd: path.dirname(scriptAbsPath),
        windowsHide: true,
        env: { ...process.env, ...extraEnv, ...proxyEnvOverrides },
    });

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
        markers: [],
        tailLines: [],
        sellAmounts: [],
        checks: [],
        k6Summary: null,
        proxyInfo: {
            requested: !!useProxyRequested,
            used: proxyDecision.useProxy,
            proxy: proxyDecision.proxy ? `${proxyDecision.proxy.ip}:${proxyDecision.proxy.port}` : null,
            note: proxyDecision.note,
        },
        child,
    };
    STATES.set(runId, st);
    writeMeta(runId);

    const getStderrLeftover = scanStream(st, child.stderr);
    // k6 脚本的 stdout 只有进度条/汇总表，不展示；Node Runner 的 stdout 是它
    // 自己打印的业务内容(包括可能的 ##TAG## 标记行)，两种 execMode 都要扫——
    // 和 runner.js 同步路径完全一致的非对称处理。
    const getStdoutLeftover = isNodeRunner ? scanStream(st, child.stdout) : (child.stdout.on('data', () => {}), () => '');

    st.ticker = setInterval(() => tick(runId, false), WINDOW_MS);

    child.on('error', (err) => {
        st.status = 'failed';
        st.errors.push(`无法启动${isNodeRunner ? ' node' : ' k6'}（请确认已安装并在 PATH 中）: ${err.message}`);
        clearInterval(st.ticker);
        st.finishedAtIso = new Date().toISOString();
        writeMeta(runId);
    });

    child.on('close', (exitCode) => {
        clearInterval(st.ticker);
        const leftoverErr = getStderrLeftover();
        const leftoverOut = getStdoutLeftover();
        if (leftoverErr) handleLine(st, leftoverErr);
        if (leftoverOut) handleLine(st, leftoverOut);
        // 全部日志行都 flush 完了，这里才拿到完整的 sellAmounts(k6 多VU并发时各
        // VU 的 console.log 都走同一条 stderr，所以不需要脚本自己跨VU汇总)，追加
        // 一行纯文本汇总到 tailLines 最后面，方便在"查看日志"抽屉里一键复制。
        if (st.sellAmounts.length > 0) {
            handleLine(st, `[汇总] 本次ARUPI批量卖单金额(共${st.sellAmounts.length}笔)：${st.sellAmounts.join(',')}`);
        }
        tick(runId, true); // 补一次，flush 不满 2 秒的尾段

        st.exitCode = exitCode;
        st.status = exitCode === 0 ? 'completed' : 'failed';
        st.finishedAtIso = new Date().toISOString();

        if (!isNodeRunner) {
            try {
                const raw = fs.readFileSync(summaryFile, 'utf-8');
                const summaryJson = JSON.parse(raw);
                st.checks = flattenChecks(summaryJson.root_group, []);
                st.k6Summary = extractK6Summary(summaryJson);
            } catch (e) {
                st.summaryReadError = e.message;
            }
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
    // 跑完之后(st.finishedAtIso 已写)必须用"结束时刻 - 开始时刻"，不能用 Date.now()——
    // 否则这个 run 跑完几分钟/几小时后再查(比如运行记录列表)，耗时会一直跟着挂钟时间
    // 涨，是个明确的 bug，不是"实时"该有的样子(实时指的是运行中才该一直变)。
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
        apiTable: totalsTable, // 字段同一份内容，给 app.js 现成的 renderApiTable(result.apiTable) 直接复用
        charts: st.chartSeries,
        concurrencySeries: st.concurrencySeries,
        checks: st.checks,
        k6Summary: st.k6Summary,
        markers: st.markers,
        errors: st.errors,
        tailLines: st.tailLines,
        exitCode: st.exitCode,
        proxyInfo: st.proxyInfo || null,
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
        // 这份 meta.json 是 distributedRunner(本机多进程并行)写的，不是这里该处理的——
        // 交给 distributedRunner.loadMetaFromDisk，否则这边会"抢答"返回一份缺失
        // distributed/workerCount 标记的对象，routes.js 里的 || 短路就再也轮不到
        // distributedRunner 那份正确的了(实测验证时踩过这个坑)。
        if (meta.distributed) return null;
        return {
            runId,
            scriptId: meta.scriptId,
            title: meta.title,
            generatedFrom: meta.generatedFrom || null,
            kind: meta.kind || 'load', // 旧 meta.json(改造前写的)一律是 load，兜底值不影响它们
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
            proxyInfo: meta.proxyInfo || null, // 旧 meta.json(改造前写的)没有这个字段，如实返回 null
        };
    } catch (e) {
        return null;
    }
}

module.exports = { startLoadRun, stopRun, getLiveSnapshot, listInMemoryRuns, loadMetaFromDisk, usesLiveEngine, RUNS_DIR };
