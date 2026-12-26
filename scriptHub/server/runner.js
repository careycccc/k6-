/**
 * k6 脚本执行引擎 —— spawn k6 子进程，解析输出，产出结构化结果。
 *
 * 设计依据（见设计方案 plan，已实测验证，不是猜的）：
 *   - 不管加不加 --quiet，脚本里 console.log/logger.* 全部走 stderr（k6 自身用
 *     logrus 固定写 stderr）；stdout 只有 banner/进度条/checks树/汇总表，
 *     这里用 -q 直接抑制掉，反正用户不需要看过程。
 *   - --summary-export=<file>.json 总是能拿到结构化 checks 树 + 全部内置指标
 *     （含 avg/min/max/percentiles），不依赖脚本自己实现 handleSummary。
 *   - logger.error() 产生的行里含 "[ERROR]" 字样，用正则识别。
 *   - 项目里已有的 XxxRunner.js（如 retentionVerifyRunner.js）用
 *     "##TAG## <base64json>" 标记行往外传业务结论，这里沿用同一套扫描逻辑，
 *     但不要求脚本必须实现它——没有标记就退化成"stderr 最后几行"当兜底结论。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const metrics = require('./metrics');
const reportsStore = require('./reportsStore');
const { pruneOldRuns } = require('./runsCleanup');
const { resolveProxyForRun, buildProxyEnvOverrides } = require('./proxyGate');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const K6_BIN = process.env.K6_BIN || 'k6';

const MARKER_RE = /##([A-Z0-9_]+)##\s+([A-Za-z0-9+/=]+)/;
const ERROR_RE = /\[ERROR\]/;
const TAIL_KEEP = 40;
// ARUPI 批量卖单(adminBatchSell.test.js)专属：日志行 "[ArupiAdminSell] 会员xxx
// 卖出成功 amount=xxx ..." 里的金额，跑完后汇总打印一行方便用户一键复制——不是
// 通用机制，认准这一个脚本固定打的日志前缀；如果以后改了这行文案，要同步改这里。
// 和 liveRunner.js 里同名常量保持一致(两个文件各自独立一份，不跨文件共享，
// 原因同 MARKER_RE/ERROR_RE 已有的重复)。
const SELL_AMOUNT_RE = /\[ArupiAdminSell\].*?amount=(\d+(?:\.\d+)?)/;

/**
 * 把表单填写的参数值，转成子进程的命令行参数列表 + 额外环境变量。
 * locked 类型的参数固定用注册表里的 value，不接受表单覆盖。
 *
 * 三种风格（由 scriptEntry.argStyle 决定，默认 'k6-env'）：
 *   - 'k6-env'：k6 脚本自己用 `__ENV.XXX` 读参数，对应 `-e KEY=VAL`。
 *   - 'node-flag'：项目里既有的 Node Runner 包装器（如 retentionVerifyRunner.js）
 *     用 `k6/libs/node/args.js` 的 `parseArgs(process.argv)` 读参数，对应
 *     `--key value`（没有 `-e` 前缀，key 也不是大写 ENV 名而是 param.key 原样）。
 *   - 'node-env'：像 sixearn/multiThread/runner.js 这类纯 Node 调度器，顶层直接
 *     读 `process.env.XXX`（README 里用 `$env:KEY=VAL; node runner.js` 这种写法），
 *     不接受任何命令行参数——这里返回空 args + 一份 env 覆盖表，调用方 spawn 时
 *     合并进子进程的 env。
 *
 * 返回 { args, env }：args 给命令行用，env 是要合并进子进程 process.env 的键值对
 * （只有 'node-env' 风格会有内容，其余两种风格 env 始终是 {}）。
 */
function buildEnvArgs(scriptEntry, formValues) {
    const argStyle = scriptEntry.argStyle || 'k6-env';
    const args = [];
    const env = {};
    for (const p of scriptEntry.params) {
        let val;
        if (p.type === 'locked') {
            val = p.value;
        } else {
            val = formValues && formValues[p.key] !== undefined && formValues[p.key] !== ''
                ? formValues[p.key]
                : p.default;
        }
        if (val === undefined || val === null || val === '') {
            if (p.required) {
                throw new Error(`参数 ${p.label || p.key}(${p.key}) 是必填项`);
            }
            continue;
        }
        if (argStyle === 'node-flag') {
            args.push(`--${p.key}`, `${val}`);
        } else if (argStyle === 'node-env') {
            env[p.key] = `${val}`;
        } else {
            args.push('-e', `${p.key}=${val}`);
        }
    }
    return { args, env };
}

/**
 * 递归展开 k6 summary-export JSON 里的 group 树，拍平成 checks 列表。
 */
function flattenChecks(group, acc) {
    if (!group) return acc;
    if (group.checks) {
        for (const name of Object.keys(group.checks)) {
            const c = group.checks[name];
            acc.push({
                name: c.name || name,
                path: c.path || name,
                passes: c.passes || 0,
                fails: c.fails || 0,
            });
        }
    }
    if (group.groups) {
        for (const childName of Object.keys(group.groups)) {
            flattenChecks(group.groups[childName], acc);
        }
    }
    return acc;
}

function round(n, digits = 2) {
    if (typeof n !== 'number' || Number.isNaN(n)) return n;
    const f = Math.pow(10, digits);
    return Math.round(n * f) / f;
}

/**
 * 从 summary JSON 里挑几个关键内置指标，整理成好读的"k6汇总"。
 */
function extractK6Summary(summaryJson) {
    const m = summaryJson.metrics || {};
    const out = {};

    // 只有真的发生过至少一次 check() 调用(passes+fails>0)才展示通过率——k6 的 checks
    // 是内置 Rate 指标，脚本哪怕一次 check() 都没调用过，metrics.checks 这个对象依然
    // 存在(passes:0 fails:0 value:0)，不加这个判断会把"没写断言"误显示成"0%全部失败"。
    if (m.checks && ((m.checks.passes || 0) + (m.checks.fails || 0)) > 0) {
        out.checksRate = round((m.checks.value || 0) * 100, 1);
        out.checksPasses = m.checks.passes || 0;
        out.checksFails = m.checks.fails || 0;
    }
    if (m.iterations) {
        out.iterations = m.iterations.count;
    }
    if (m.iteration_duration) {
        out.iterationDurationMs = round(m.iteration_duration.avg);
    }
    if (m.http_reqs) {
        out.httpReqs = m.http_reqs.count;
    }
    if (m.http_req_failed) {
        out.httpReqFailedRate = round((m.http_req_failed.value || 0) * 100, 2);
    }
    if (m.http_req_duration) {
        const d = m.http_req_duration;
        out.httpReqDuration = {
            avg: round(d.avg), min: round(d.min), max: round(d.max),
            p50: round(d.med), p90: round(d['p(90)']), p95: round(d['p(95)']), p99: round(d['p(99)']),
        };
    }
    return out;
}

/**
 * 读 k6 `--out json` 产出的 ndjson 文件（脚本已跑完，一次性读完整个文件即可，
 * 不需要像 liveRunner.js 那样分窗口 tick），按接口(tags.name)聚合成"总请求数/
 * Avg/P90/P95/P99/错误率"表格——和二期压测报告页用的是同一套 metrics.js 纯函数，
 * 字段完全一致，前端可以直接复用 reportShared.js 的 renderAggregateTable 渲染。
 * 文件不存在/为空/解析失败时返回空数组，不抛错（不能因为这张表生成失败就让整个
 * 执行结果报错）。
 */
function buildApiTable(ndjsonFile, durationMs) {
    let text;
    try {
        text = fs.readFileSync(ndjsonFile, 'utf-8');
    } catch (e) {
        return [];
    }
    const points = [];
    for (const line of text.split('\n')) {
        if (!line) continue;
        let obj;
        try {
            obj = JSON.parse(line);
        } catch (e) {
            continue;
        }
        if (obj.type === 'Point' && obj.metric === 'http_req_duration') points.push(obj);
    }
    if (points.length === 0) return [];

    const byApi = metrics.groupPointsByApi(points);
    const totals = metrics.mergeRunningTotals({}, byApi);
    const elapsedSeconds = Math.max(durationMs / 1000, 0.001);
    return metrics.formatTotalsTable(totals, elapsedSeconds);
}

/**
 * 执行一个注册表脚本条目。返回 Promise，resolve 时带完整结构化结果
 * （不含任何过程日志行，只有结论性内容）。
 *
 * useProxyRequested：用户在卡片上是否勾选了"开启代理IP"（默认 false，跟改造前
 * 完全一致）。真正是否最终用上代理，由 proxyGate.resolveProxyForRun 按人数阈值
 * +目标域名预检决定——这里只负责把决策结果应用到 spawn 的 env/args 上，以及
 * 把决策过程如实写进返回结果的 proxyInfo 字段，不自己再加一层判断逻辑。
 */
async function runScript(scriptEntry, formValues, useProxyRequested = false) {
    let envArgs, extraEnv;
    try {
        ({ args: envArgs, env: extraEnv } = buildEnvArgs(scriptEntry, formValues));
    } catch (e) {
        throw e;
    }

    const scriptAbsPath = path.join(REPO_ROOT, scriptEntry.scriptPath);
    if (!fs.existsSync(scriptAbsPath)) {
        throw new Error(`脚本文件不存在: ${scriptEntry.scriptPath}`);
    }

    // 代理决策必须在 spawn 之前做完（异步IO：代理池测速+目标域名预检），
    // 所以不能放进下面的 Promise executor 里（executor 本身不能是 async）。
    const proxyDecision = await resolveProxyForRun(scriptEntry, formValues, useProxyRequested);
    const proxyEnvOverrides = buildProxyEnvOverrides(proxyDecision.proxy);

    return new Promise((resolve, reject) => {
        const runId = crypto.randomUUID();
        const execMode = scriptEntry.execMode || 'k6'; // 'k6' | 'node'
        const isNodeRunner = execMode === 'node';

        const summaryFile = path.join(os.tmpdir(), `scripthub-summary-${runId}.json`);
        // 和二期 liveRunner.js 同款做法：加 --out json 拿到按请求的明细(含 tags.name)，
        // 跑完一次性读完算"按接口聚合"表(不需要像 liveRunner 那样分窗口 tick，
        // 脚本已经跑完了，没有"实时"的必要)。只有真走 k6 CLI 的脚本才有这份数据——
        // Node Runner 包装器没有 k6 --out 这个概念，这类脚本不产出这张表，如实反映。
        const ndjsonFile = path.join(os.tmpdir(), `scripthub-points-${runId}.ndjson`);
        let bin, spawnArgs;
        if (isNodeRunner) {
            // Node Runner 包装器：自己 spawn k6、自己解析输出，这里只负责
            // 把它当成一个普通 Node 子进程启动，不传 --summary-export(k6
            // 才有这个 CLI 参数)，结论完全依赖它自己往 stdout/stderr 打的
            // ##TAG## 标记行 + [ERROR] 行。
            bin = process.execPath; // 当前 node 可执行文件路径
            spawnArgs = [scriptAbsPath, ...envArgs];
        } else {
            bin = K6_BIN;
            spawnArgs = [
                'run', '-q',
                '--out', `json=${ndjsonFile}`,
                '--summary-export', summaryFile,
                '--summary-trend-stats', 'avg,min,max,med,p(90),p(95),p(99)',
                // 既有 70+ 个业务脚本的 options 常量里都没写
                // insecureSkipTLSVerify:true，免费代理很多走的是自签证书/中间人，
                // 不加这个 flag 几乎必挂证书校验；用 CLI flag 动态加，不改脚本本身。
                ...(proxyDecision.useProxy ? ['--insecure-skip-tls-verify'] : []),
                ...envArgs,
                scriptAbsPath,
            ];
        }

        const startedAt = Date.now();
        const child = spawn(bin, spawnArgs, {
            cwd: path.dirname(scriptAbsPath),
            windowsHide: true,
            env: { ...process.env, ...extraEnv, ...proxyEnvOverrides },
        });

        const markers = [];
        const errors = [];
        const tail = [];
        const sellAmounts = [];

        function handleLine(line) {
            if (!line) return;
            const markerMatch = line.match(MARKER_RE);
            if (markerMatch) {
                try {
                    const decoded = JSON.parse(Buffer.from(markerMatch[2], 'base64').toString('utf-8'));
                    markers.push({ tag: markerMatch[1], data: decoded });
                } catch (e) {
                    markers.push({ tag: markerMatch[1], raw: markerMatch[2], decodeError: e.message });
                }
            }
            if (ERROR_RE.test(line)) {
                errors.push(line);
            }
            const sellAmountMatch = line.match(SELL_AMOUNT_RE);
            if (sellAmountMatch) {
                sellAmounts.push(sellAmountMatch[1]);
            }
            tail.push(line);
            if (tail.length > TAIL_KEEP) tail.shift();
        }

        function scanStream(stream) {
            let buf = '';
            stream.on('data', (chunk) => {
                buf += chunk.toString();
                let idx;
                while ((idx = buf.indexOf('\n')) >= 0) {
                    handleLine(buf.slice(0, idx).replace(/\r$/, ''));
                    buf = buf.slice(idx + 1);
                }
            });
            return () => buf; // 取当前残留的不完整尾行，收尾时再 flush 一次
        }

        const getStderrLeftover = scanStream(child.stderr);
        // k6 脚本的 stdout 只有进度条/汇总表，不展示；Node Runner 的 stdout 是它
        // 自己打印的业务内容(包括可能的 ##TAG## 标记行)，两种 execMode 都要扫。
        const getStdoutLeftover = isNodeRunner ? scanStream(child.stdout) : (child.stdout.on('data', () => {}), () => '');

        child.on('error', (err) => {
            reject(new Error(`无法启动${isNodeRunner ? ' node' : ' k6'}（请确认已安装并在 PATH 中）: ${err.message}`));
        });

        child.on('close', (exitCode) => {
            const leftoverErr = getStderrLeftover();
            const leftoverOut = getStdoutLeftover();
            if (leftoverErr) handleLine(leftoverErr);
            if (leftoverOut) handleLine(leftoverOut);
            // 全部日志行都 flush 完了，这里才拿到完整的 sellAmounts(k6 多VU并发时各
            // VU 的 console.log 都走同一条 stderr，所以不需要脚本自己跨VU汇总)，追加
            // 一行纯文本汇总到 tail 最后面，方便在"查看日志"抽屉里一键复制。
            if (sellAmounts.length > 0) {
                handleLine(`[汇总] 本次ARUPI批量卖单金额(共${sellAmounts.length}笔)：${sellAmounts.join(',')}`);
            }
            const durationMs = Date.now() - startedAt;

            let checks = [];
            let k6Summary = {};
            let apiTable = [];
            let summaryReadError = null;
            if (isNodeRunner) {
                summaryReadError = 'Node Runner 包装器不产生 k6 --summary-export 文件，结论只来自上面的业务标记/错误行。';
            } else {
                try {
                    const raw = fs.readFileSync(summaryFile, 'utf-8');
                    const summaryJson = JSON.parse(raw);
                    checks = flattenChecks(summaryJson.root_group, []);
                    k6Summary = extractK6Summary(summaryJson);
                } catch (e) {
                    summaryReadError = e.message;
                } finally {
                    fs.unlink(summaryFile, () => {});
                }

                apiTable = buildApiTable(ndjsonFile, durationMs);
                fs.unlink(ndjsonFile, () => {});
            }

            const result = {
                runId,
                scriptId: scriptEntry.id,
                title: scriptEntry.title,
                kind: scriptEntry.kind,
                startedAt: new Date(startedAt).toISOString(),
                durationMs,
                exitCode,
                checks,
                k6Summary,
                apiTable,
                markers,
                tailLines: tail,
                errors,
                summaryReadError,
                proxyInfo: {
                    requested: !!useProxyRequested,
                    used: proxyDecision.useProxy,
                    proxy: proxyDecision.proxy ? `${proxyDecision.proxy.ip}:${proxyDecision.proxy.port}` : null,
                    note: proxyDecision.note,
                    // 排查"代理+k6自动扩展解析构建出的二进制，--insecure-skip-tls-verify
                    // 有没有被真正透传到执行脚本的那个进程"这个黑盒问题用的临时诊断字段——
                    // 只在 useProxy=true 时才有内容，不影响不开代理的正常路径；排查完/确认
                    // 没问题之后可以摘掉，不是长期保留的功能。
                    debugSpawn: proxyDecision.useProxy ? {
                        bin, spawnArgs,
                        env: { HTTP_PROXY: proxyEnvOverrides.HTTP_PROXY, HTTPS_PROXY: proxyEnvOverrides.HTTPS_PROXY, NO_PROXY: proxyEnvOverrides.NO_PROXY },
                    } : undefined,
                },
            };

            try {
                fs.mkdirSync(RUNS_DIR, { recursive: true });
                fs.writeFileSync(path.join(RUNS_DIR, `${runId}.json`), JSON.stringify(result, null, 2));
            } catch (e) {
                // 落盘失败不影响本次返回结果，只是二期报告列表会少一条。
            }

            try {
                reportsStore.appendTestCasesFromMarkers(markers, {
                    runId, scriptId: scriptEntry.id, title: scriptEntry.title,
                    kind: scriptEntry.kind, startedAt: result.startedAt,
                });
            } catch (e) {
                // 报告管理是旁路归档，这里失败不影响脚本本身的执行结果返回。
            }
            pruneOldRuns();

            resolve(result);
        });
    });
}

module.exports = { runScript, buildEnvArgs, flattenChecks, extractK6Summary };
