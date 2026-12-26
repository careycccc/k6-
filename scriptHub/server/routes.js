/**
 * 路由层 —— 纯 Node http（不引入 Express，避免为了几个接口给仓库根
 * package.json 新增依赖，`node scriptHub/server/index.js` 开箱即用）。
 */

const fs = require('fs');
const path = require('path');
const MENU = require('../registry/menu');
const { ALL_SCRIPTS } = require('../registry/scripts');
const { SCENES } = require('../registry/scenes');
const plansStore = require('./plansStore');
const reportsStore = require('./reportsStore');
const machinePoolStore = require('./machinePoolStore');
const requirementNotesStore = require('./requirementNotesStore');
const proxyPoolStore = require('./proxyPoolStore');
const { runScript } = require('./runner');
const liveRunner = require('./liveRunner');
const distributedRunner = require('./distributedRunner');
const { parseTestCaseFile, extractRawSections } = require('./testcaseParser');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const RUNS_DIR = path.join(__dirname, '..', 'runs');
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATIC_FILES = ['app.js', 'style.css', 'reportShared.js', 'report.html', 'report.js', 'runs.html', 'runs.js', 'compare.html', 'compare.js', 'plans.html', 'plans.js', 'reports.html', 'reports.js', 'machines.html', 'machines.js', 'requirementNotes.html', 'requirementNotes.js', 'freeIp.html', 'freeIp.js'];
const MIXED_SCENARIO_SCRIPT_ID = 'load.mixedScenario';

function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => { data += chunk; });
        req.on('end', () => {
            if (!data) { resolve({}); return; }
            try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
        req.on('error', reject);
    });
}

function buildMenuTree() {
    // 按一级+二级 key 统计实际挂了多少个脚本，骨架结构来自 menu.js，
    // 不在这里硬编码计数逻辑以外的业务判断。
    const counts = {};
    for (const entry of ALL_SCRIPTS) {
        const key = entry.menu.join('.');
        counts[key] = (counts[key] || 0) + 1;
    }
    return MENU.map((top) => ({
        key: top.key,
        title: top.title,
        children: (top.children || []).map((child) => ({
            key: child.key,
            title: child.title,
            scriptCount: counts[`${top.key}.${child.key}`] || 0,
        })),
    }));
}

function publicFieldsForScript(entry) {
    // 返回给前端的字段里不含任何执行细节(scriptPath/cwd 这些实现细节
    // 不需要暴露给浏览器，前端只要知道 id/标题/描述/参数 schema)。
    return {
        id: entry.id,
        menu: entry.menu,
        kind: entry.kind,
        title: entry.title,
        description: entry.description || '',
        params: entry.params,
        runnable: entry.runnable !== false,
        unavailableReason: entry.unavailableReason || null,
        hasTestCases: !!entry.testCasesPath,
        // 白名单标记：只有这个字段严格等于 true，前端才会渲染"开启代理IP"
        // 复选框(app.js renderScriptCard)；proxyGate.js 的 resolveProxyForRun
        // 同样按这个字段做服务端兜底拦截，两边都要透传/读取同一个字段名。
        proxyAllowed: entry.proxyAllowed === true,
    };
}

/**
 * 统一的"运行记录列表"——同时覆盖一期的同步 seed/verify 运行(扁平 <uuid>.json 文件)
 * 和二期的异步 load 运行(<uuid>/ 目录)，按开始时间倒序。
 */
function listUnifiedRuns() {
    let entries;
    try {
        entries = fs.readdirSync(RUNS_DIR, { withFileTypes: true });
    } catch (e) {
        return [];
    }
    const rows = [];
    for (const ent of entries) {
        if (ent.isFile() && ent.name.endsWith('.json')) {
            try {
                const data = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, ent.name), 'utf-8'));
                rows.push({
                    runId: data.runId,
                    scriptId: data.scriptId,
                    title: data.title,
                    kind: data.kind || 'verify',
                    status: data.exitCode === 0 ? 'completed' : 'failed',
                    startedAt: data.startedAt,
                    durationMs: data.durationMs,
                });
            } catch (e) { /* 单条坏文件不影响其它行 */ }
        } else if (ent.isDirectory()) {
            const live = liveRunner.getLiveSnapshot(ent.name) || liveRunner.loadMetaFromDisk(ent.name)
                || distributedRunner.getLiveSnapshot(ent.name) || distributedRunner.loadMetaFromDisk(ent.name);
            if (live) {
                rows.push({
                    runId: live.runId,
                    scriptId: live.scriptId,
                    title: live.title,
                    kind: live.kind,
                    status: live.status,
                    startedAt: live.startedAt,
                    durationMs: live.elapsedMs,
                });
            }
        }
    }
    rows.sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
    return rows;
}

/** 单个 load run 的完整详情：内存优先，没有就回退读磁盘 meta.json；先试单进程
 *  路径(liveRunner)，查不到再试本机并行路径(distributedRunner)——两边各自用
 *  独立的内存态 + meta.json 里的 distributed 标记区分，不会互相误判。 */
function getLoadRunDetail(runId) {
    return liveRunner.getLiveSnapshot(runId) || liveRunner.loadMetaFromDisk(runId)
        || distributedRunner.getLiveSnapshot(runId) || distributedRunner.loadMetaFromDisk(runId);
}

/**
 * 把一份"压测计划"转换成 load.mixedScenario 这个既有脚本条目的表单参数——
 * 不新增任何执行路径，"计划"只是这一个脚本的参数组合预设 + 场景开关(SCENES)。
 * plan.scenes 数组里出现的 key = 勾选启用；login_register 用 vus 字段(独立设
 * 并发规模)，其余场景用 pct 字段(按在线人数占比切分，未勾选的场景占比显式传0，
 * 不是"不传、让脚本用默认值"——避免没被勾选的场景的默认占比污染"活动=剩余"
 * 的自动计算)。
 */
function buildMixedScenarioFormValues(plan) {
    const sceneMap = {};
    for (const s of plan.scenes) sceneMap[s.key] = s;

    const pctOf = (key) => (sceneMap[key] ? Number(sceneMap[key].pct || 0) : 0);
    const enabledKeys = plan.scenes.map((s) => s.key);

    return {
        TENANT_ID: plan.tenantId || '3004',
        REDIS_URL: plan.redisUrl || '',
        TOTAL_ONLINE_VUS: String(plan.totalOnlineVUs || 200),
        LOGIN_REGISTER_VUS: String((sceneMap.login_register && sceneMap.login_register.vus) || 20),
        DURATION: plan.duration || '60s',
        WITHDRAW_AUDIT: plan.withdrawAudit ? 'true' : 'false',
        SCENES: enabledKeys.join(','),
        PCT_RECHARGE: String(pctOf('recharge')),
        PCT_WITHDRAW: String(pctOf('withdraw')),
        PCT_BROWSE: String(pctOf('browse')),
        PCT_BET: String(pctOf('bet')),
    };
}

async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    try {
        if (req.method === 'GET' && pathname === '/api/menu') {
            sendJson(res, 200, { menu: buildMenuTree() });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/scripts') {
            const top = url.searchParams.get('top');
            const sub = url.searchParams.get('sub');
            let list = ALL_SCRIPTS;
            if (top && sub) {
                list = ALL_SCRIPTS.filter((e) => e.menu[0] === top && e.menu[1] === sub);
            }
            sendJson(res, 200, { scripts: list.map(publicFieldsForScript) });
            return;
        }

        const runMatch = pathname.match(/^\/api\/scripts\/([^/]+)\/run$/);
        if (req.method === 'POST' && runMatch) {
            const id = decodeURIComponent(runMatch[1]);
            const entry = ALL_SCRIPTS.find((e) => e.id === id);
            if (!entry) {
                sendJson(res, 404, { error: `未找到脚本: ${id}` });
                return;
            }
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: '请求体不是合法 JSON' });
                return;
            }
            // body.useProxy 是跟 body.params 平级的独立字段(是否开启代理IP)，不是
            // 脚本自己的业务参数，所以不混进 body.params 里传给 buildEnvArgs。
            const useProxyRequested = !!body.useProxy;
            try {
                if (distributedRunner.usesDistributed(entry)) {
                    // 「机器管理」里配了并行度(>1)，且这个脚本声明了可拆分的总量参数：
                    // 本机多进程并行跑，合并出一份报告——判断顺序放在 usesLiveEngine 之前，
                    // 因为能走这条路径的脚本必然也会被 usesLiveEngine 判定为 true，
                    // 不存在"分布式但走同步引擎"的情况，先判更精确的那个。
                    const workerCount = machinePoolStore.getConfig().workerCount;
                    const started = await distributedRunner.startDistributedRun(entry, body.params || {}, workerCount, undefined, useProxyRequested);
                    sendJson(res, 200, { result: { kind: entry.kind, async: true, ...started } });
                } else if (liveRunner.usesLiveEngine(entry)) {
                    // 压测类(kind==='load')：不等待完成，立刻返回 runId，前端跳到 report.html 轮询。
                    // 其它走这条引擎的 kind(默认覆盖 create/seed 这两类业务接口脚本，判定逻辑
                    // 统一收在 liveRunner.usesLiveEngine 里，不在每个脚本条目上手动登记)：
                    // 同样不等待完成，但前端不跳页，留在原卡片内联轮询展示(见 app.js 的
                    // pollInlineRun)——kind 如实带真实值，只多一个 async:true 告诉前端"这是
                    // 异步启动响应，不是最终结果"，不要按 kind 分支。
                    const started = await liveRunner.startLoadRun(entry, body.params || {}, undefined, useProxyRequested);
                    sendJson(res, 200, { result: { kind: entry.kind, async: true, ...started } });
                } else {
                    const result = await runScript(entry, body.params || {}, useProxyRequested);
                    sendJson(res, 200, { result });
                }
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        const testCasesMatch = pathname.match(/^\/api\/scripts\/([^/]+)\/testcases$/);
        if (req.method === 'GET' && testCasesMatch) {
            const id = decodeURIComponent(testCasesMatch[1]);
            const entry = ALL_SCRIPTS.find((e) => e.id === id);
            if (!entry) {
                sendJson(res, 404, { error: `未找到脚本: ${id}` });
                return;
            }
            if (!entry.testCasesPath) {
                sendJson(res, 404, { error: '这个脚本没有登记用例文档' });
                return;
            }
            const absPath = path.join(REPO_ROOT, entry.testCasesPath);
            if (!fs.existsSync(absPath)) {
                sendJson(res, 404, { error: `用例文档不存在: ${entry.testCasesPath}` });
                return;
            }
            try {
                const parsed = parseTestCaseFile(absPath);
                // testCaseSections：脚本注册表里按需声明的"该脚本专属章节"标题关键词
                // (见 signin.js 顶部注释)。不是所有脚本都有专属章节——同一份 TESTCASES.md
                // 常常被多个脚本的条目共用 testCasesPath，大部分脚本只能共享展示
                // "五、测试用例清单"(groups) 这部分通用设计用例，relatedSections
                // 留空是如实反映"这个脚本目前没有更细粒度的专属记录"，不是遗漏。
                const relatedSections = Array.isArray(entry.testCaseSections) && entry.testCaseSections.length > 0
                    ? extractRawSections(absPath, entry.testCaseSections)
                    : [];
                sendJson(res, 200, { title: entry.title, sourcePath: entry.testCasesPath, groups: parsed.groups, relatedSections });
            } catch (e) {
                sendJson(res, 500, { error: `用例文档解析失败: ${e.message}` });
            }
            return;
        }

        if (req.method === 'GET' && pathname === '/api/runs') {
            sendJson(res, 200, { runs: listUnifiedRuns() });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/reports') {
            sendJson(res, 200, { reports: reportsStore.listTestCases() });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/requirement-notes') {
            sendJson(res, 200, { notes: requirementNotesStore.listNotes() });
            return;
        }

        if (req.method === 'POST' && pathname === '/api/requirement-notes') {
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: e.message });
                return;
            }
            try {
                const note = requirementNotesStore.addNote(body);
                sendJson(res, 200, { note });
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        const reqNoteMatch = pathname.match(/^\/api\/requirement-notes\/(\d+)$/);
        if (req.method === 'PUT' && reqNoteMatch) {
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: e.message });
                return;
            }
            try {
                const note = requirementNotesStore.updateNote(parseInt(reqNoteMatch[1], 10), body);
                sendJson(res, 200, { note });
            } catch (e) {
                sendJson(res, e.message.startsWith('未找到') ? 404 : 400, { error: e.message });
            }
            return;
        }

        const liveMatch = pathname.match(/^\/api\/runs\/([^/]+)\/live$/);
        if (req.method === 'GET' && liveMatch) {
            const runId = decodeURIComponent(liveMatch[1]);
            const detail = getLoadRunDetail(runId);
            if (!detail) {
                sendJson(res, 404, { error: `未找到运行记录: ${runId}` });
                return;
            }
            sendJson(res, 200, { run: detail });
            return;
        }

        const stopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
        if (req.method === 'POST' && stopMatch) {
            const runId = decodeURIComponent(stopMatch[1]);
            const ok = liveRunner.stopRun(runId) || distributedRunner.stopDistributedRun(runId);
            if (!ok) {
                sendJson(res, 400, { error: `运行记录 ${runId} 不存在，或已经结束，无法停止` });
                return;
            }
            sendJson(res, 200, { ok: true });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/machine-pool') {
            sendJson(res, 200, { snapshot: machinePoolStore.getSnapshot() });
            return;
        }

        if (req.method === 'POST' && pathname === '/api/machine-pool') {
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: '请求体不是合法 JSON' });
                return;
            }
            try {
                const saved = machinePoolStore.saveConfig(body.workerCount);
                sendJson(res, 200, { config: saved, snapshot: machinePoolStore.getSnapshot() });
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        if (req.method === 'GET' && pathname === '/api/proxy-pool/sources') {
            sendJson(res, 200, { sources: proxyPoolStore.getSources(), cache: proxyPoolStore.getCacheSnapshot() });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/proxy-pool/random') {
            try {
                const result = await proxyPoolStore.getRandomWorkingProxy();
                sendJson(res, 200, result);
            } catch (e) {
                sendJson(res, 500, { error: e.message });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/api/proxy-pool/test-url') {
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: '请求体不是合法 JSON' });
                return;
            }
            const { ip, port, targetUrl } = body || {};
            if (!ip || !port || !targetUrl) {
                sendJson(res, 400, { error: '缺少 ip/port/targetUrl 参数' });
                return;
            }
            try {
                const result = await proxyPoolStore.testUrlThroughProxy(ip, Number(port), targetUrl);
                sendJson(res, 200, result);
            } catch (e) {
                sendJson(res, 500, { error: e.message });
            }
            return;
        }

        if (req.method === 'GET' && pathname === '/api/scenes') {
            sendJson(res, 200, { scenes: SCENES });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/plans') {
            sendJson(res, 200, { plans: plansStore.listPlans() });
            return;
        }

        const planMatch = pathname.match(/^\/api\/plans\/([^/]+)$/);
        if (req.method === 'GET' && planMatch) {
            const plan = plansStore.getPlan(decodeURIComponent(planMatch[1]));
            if (!plan) {
                sendJson(res, 404, { error: `未找到计划: ${planMatch[1]}` });
                return;
            }
            sendJson(res, 200, { plan });
            return;
        }

        if ((req.method === 'POST' || req.method === 'PUT') && (pathname === '/api/plans' || planMatch)) {
            let body;
            try {
                body = await readBody(req);
            } catch (e) {
                sendJson(res, 400, { error: '请求体不是合法 JSON' });
                return;
            }
            if (planMatch) body.id = decodeURIComponent(planMatch[1]);
            try {
                const saved = plansStore.savePlan(body);
                sendJson(res, 200, { plan: saved });
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        if (req.method === 'DELETE' && planMatch) {
            const ok = plansStore.deletePlan(decodeURIComponent(planMatch[1]));
            if (!ok) {
                sendJson(res, 404, { error: `未找到计划: ${planMatch[1]}` });
                return;
            }
            sendJson(res, 200, { ok: true });
            return;
        }

        const planRunMatch = pathname.match(/^\/api\/plans\/([^/]+)\/run$/);
        if (req.method === 'POST' && planRunMatch) {
            const planId = decodeURIComponent(planRunMatch[1]);
            const plan = plansStore.getPlan(planId);
            if (!plan) {
                sendJson(res, 404, { error: `未找到计划: ${planId}` });
                return;
            }
            const entry = ALL_SCRIPTS.find((e) => e.id === MIXED_SCENARIO_SCRIPT_ID);
            if (!entry) {
                sendJson(res, 500, { error: `注册表里找不到 ${MIXED_SCENARIO_SCRIPT_ID}，计划无法执行` });
                return;
            }
            try {
                const formValues = buildMixedScenarioFormValues(plan);
                // 压测计划批量触发：不接入代理开关(保持改造前行为不变)，useProxyRequested
                // 用各自函数的默认值 false。
                const started = distributedRunner.usesDistributed(entry)
                    ? await distributedRunner.startDistributedRun(entry, formValues, machinePoolStore.getConfig().workerCount, { generatedFrom: planId })
                    : await liveRunner.startLoadRun(entry, formValues, { generatedFrom: planId });
                sendJson(res, 200, { result: { kind: 'load', ...started } });
            } catch (e) {
                sendJson(res, 400, { error: e.message });
            }
            return;
        }

        if (req.method === 'GET' && pathname === '/api/runs/compare') {
            const idsParam = url.searchParams.get('ids') || '';
            const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
            if (ids.length === 0) {
                sendJson(res, 400, { error: '至少需要传一个 ids' });
                return;
            }
            const reports = [];
            for (const id of ids) {
                const detail = getLoadRunDetail(id);
                if (detail) reports.push(detail);
            }
            sendJson(res, 200, { reports });
            return;
        }

        // 静态文件（仅限 public/ 目录下这几个固定文件，不做通用静态服务器）
        let filePath = null;
        if (pathname === '/' || pathname === '/index.html') filePath = path.join(PUBLIC_DIR, 'index.html');
        else {
            const name = pathname.replace(/^\//, '');
            if (STATIC_FILES.includes(name)) filePath = path.join(PUBLIC_DIR, name);
        }

        if (filePath) {
            fs.readFile(filePath, (err, data) => {
                if (err) { sendJson(res, 404, { error: 'not found' }); return; }
                const ext = path.extname(filePath);
                res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
                res.end(data);
            });
            return;
        }

        sendJson(res, 404, { error: 'not found' });
    } catch (e) {
        sendJson(res, 500, { error: e.message || String(e) });
    }
}

module.exports = { handleRequest };
