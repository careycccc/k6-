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

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const K6_BIN = process.env.K6_BIN || 'k6';

const MARKER_RE = /##([A-Z0-9_]+)##\s+([A-Za-z0-9+/=]+)/;
const ERROR_RE = /\[ERROR\]/;
const TAIL_KEEP = 40;

/**
 * 把表单填写的参数值，转成 k6 的 `-e KEY=VAL` 参数列表。
 * locked 类型的参数固定用注册表里的 value，不接受表单覆盖。
 */
function buildEnvArgs(scriptEntry, formValues) {
    const args = [];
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
        args.push('-e', `${p.key}=${val}`);
    }
    return args;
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

    if (m.checks) {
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
 * 执行一个注册表脚本条目。返回 Promise，resolve 时带完整结构化结果
 * （不含任何过程日志行，只有结论性内容）。
 */
function runScript(scriptEntry, formValues) {
    return new Promise((resolve, reject) => {
        let envArgs;
        try {
            envArgs = buildEnvArgs(scriptEntry, formValues);
        } catch (e) {
            reject(e);
            return;
        }

        const scriptAbsPath = path.join(REPO_ROOT, scriptEntry.scriptPath);
        if (!fs.existsSync(scriptAbsPath)) {
            reject(new Error(`脚本文件不存在: ${scriptEntry.scriptPath}`));
            return;
        }

        const runId = crypto.randomUUID();
        const summaryFile = path.join(os.tmpdir(), `scripthub-summary-${runId}.json`);
        const k6Args = [
            'run', '-q',
            '--summary-export', summaryFile,
            '--summary-trend-stats', 'avg,min,max,med,p(90),p(95),p(99)',
            ...envArgs,
            scriptAbsPath,
        ];

        const startedAt = Date.now();
        const child = spawn(K6_BIN, k6Args, {
            cwd: path.dirname(scriptAbsPath),
            windowsHide: true,
        });

        const markers = [];
        const errors = [];
        const tail = [];
        let buf = '';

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
            tail.push(line);
            if (tail.length > TAIL_KEEP) tail.shift();
        }

        child.stderr.on('data', (chunk) => {
            buf += chunk.toString();
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
                handleLine(buf.slice(0, idx).replace(/\r$/, ''));
                buf = buf.slice(idx + 1);
            }
        });
        // stdout 是 k6 的进度条/汇总表，不展示给用户，直接丢弃。
        child.stdout.on('data', () => {});

        child.on('error', (err) => {
            reject(new Error(`无法启动 k6（请确认已安装并在 PATH 中）: ${err.message}`));
        });

        child.on('close', (exitCode) => {
            if (buf) handleLine(buf);
            const durationMs = Date.now() - startedAt;

            let checks = [];
            let k6Summary = {};
            let summaryReadError = null;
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
                markers,
                tailLines: tail,
                errors,
                summaryReadError,
            };

            try {
                fs.mkdirSync(RUNS_DIR, { recursive: true });
                fs.writeFileSync(path.join(RUNS_DIR, `${runId}.json`), JSON.stringify(result, null, 2));
            } catch (e) {
                // 落盘失败不影响本次返回结果，只是二期报告列表会少一条。
            }

            resolve(result);
        });
    });
}

module.exports = { runScript, buildEnvArgs, flattenChecks, extractK6Summary };
