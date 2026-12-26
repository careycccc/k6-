/**
 * 免费代理IP池 —— 用户要的是"能让请求伪装成别的IP发出去"的代理IP池，不是IP地理位置
 * 查询服务(free-for.dev 那类网站列的全是查询IP归属信息的API，已核实确认不含任何代理
 * IP池服务，详见2026-12-25的调研结论)。
 *
 * 免费公共代理普遍几分钟到几小时就会失效，静态列表没法保证"一定能用"——所以这里的
 * 设计是：候选池只是"可能可用的IP:PORT清单"(定期从多个开源/公开源抓取+缓存)，真正
 * 对外承诺"能用"的是 getRandomWorkingProxy()：每次调用都会实时逐批并发测试候选池里
 * 随机抽到的IP，只把"刚刚验证确实连通"的那一个返回给调用方，测不到就继续测下一批，
 * 而不是直接从候选池里挑一条返回却不保真。
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');
const { execFile } = require('child_process');

// 数据来源——同时用于两个目的：(1) 后端定期抓取候选池 (2) 前端"免费代理来源网站跳转"
// 展示区块。homepage 是给用户点击跳转看的落地页，url 是程序实际抓取用的原始数据接口，
// 两者不一定是同一个地址(比如 GitHub 项目主页 vs raw 文件)。
const SOURCES = [
    {
        name: 'ProxyScrape 免费代理列表',
        homepage: 'https://proxyscrape.com/free-proxy-list',
        url: 'https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&proxy_format=ipport&format=text&protocol=http',
        note: '公开免认证 API，按协议/国家/匿名度可筛选，这里固定取 http 协议',
    },
    {
        name: 'TheSpeedX/PROXY-List (GitHub)',
        homepage: 'https://github.com/TheSpeedX/PROXY-List',
        url: 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt',
        note: '开源聚合项目，仓库里按小时自动跑爬虫刷新 http.txt/socks4.txt/socks5.txt',
    },
];

const CACHE_TTL_MS = 10 * 60 * 1000; // 候选池缓存10分钟，避免每次点击都重新抓全部源
const TEST_URL_PATH = 'http://httpbin.org/ip'; // 纯 HTTP 测试目标，避免 HTTPS CONNECT 隧道的额外复杂度
const TEST_URL_HOST = 'httpbin.org';

let cache = { list: [], fetchedAt: 0, lastError: null };

function httpGetText(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { timeout: timeoutMs }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`状态码 ${res.statusCode}`));
                return;
            }
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => resolve(data));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('请求超时')); });
        req.on('error', reject);
    });
}

/** 从纯文本里逐行抽取形如 "1.2.3.4:8080" 的记录，不是这个格式的行(空行/注释)直接跳过。 */
function parseIpPortList(text) {
    const list = [];
    const lines = String(text).split(/\r?\n/);
    for (const line of lines) {
        const m = line.trim().match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
        if (m) list.push({ ip: m[1], port: Number(m[2]) });
    }
    return list;
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/** 抓取并合并所有源，按 ip:port 去重；单个源失败不影响其它源，累计到 lastError 里展示给前端。 */
async function fetchCandidates(force = false) {
    if (!force && cache.list.length > 0 && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
        return cache;
    }
    const all = [];
    const errors = [];
    for (const src of SOURCES) {
        try {
            const text = await httpGetText(src.url);
            const parsed = parseIpPortList(text);
            for (const item of parsed) all.push({ ...item, source: src.name });
        } catch (e) {
            errors.push(`${src.name}: ${e.message}`);
        }
    }
    const seen = new Set();
    const dedup = [];
    for (const item of all) {
        const key = `${item.ip}:${item.port}`;
        if (!seen.has(key)) { seen.add(key); dedup.push(item); }
    }
    cache = { list: dedup, fetchedAt: Date.now(), lastError: errors.length > 0 ? errors.join('; ') : null };
    return cache;
}

/**
 * 实时测试一个候选代理：通过它转发请求到 TEST_URL_PATH，根据响应判定是否真的连通可用。
 * 走的是标准正向代理语法(path 直接传完整 URL，不走 CONNECT 隧道)，所以只能测 HTTP 目标，
 * 这对"代理本身是否存活"这个判定目的足够，不需要支持 HTTPS 目标。
 */
function testProxy(ip, port, timeoutMs = 4000) {
    return new Promise((resolve) => {
        const start = Date.now();
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        const req = http.request({
            host: ip,
            port,
            path: TEST_URL_PATH,
            method: 'GET',
            headers: { Host: TEST_URL_HOST, Connection: 'close' },
            timeout: timeoutMs,
        }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                const latencyMs = Date.now() - start;
                if (res.statusCode === 200) {
                    let originSeenByTarget = null;
                    try { originSeenByTarget = JSON.parse(data).origin; } catch (e) { /* 目标返回格式变了也不影响"可用"判定本身 */ }
                    finish({ ok: true, latencyMs, originSeenByTarget });
                } else {
                    finish({ ok: false, reason: `目标返回状态码 ${res.statusCode}` });
                }
            });
        });
        req.on('timeout', () => { req.destroy(); finish({ ok: false, reason: '连接/响应超时' }); });
        req.on('error', (e) => { finish({ ok: false, reason: e.message }); });
        req.end();
    });
}

/**
 * 核心对外接口：随机抽取候选池里的一批IP，全部并发测完(不是测到第一个就停)，
 * 从"这一批里真的连通"的结果中挑延迟最低的那个返回——这是"这一批候选里的最优"，
 * 不是"整个候选池里的全局最优"(全局最优要测完全部几千条，等待时间不现实)。批次
 * 一批测不出任何可用的才继续测下一批，所有批都测完还没有可用的，如实返回失败。
 */
async function getRandomWorkingProxy({ batchSize = 20, maxBatches = 4, timeoutMs = 4000 } = {}) {
    const { list: candidates, lastError } = await fetchCandidates();
    if (candidates.length === 0) {
        return { ok: false, reason: `候选池为空，抓取所有源均失败：${lastError || '未知原因'}`, triedCount: 0, totalCandidates: 0 };
    }
    const shuffled = shuffle(candidates);
    let tried = 0;
    for (let i = 0; i < maxBatches; i++) {
        const batch = shuffled.slice(i * batchSize, (i + 1) * batchSize);
        if (batch.length === 0) break;
        tried += batch.length;
        const results = await Promise.all(
            batch.map((p) => testProxy(p.ip, p.port, timeoutMs).then((r) => ({ ...p, ...r })))
        );
        const okList = results.filter((r) => r.ok).sort((a, b) => a.latencyMs - b.latencyMs);
        if (okList.length > 0) {
            const best = okList[0];
            return {
                ok: true,
                proxy: { ip: best.ip, port: best.port, source: best.source },
                latencyMs: best.latencyMs,
                originSeenByTarget: best.originSeenByTarget,
                triedCount: tried,
                okCountInBatch: okList.length,
                totalCandidates: candidates.length,
                verifiedAt: new Date().toISOString(),
                note: `本批并发测了 ${batch.length} 个，${okList.length} 个连通，已挑出其中延迟最低的一个(非全局最优，全局最优需要测完全部 ${candidates.length} 个候选，等待时间不现实)`,
            };
        }
    }
    return {
        ok: false,
        reason: `测试了 ${tried} 个候选都连不通或超时，免费代理存活率本来就低，换一批再试一次`,
        triedCount: tried,
        totalCandidates: candidates.length,
    };
}

/** curl 常见非零退出码的中文释义兜底(正常情况下 stderr 已经有原话了，这个只在 stderr 意外为空时用)。 */
const CURL_EXIT_CODE_MESSAGES = {
    6: '无法解析目标主机名',
    7: '无法连接到代理',
    28: '连接或响应超时(代理本身存活率低，换一个通常能解决)',
    35: 'TLS/SSL 握手失败(这个代理不支持转发该 HTTPS 目标)',
    52: '目标服务器未返回任何内容(空响应)',
    56: '接收数据时连接被对方重置',
};
function describeCurlExitCode(code) {
    return CURL_EXIT_CODE_MESSAGES[code] || '请求失败';
}

/**
 * 用指定代理去实际请求用户填的目标网址，返回状态码/耗时/响应预览——这是前端"验证"按钮
 * 背后的接口，省得用户自己复制 curl 命令去 DOS 窗口跑一遍。
 *
 * 直接调用系统自带的 curl 来做实际请求(等价于用户自己手动跑 `curl -x http://ip:port
 * https://目标`)，而不是在 Node 里自己实现 HTTP CONNECT 隧道 + TLS 握手——这两件事
 * 本质上是同一回事(curl 内部对 http 代理+https 目标也是先 CONNECT 建隧道、再在隧道里
 * 握手、再发请求)，但 curl/libcurl 的实现经过千锤百炼，不会有"CONNECT 响应可能粘包
 * 携带额外数据(Node 官方文档里 'connect' 事件第三个参数 head，必须 unshift 回流里)"
 * 这类底层协议细节的坑；且 curl 自动判断 http/https 目标该走哪种代理语法，不需要在
 * Node 里手写两套分支。-k 跳过证书校验(免费代理背后的目标站证书链未必完整，这里只
 * 关心"代理能不能转发通"，不关心目标站证书是否受信)。
 */
function testUrlThroughProxy(ip, port, targetUrl, timeoutMs = 8000) {
    return new Promise((resolve) => {
        let target;
        try {
            target = new URL(targetUrl);
        } catch (e) {
            resolve({ ok: false, reason: '目标网址格式不合法' });
            return;
        }
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
            resolve({ ok: false, reason: '只支持 http:// 或 https:// 开头的网址' });
            return;
        }

        const start = Date.now();
        const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
        const marker = '___SCRIPTHUB_CURL_META___';
        const args = [
            '-x', `http://${ip}:${port}`,
            '-k',
            '-s', '-S', // -s 静默进度条，-S 配合 -s 时仍然把失败原因打到 stderr(curl 官方推荐搭配，
            // 漏掉 -S 会导致失败时 stderr 是空字符串，只能回退去读 Node 拼的完整命令行文本糊给用户)
            '-m', String(timeoutSec),
            '--connect-timeout', String(Math.min(timeoutSec, 6)),
            '-A', 'scriptHub-proxy-verify',
            '-w', `\n${marker}%{http_code}|%{time_total}`,
            target.toString(),
        ];

        execFile('curl', args, { timeout: timeoutMs + 3000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
            const latencyMs = Date.now() - start;
            // curl 的非零退出码(connect失败/超时/TLS握手失败等)stderr里原话就是用户自己在
            // DOS 窗口手动跑会看到的那句话，直接透传给前端最直观、最不需要我们二次翻译；
            // stderr 意外为空时才退回用退出码兜底说明，不要用 err.message(里面是完整命令行)。
            if (err) {
                const stderrText = String(stderr || '').trim();
                const reason = stderrText || `${describeCurlExitCode(err.code)}(curl退出码${err.code ?? '未知'})`;
                resolve({ ok: false, reason });
                return;
            }
            const idx = stdout.lastIndexOf(marker);
            if (idx === -1) {
                resolve({ ok: false, reason: 'curl 输出格式异常，无法解析状态码' });
                return;
            }
            const body = stdout.slice(0, idx).replace(/\r?\n$/, '');
            const meta = stdout.slice(idx + marker.length).trim();
            const [httpCodeStr, timeTotalStr] = meta.split('|');
            const statusCode = Number(httpCodeStr);
            if (!statusCode) {
                resolve({ ok: false, reason: '代理未能把请求转发到目标网站(curl返回状态码0，通常是代理不支持该目标或连接被重置)' });
                return;
            }
            const bodyPreview = body.length > 500 ? `${body.slice(0, 500)}…(已截断，完整长度 ${body.length} 字符)` : body;
            resolve({
                ok: true,
                statusCode,
                latencyMs,
                curlTimeTotalMs: Math.round(parseFloat(timeTotalStr) * 1000) || null,
                bodyPreview,
            });
        });
    });
}

function getSources() {
    return SOURCES.map((s) => ({ name: s.name, homepage: s.homepage, note: s.note }));
}

function getCacheSnapshot() {
    return {
        totalCandidates: cache.list.length,
        fetchedAt: cache.fetchedAt ? new Date(cache.fetchedAt).toISOString() : null,
        lastError: cache.lastError,
    };
}

module.exports = { getRandomWorkingProxy, testUrlThroughProxy, getSources, getCacheSnapshot, fetchCandidates };
