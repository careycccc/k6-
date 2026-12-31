/**
 * 前端逻辑（原生 JS，无框架、无构建）。
 *
 * 数据流：/api/menu 拿菜单骨架（含每个二级菜单的脚本数量）→ 点二级菜单
 * 时 /api/scripts?top=xx&sub=yy 拿该页所有脚本的 schema → 按 schema 渲染
 * 参数表单 → 点"执行"时 POST /api/scripts/:id/run → 渲染结构化结果。
 *
 * 新增脚本完全不用改这个文件：只要后端注册表里加了条目，这里的渲染逻辑
 * 是按 schema 通用生成的。
 */

const sidebarEl = document.getElementById('sidebar');
const contentEl = document.getElementById('content');
const testcaseMaskEl = document.getElementById('testcaseMask');
const testcaseDrawerEl = document.getElementById('testcaseDrawer');
const testcaseDrawerTitleEl = document.getElementById('testcaseDrawerTitle');
const testcaseDrawerBodyEl = document.getElementById('testcaseDrawerBody');
const testcaseDrawerCloseEl = document.getElementById('testcaseDrawerClose');
const logMaskEl = document.getElementById('logMask');
const logDrawerEl = document.getElementById('logDrawer');
const logDrawerTitleEl = document.getElementById('logDrawerTitle');
const logDrawerBodyEl = document.getElementById('logDrawerBody');
const logDrawerCloseEl = document.getElementById('logDrawerClose');
// "报表结果"抽屉：跟"查看日志"抽屉是同一套 DOM/CSS(log-mask/log-drawer)，只是
// 另开一份 id——展示的是 ##REPORT## 这个独立 tag 的 markers(reportMarker.js)，
// 不是原始 tailLines，俩抽屉各自独立开关，互不影响。
const reportMaskEl = document.getElementById('reportMask');
const reportDrawerEl = document.getElementById('reportDrawer');
const reportDrawerTitleEl = document.getElementById('reportDrawerTitle');
const reportDrawerBodyEl = document.getElementById('reportDrawerBody');
const reportDrawerCloseEl = document.getElementById('reportDrawerClose');

// scriptId -> 最近一次执行结果，供"查看日志"抽屉按需取用(result-panel 每次
// 执行都会被整个重绘，按钮点击时已经拿不到当时渲染用的闭包变量，所以单独存一份)。
const lastResults = new Map();

// ------------------------- liveMetrics 脚本：内联实时性能面板 -------------------------
// 开了 liveMetrics 开关的脚本(目前只有 ARUPI 后台批量造卖单)跑的时候不等整个
// 脚本跑完，而是每 3 秒轮询一次 /api/runs/:id/live，在原卡片内联展示实时性能，
// 跑完后切回和同步执行完全一样的结构化结果渲染。
//
// ⭐这类"业务性"脚本和 report.html 服务的经典单接口压测不一样——一次业务流程
// 往往串联几十个不同接口(登录/注册/充值/下注/提现……)。如果照搬 report.html
// 那种"一张大图、每个接口一条线"的画法，几十条线叠一起会变成认不出谁是谁的
// 乱麻(2026-12-14 用户看完"多团队全随机返佣"25个接口的汇总表后提出的具体
// 疑虑)。改用"每个接口一张小卡片"(数值 + 迷你趋势线 sparkline)的小倍数
// (small multiples)布局：卡片按接口在这次业务流程里**第一次出现的先后顺序**
// 从左到右/从上到下排开，不强行按请求量/错误率重新排序——这样卡片墙天然对应
// 业务流程本身推进的顺序，边看边像是在看这个流程实际走到哪一步，比强行排序
// 更贴合"业务性"这个特点。顶部再加一条总览数字条(总接口数/总请求数/总QPS/
// 总错误率/已运行时长)，满足"先看全局，再看单个接口"的习惯。
const liveApiCardOrder = new Map(); // scriptId -> Map(apiName -> 该接口第一次出现时分到的稳定卡片序号)
const liveChartInstances = new Map(); // scriptId -> Map(apiName -> echarts实例)

function disposeLiveCharts(scriptId) {
    const insts = liveChartInstances.get(scriptId);
    if (insts) {
        for (const inst of insts.values()) {
            try { inst.dispose(); } catch (e) { /* 已经被卸载就忽略 */ }
        }
    }
    liveChartInstances.delete(scriptId);
    liveApiCardOrder.delete(scriptId);
}

function renderLiveSkeleton(scriptId) {
    return `
    <div class="live-panel-head">
        <span class="live-status-line" data-live-status-for="${scriptId}">运行中…</span>
        <span>
            <button class="btn-view-log" data-log-for="${scriptId}">查看日志</button>
            <button class="btn-stop-run" data-live-stop-for="${scriptId}">停止运行</button>
        </span>
    </div>
    <div class="live-summary-strip" data-live-summary-for="${scriptId}"></div>
    <div class="live-api-card-grid" data-live-cards-for="${scriptId}"></div>
    <div class="result-section"><h4>按接口汇总(实时累计，精确数值)</h4><div data-live-table-for="${scriptId}"></div></div>`;
}

/** 迷你趋势线用的极简 echarts 配置——不要坐标轴/图例/提示框，只留一条平滑面积线，
 * 卡片够小的时候任何多余的图表元素都是噪音，只留"形状"本身就够传达趋势。 */
function buildSparklineOption(points) {
    return {
        grid: { left: 2, right: 2, top: 4, bottom: 2 },
        xAxis: { type: 'category', show: false, data: points.map((_, i) => i) },
        yAxis: { type: 'value', show: false },
        tooltip: { show: false },
        series: [{
            type: 'line',
            data: points.map((p) => p.v),
            showSymbol: false,
            smooth: true,
            lineStyle: { width: 2, color: '#2f7bdb' },
            areaStyle: { color: '#2f7bdb', opacity: 0.12 },
        }],
    };
}

function renderLiveSummary(run) {
    const rows = run.apiTable || [];
    const totalReq = rows.reduce((n, r) => n + r.totalRequestNum, 0);
    const totalErr = rows.reduce((n, r) => n + Math.round((r.totalRequestNum * r.errorRate) / 100), 0);
    const totalRps = rows.reduce((n, r) => n + r.rps, 0);
    const errorRate = totalReq > 0 ? Math.round((totalErr / totalReq) * 10000) / 100 : 0;
    const items = [
        ['已覆盖接口数', rows.length],
        ['总请求数', totalReq],
        ['当前总QPS', totalRps.toFixed(2)],
        ['总错误率', `${errorRate}%`],
        ['已运行', `${(run.elapsedMs / 1000).toFixed(1)}s`],
    ];
    return items.map(([label, value]) => `
        <div class="live-summary-item"><div class="live-summary-label">${escapeHtml(label)}</div><div class="live-summary-value">${escapeHtml(value)}</div></div>`).join('');
}

/**
 * 增量更新"接口卡片墙"：新出现的接口追加一张新卡片(不重排已有卡片，见上面
 * 大段注释)，已有的接口只更新数字和迷你趋势线，不整体重绘——不然每 3 秒都要
 * 重新 init 所有 echarts 实例，又费性能又会让已经在看的卡片白屏闪一下。
 */
/**
 * 卡片上只留路径/接口名，不展示域名——一堆卡片里每张都重复一遍域名纯属噪音，
 * 域名/查询串这些精确信息还在卡片的 title 属性(悬浮可看)和下面的汇总表里，
 * 没有丢失，只是卡片这个"扫一眼"的展示层级不需要它。非 URL 形式的名字
 * (如 GetFrontUserInfo_request 这种内部标记名)本来就没有域名，原样返回。
 */
function shortApiName(apiName) {
    if (!/^https?:\/\//i.test(apiName)) return apiName;
    try {
        const u = new URL(apiName);
        return u.pathname + u.search;
    } catch (e) {
        return apiName;
    }
}

const MS_WARN_THRESHOLD = 500; // 超过这个值的响应时间(Max/Min/Avg/95%)标红，用户定的阈值

/** 写一个响应时间类数值到卡片里，顺带按阈值切换标红样式。 */
function setMsStat(card, field, value) {
    const el = card.querySelector(`[data-f="${field}"]`);
    if (!el) return;
    el.textContent = `${value}ms`;
    el.classList.toggle('ms-high', value > MS_WARN_THRESHOLD);
}

function updateLiveApiCards(scriptId, run) {
    const gridEl = document.querySelector(`[data-live-cards-for="${scriptId}"]`);
    if (!gridEl) return; // 面板已经切成最终结果，DOM 不在了，跳过这一轮

    let order = liveApiCardOrder.get(scriptId);
    if (!order) { order = new Map(); liveApiCardOrder.set(scriptId, order); }
    let insts = liveChartInstances.get(scriptId);
    if (!insts) { insts = new Map(); liveChartInstances.set(scriptId, insts); }

    for (const row of run.apiTable || []) {
        const apiName = row.apiName;
        if (!order.has(apiName)) {
            const cardId = order.size;
            order.set(apiName, cardId);
            const card = document.createElement('div');
            card.className = 'live-api-card';
            card.dataset.apiCardId = String(cardId);
            card.innerHTML = `
                <div class="live-api-card-name" title="${escapeHtml(apiName)}">${escapeHtml(shortApiName(apiName))}</div>
                <div class="live-api-card-chart" id="live-api-chart-${escapeHtml(scriptId)}-${cardId}"></div>
                <div class="live-api-card-stats">
                    <div class="live-api-stat"><span class="live-api-stat-label">Max</span><b data-f="max"></b></div>
                    <div class="live-api-stat"><span class="live-api-stat-label">Min</span><b data-f="min"></b></div>
                    <div class="live-api-stat"><span class="live-api-stat-label">Avg</span><b data-f="avg"></b></div>
                    <div class="live-api-stat"><span class="live-api-stat-label">95%</span><b data-f="p95"></b></div>
                    <div class="live-api-stat"><span class="live-api-stat-label">QPS</span><b data-f="rps"></b></div>
                    <div class="live-api-stat" data-f="errBadge"><span class="live-api-stat-label">错误率</span><b data-f="err"></b>%</div>
                </div>`;
            gridEl.appendChild(card);
        }
        const cardId = order.get(apiName);
        const card = gridEl.querySelector(`[data-api-card-id="${cardId}"]`);
        if (!card) continue;
        // 响应时间类数值(Max/Min/Avg/95%)超过 500ms 标红——用户要求的性能阈值，
        // 不是"错误"，是提醒"这个接口变慢了"，和错误率徽标是两件独立的事。
        setMsStat(card, 'max', row.maxRequestTime);
        setMsStat(card, 'min', row.minRequestTime);
        setMsStat(card, 'avg', row.avgRequestTime);
        setMsStat(card, 'p95', row.p95);
        card.querySelector('[data-f="rps"]').textContent = row.rps;
        card.querySelector('[data-f="err"]').textContent = row.errorRate;
        card.querySelector('[data-f="errBadge"]').classList.toggle('bad', row.errorRate > 0);

        const chartEl = document.getElementById(`live-api-chart-${scriptId}-${cardId}`);
        if (chartEl) {
            if (!insts.has(apiName)) insts.set(apiName, echarts.init(chartEl));
            const points = (run.charts && run.charts.avg && run.charts.avg[apiName]) || [];
            insts.get(apiName).setOption(buildSparklineOption(points));
        }
    }
}

function liveStatusLabel(status) {
    return { running: '运行中…', stopping: '正在停止…', completed: '已完成', failed: '失败' }[status] || status;
}

/**
 * 轮询一个 liveMetrics 异步 run 直到跑完，期间把实时曲线+累计表内联画在
 * resultEl 里；跑完后拼出一份和 runner.js 同步执行返回值同样字段的 result
 * 对象，调用现成的 renderResult() 切回去——两条路径跑完之后看到的结构化
 * 结果(checks/markers/apiTable/查看日志按钮)完全一致，用户感知不到差异。
 */
function pollInlineRun(s, runId, resultEl, statusEl) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = renderLiveSkeleton(s.id);
    const liveLogBtn = resultEl.querySelector(`[data-log-for="${s.id}"]`);
    if (liveLogBtn) liveLogBtn.addEventListener('click', () => openLogDrawer(s.id, s.title));
    const stopBtn = resultEl.querySelector(`[data-live-stop-for="${s.id}"]`);
    if (stopBtn) {
        stopBtn.addEventListener('click', async () => {
            stopBtn.disabled = true;
            stopBtn.textContent = '正在停止…';
            try {
                await fetchJson(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' });
            } catch (e) {
                stopBtn.disabled = false;
                stopBtn.textContent = '停止运行';
                alert(`停止失败：${e.message}`);
            }
        });
    }

    return new Promise((resolve) => {
        async function tick() {
            let run;
            try {
                const data = await fetchJson(`/api/runs/${encodeURIComponent(runId)}/live`);
                run = data.run;
            } catch (e) {
                statusEl.textContent = `轮询失败：${e.message}`;
                resolve();
                return;
            }

            // 轮询到的每一轮都存一份，这样运行中点"查看日志"也能看到截至目前的内容，
            // 不用非等脚本跑完不可——lastResults 本来就是给抽屉按需取用的那份缓存。
            lastResults.set(s.id, run);
            statusEl.textContent = `${liveStatusLabel(run.status)}…（已运行 ${(run.elapsedMs / 1000).toFixed(1)}s）`;
            const liveStatusEl = resultEl.querySelector(`[data-live-status-for="${s.id}"]`);
            if (liveStatusEl) liveStatusEl.textContent = liveStatusLabel(run.status);
            const summaryEl = resultEl.querySelector(`[data-live-summary-for="${s.id}"]`);
            if (summaryEl) summaryEl.innerHTML = renderLiveSummary(run);
            updateLiveApiCards(s.id, run);
            const tableEl = resultEl.querySelector(`[data-live-table-for="${s.id}"]`);
            if (tableEl) tableEl.innerHTML = renderAggregateTable(run.apiTable);
            // 抽屉这时候正开着、看的又是这个脚本的日志：跟着刷新，不用用户自己关了重开。
            if (logDrawerEl.classList.contains('open') && logDrawerEl.dataset.openForScriptId === s.id) {
                openLogDrawer(s.id, s.title);
            }

            if (run.status === 'running' || run.status === 'stopping') {
                setTimeout(tick, 3000);
                return;
            }

            // 跑完/失败：丢掉实时图表实例，切回和 runner.js 同步路径一样的结构化结果。
            disposeLiveCharts(s.id);
            const finalResult = {
                runId: run.runId,
                scriptId: run.scriptId,
                title: run.title,
                kind: run.kind,
                startedAt: run.startedAt,
                durationMs: run.elapsedMs,
                exitCode: run.exitCode,
                checks: run.checks || [],
                k6Summary: run.k6Summary || {},
                apiTable: run.apiTable || [],
                markers: run.markers || [],
                tailLines: run.tailLines || [],
                errors: run.errors || [],
                summaryReadError: null,
                proxyInfo: run.proxyInfo || null,
            };
            statusEl.textContent = `完成，耗时 ${(finalResult.durationMs / 1000).toFixed(1)}s（退出码 ${finalResult.exitCode}）`;
            lastResults.set(s.id, finalResult);
            resultEl.innerHTML = renderResult(finalResult);
            const logBtn = resultEl.querySelector('[data-log-for]');
            if (logBtn) logBtn.addEventListener('click', () => openLogDrawer(s.id, s.title));
            const reportBtn = resultEl.querySelector('[data-report-for]');
            if (reportBtn) reportBtn.addEventListener('click', () => openReportDrawer(s.id, s.title));
            resolve();
        }
        tick();
    });
}

async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ------------------------- 菜单 -------------------------

async function loadMenu() {
    const { menu } = await fetchJson('/api/menu');
    sidebarEl.innerHTML = menu.map((top) => renderMenuTop(top)).join('');

    sidebarEl.querySelectorAll('.menu-top').forEach((el) => {
        el.addEventListener('click', () => {
            el.classList.toggle('open');
            const children = el.nextElementSibling;
            if (children) children.classList.toggle('open');
        });
    });

    sidebarEl.querySelectorAll('.menu-child').forEach((el) => {
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            sidebarEl.querySelectorAll('.menu-child').forEach((c) => c.classList.remove('active'));
            el.classList.add('active');
            const top = el.dataset.top;
            const sub = el.dataset.sub;
            const title = el.dataset.title;
            const topTitle = el.dataset.topTitle;
            openFeaturePage(top, sub, topTitle, title);
        });
    });
}

function renderMenuTop(top) {
    const hasAny = (top.children || []).some((c) => c.scriptCount > 0);
    return `
    <div class="menu-top${hasAny ? ' open' : ''}">
        <span>${escapeHtml(top.title)}</span>
        <span class="arrow">▶</span>
    </div>
    <div class="menu-children${hasAny ? ' open' : ''}">
        ${(top.children || []).map((c) => `
            <div class="menu-child" data-top="${top.key}" data-sub="${c.key}"
                 data-title="${escapeHtml(c.title)}" data-top-title="${escapeHtml(top.title)}">
                <span>${escapeHtml(c.title)}</span>
                <span class="count">${c.scriptCount}</span>
            </div>
        `).join('') || '<div class="menu-child" style="color:#5b6271;cursor:default">(暂无二级页面)</div>'}
    </div>`;
}

// ------------------------- 功能页 -------------------------

async function openFeaturePage(top, sub, topTitle, subTitle) {
    contentEl.innerHTML = `<div class="empty-state">加载中…</div>`;
    let scripts = [];
    try {
        const data = await fetchJson(`/api/scripts?top=${encodeURIComponent(top)}&sub=${encodeURIComponent(sub)}`);
        scripts = data.scripts;
    } catch (e) {
        contentEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
        return;
    }

    if (scripts.length === 0) {
        contentEl.innerHTML = `
            <div class="page-header">
                <div class="breadcrumb">${escapeHtml(topTitle)} / ${escapeHtml(subTitle)}</div>
                <h2>${escapeHtml(subTitle)}</h2>
            </div>
            <div class="empty-state">这个功能页暂时还没有挂脚本（在 scriptHub/registry/scripts 里加一个条目即可）</div>`;
        return;
    }

    contentEl.innerHTML = `
        <div class="page-header">
            <div class="breadcrumb">${escapeHtml(topTitle)} / ${escapeHtml(subTitle)}</div>
            <h2>${escapeHtml(subTitle)}</h2>
        </div>
        <div id="cards"></div>`;

    // 按"创建→执行→验证"三段展示，不是把脚本随便堆叠；没有某一段就不渲染
    // 这个小标题。顺序和分组是固定的，和脚本注册的先后顺序无关。
    const SECTIONS = [
        { kind: 'create', title: '创建' },
        { kind: 'seed', title: '执行 / 造数' },
        { kind: 'verify', title: '验证' },
        { kind: 'load', title: '压测' },
    ];
    const cardsEl = document.getElementById('cards');
    cardsEl.innerHTML = SECTIONS.map((sec) => {
        const group = scripts.filter((s) => s.kind === sec.kind);
        if (group.length === 0) return '';
        return `
        <div class="kind-section">
            <h3 class="kind-section-title">${escapeHtml(sec.title)}</h3>
            ${group.map((s) => renderScriptCard(s)).join('')}
        </div>`;
    }).join('');

    scripts.forEach((s) => bindCardEvents(s));
}

function renderParamField(p) {
    if (p.type === 'locked') {
        return `
        <div class="param-row">
            <label class="param-label">${escapeHtml(p.label || p.key)}</label>
            <input type="text" value="${escapeHtml(p.value)}" disabled data-param-key="${p.key}" data-param-type="locked" />
        </div>`;
    }
    if (p.type === 'select') {
        const opts = (p.options || []).map((o) => {
            const value = typeof o === 'string' ? o : o.value;
            const label = typeof o === 'string' ? o : o.label;
            const selected = value === p.default ? ' selected' : '';
            return `<option value="${escapeHtml(value)}"${selected}>${escapeHtml(label)}</option>`;
        }).join('');
        return `
        <div class="param-row">
            <label class="param-label">${escapeHtml(p.label || p.key)}${p.required ? '<span class="req">*</span>' : ''}</label>
            <select data-param-key="${p.key}" data-param-type="select">${opts}</select>
        </div>`;
    }
    if (p.type === 'date') {
        return `
        <div class="param-row">
            <label class="param-label">${escapeHtml(p.label || p.key)}${p.required ? '<span class="req">*</span>' : ''}</label>
            <input type="date" value="${escapeHtml(p.default || '')}" data-param-key="${p.key}" data-param-type="date" />
        </div>`;
    }
    // 兜底：普通文本框
    return `
    <div class="param-row">
        <label class="param-label">${escapeHtml(p.label || p.key)}${p.required ? '<span class="req">*</span>' : ''}</label>
        <input type="text" value="${escapeHtml(p.default || '')}" data-param-key="${p.key}" data-param-type="text" />
    </div>`;
}

const KIND_BADGE = {
    create: '<span class="badge badge-create">创建</span>',
    seed: '<span class="badge badge-seed">造数/执行</span>',
    verify: '<span class="badge badge-verify">验证</span>',
    load: '<span class="badge badge-load">压测</span>',
};

function renderScriptCard(s) {
    const kindBadge = KIND_BADGE[s.kind] || '';
    const unavailable = s.runnable === false
        ? `<div class="unavailable-note">当前不可执行：${escapeHtml(s.unavailableReason || '')}</div>` : '';
    const runLabel = s.kind === 'load' ? '开始压测' : '执行';
    return `
    <div class="script-card" id="card-${s.id}">
        <div class="script-card-head">
            <span class="script-title">${escapeHtml(s.title)}</span>
            ${kindBadge}
        </div>
        <div class="script-desc">${escapeHtml(s.description)}</div>
        ${unavailable}
        <div class="params">${(s.params || []).map(renderParamField).join('')}</div>
        ${s.proxyAllowed === true ? `
        <div class="proxy-toggle-row" title="免费代理有次数和时效性限制：预计注册人数超过20人、或连续5次换代理都测不通目标域名，会自动改走本地IP，不会悄悄失败">
            <label>
                <input type="checkbox" data-use-proxy-for="${s.id}" />
                开启代理IP（实验性，仅限经过核实、全程不碰后台管理接口的脚本）
            </label>
        </div>` : ''}
        <div class="card-actions">
            <button class="btn-run" data-run-id="${s.id}" ${s.runnable === false ? 'disabled' : ''}>${runLabel}</button>
            ${s.hasTestCases ? `<button class="btn-view-testcases" data-testcases-for="${s.id}" data-testcases-title="${escapeHtml(s.title)}">查看用例</button>` : ''}
            <span class="run-status" data-status-for="${s.id}"></span>
        </div>
        <div class="result-panel" data-result-for="${s.id}" style="display:none"></div>
    </div>`;
}

function collectParams(scriptId) {
    const card = document.getElementById(`card-${scriptId}`);
    const params = {};
    card.querySelectorAll('[data-param-key]').forEach((el) => {
        params[el.dataset.paramKey] = el.value;
    });
    return params;
}

/**
 * 读这张卡片上"开启代理IP"复选框的勾选状态——只有 s.proxyAllowed===true 的
 * 脚本(经核实全程不碰后台管理接口的少数白名单脚本)才会渲染这个复选框，其余
 * 卡片上不存在这个元素，querySelector 拿到 null，下面直接按"未勾选"处理，
 * 不需要调用方关心某张卡片有没有这个开关。跟业务参数分开收集，提交时作为
 * POST body 里跟 params 平级的独立字段 useProxy。
 */
function collectUseProxy(scriptId) {
    const card = document.getElementById(`card-${scriptId}`);
    const checkbox = card && card.querySelector(`[data-use-proxy-for="${scriptId}"]`);
    return !!(checkbox && checkbox.checked);
}

function bindCardEvents(s) {
    const btn = document.querySelector(`[data-run-id="${s.id}"]`);
    if (!btn) {
        console.warn(`[ScriptHub] 脚本 ${s.id} (kind=${s.kind}) 没有对应卡片，可能是 SECTIONS 漏配了这个 kind`);
        return;
    }
    btn.addEventListener('click', () => runScript(s));

    const tcBtn = document.querySelector(`[data-testcases-for="${s.id}"]`);
    if (tcBtn) {
        tcBtn.addEventListener('click', () => openTestCasesDrawer(s.id, s.title));
    }
}

async function runScript(s) {
    const btn = document.querySelector(`[data-run-id="${s.id}"]`);
    const statusEl = document.querySelector(`[data-status-for="${s.id}"]`);
    const resultEl = document.querySelector(`[data-result-for="${s.id}"]`);

    btn.disabled = true;
    statusEl.textContent = s.kind === 'load' ? '正在启动压测…' : '执行中…（不展示过程日志，请耐心等待脚本跑完）';
    resultEl.style.display = 'none';

    const startedAt = Date.now();
    try {
        const params = collectParams(s.id);
        const useProxy = collectUseProxy(s.id);
        const { result } = await fetchJson(`/api/scripts/${encodeURIComponent(s.id)}/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ params, useProxy }),
        });
        if (result.kind === 'load') {
            // 压测类：不等待完成，跳到报告详情页自己轮询
            statusEl.textContent = '已启动，正在跳转到报告页…';
            location.href = `/report.html?id=${encodeURIComponent(result.runId)}`;
            return;
        }
        if (result.async === true) {
            // liveMetrics 开关开着的脚本：不跳页，留在原卡片内联轮询展示实时曲线，
            // 跑完后 pollInlineRun 内部会自己切回和同步路径一样的结构化结果渲染。
            await pollInlineRun(s, result.runId, resultEl, statusEl);
            return;
        }
        statusEl.textContent = `完成，耗时 ${(result.durationMs / 1000).toFixed(1)}s（退出码 ${result.exitCode}）`;
        resultEl.style.display = 'block';
        lastResults.set(s.id, result);
        resultEl.innerHTML = renderResult(result);
        const logBtn = resultEl.querySelector('[data-log-for]');
        if (logBtn) logBtn.addEventListener('click', () => openLogDrawer(s.id, s.title));
        const reportBtn = resultEl.querySelector('[data-report-for]');
        if (reportBtn) reportBtn.addEventListener('click', () => openReportDrawer(s.id, s.title));
    } catch (e) {
        statusEl.textContent = `执行失败：${e.message}`;
        resultEl.style.display = 'block';
        resultEl.innerHTML = `<div class="error-block">${escapeHtml(e.message)}</div>`;
    } finally {
        btn.disabled = false;
        void startedAt;
    }
}

// ------------------------- 结果渲染 -------------------------

function renderChecks(checks) {
    if (!checks || checks.length === 0) return '';
    const items = checks.map((c) => {
        const ok = c.fails === 0;
        return `<li class="${ok ? 'check-pass' : 'check-fail'}">
            ${ok ? '✓' : '✗'} ${escapeHtml(c.name)}
            <span class="check-path">(${c.passes}通过/${c.fails}失败 · ${escapeHtml(c.path)})</span>
        </li>`;
    }).join('');
    return `<div class="result-section"><h4>Checks 明细</h4><ul class="check-list">${items}</ul></div>`;
}

function renderK6Summary(k6Summary) {
    if (!k6Summary || Object.keys(k6Summary).length === 0) return '';
    const items = [];
    if (k6Summary.checksRate !== undefined) {
        const good = k6Summary.checksRate >= 100;
        items.push({ label: 'Checks 通过率', value: `${k6Summary.checksRate}%`, cls: good ? 'good' : 'bad' });
    }
    if (k6Summary.iterations !== undefined) items.push({ label: '迭代次数', value: k6Summary.iterations });
    if (k6Summary.iterationDurationMs !== undefined) items.push({ label: '平均迭代耗时', value: `${k6Summary.iterationDurationMs}ms` });
    if (k6Summary.httpReqs !== undefined) items.push({ label: 'HTTP请求数', value: k6Summary.httpReqs });
    if (k6Summary.httpReqFailedRate !== undefined) {
        items.push({ label: 'HTTP失败率', value: `${k6Summary.httpReqFailedRate}%`, cls: k6Summary.httpReqFailedRate > 0 ? 'bad' : 'good' });
    }
    if (k6Summary.httpReqDuration) {
        const d = k6Summary.httpReqDuration;
        items.push({ label: '响应时间avg', value: `${d.avg}ms` });
        items.push({ label: 'P90', value: `${d.p90}ms` });
        items.push({ label: 'P95', value: `${d.p95}ms` });
        items.push({ label: 'P99', value: `${d.p99}ms` });
    }
    if (items.length === 0) return '';
    const grid = items.map((it) => `
        <div class="kv-item">
            <div class="kv-label">${escapeHtml(it.label)}</div>
            <div class="kv-value ${it.cls || ''}">${escapeHtml(it.value)}</div>
        </div>`).join('');
    return `<div class="result-section"><h4>k6 执行汇总</h4><div class="kv-grid">${grid}</div></div>`;
}

function renderApiTable(apiTable) {
    // renderAggregateTable 是 reportShared.js 里和二期压测报告页同一份渲染函数，
    // 字段/样式完全复用，不是另起一套展示逻辑。没有数据(Node Runner 脚本/脚本没发
    // 过HTTP请求)时不显示这块，不展示一个空表格。
    if (!apiTable || apiTable.length === 0) return '';
    return `<div class="result-section"><h4>按接口汇总</h4>${renderAggregateTable(apiTable)}</div>`;
}

function renderMarkers(markers) {
    // ##REPORT## 这个 tag 单独走"报表结果"抽屉(renderReportButton/openReportDrawer)，
    // 不在这里跟其它业务标记(比如 ##TESTCASE##)一起堆在主结果面板——这正是用户要求的
    // "不然混在日志一起看着真的很难受"要解决的问题，报表内容不能再混进来。
    const rest = (markers || []).filter((m) => m.tag !== 'REPORT');
    if (rest.length === 0) return '';
    const blocks = rest.map((m) => `
        <div class="marker-block"><span class="marker-tag">${escapeHtml(m.tag)}</span>${escapeHtml(JSON.stringify(m.data ?? m.raw, null, 2))}</div>`).join('');
    return `<div class="result-section"><h4>业务结论标记</h4>${blocks}</div>`;
}

function renderErrors(errors) {
    if (!errors || errors.length === 0) return '';
    return `<div class="result-section"><h4>错误</h4><div class="error-block">${errors.map(escapeHtml).join('\n')}</div></div>`;
}

function renderFallback(result) {
    // 没有 markers、没有 checks 时的提示：原始日志不在这里直接展开了，改成点击
    // "查看日志"按钮去抽屉里看，这里只留一句提示避免页面看起来空白。
    if ((result.checks && result.checks.length > 0) || (result.markers && result.markers.length > 0)) return '';
    if (!result.tailLines || result.tailLines.length === 0) return '';
    return `<div class="fallback-note">该脚本没有产出结构化的 checks/业务标记，点击右上角"查看日志"看最后几行原始输出</div>`;
}

/**
 * 如实展示"这次有没有真的用上代理"——用户勾了开关不代表一定走了代理（可能
 * 因为预计人数超标、或连续5次预检都没测通目标域名而被自动降级到本地IP），
 * 这里不悄悄隐藏降级，让用户能看到具体原因。没勾开关(requested=false)时
 * 不渲染这块，避免给绝大多数不用代理的常规执行徒增一行无意义信息。
 */
function renderProxyInfo(proxyInfo) {
    if (!proxyInfo || !proxyInfo.requested) return '';
    const debugHtml = proxyInfo.debugSpawn
        ? `<details class="proxy-debug-spawn"><summary>排查用：本次实际 spawn 参数</summary><pre>${escapeHtml(JSON.stringify(proxyInfo.debugSpawn, null, 2))}</pre></details>`
        : '';
    if (proxyInfo.used) {
        return `<div class="result-section proxy-info-used">已通过代理 ${escapeHtml(proxyInfo.proxy || '')} 执行本次${debugHtml}</div>`;
    }
    return `<div class="result-section proxy-info-fallback">未使用代理，已自动改走本地IP${proxyInfo.note ? `：${escapeHtml(proxyInfo.note)}` : ''}${debugHtml}</div>`;
}

function renderLogButton(result) {
    // 不再按"有没有日志行"决定要不要露出这个按钮——跑完的脚本理应随时能点，
    // 哪怕这次真的一行 stderr 都没有，抽屉里也能看到"没有日志输出"这句话，
    // 总比按钮时有时无让人以为是漏做了要好。
    return `<button class="btn-view-log" data-log-for="${escapeHtml(result.scriptId)}">查看日志</button>`;
}

// "报表结果"按钮跟"查看日志"不同：只有脚本真的打过 ##REPORT## marker 才露出
// (大多数脚本不打这个 marker，没有内容可看时不应该出现一个点进去空空如也的按钮)。
function renderReportButton(result) {
    const hasReport = (result.markers || []).some((m) => m.tag === 'REPORT');
    if (!hasReport) return '';
    return `<button class="btn-view-report" data-report-for="${escapeHtml(result.scriptId)}">报表结果</button>`;
}

function renderResult(result) {
    let html = `<div class="result-meta">运行ID ${escapeHtml(result.runId)} · 开始于 ${escapeHtml(result.startedAt)}${renderLogButton(result)}${renderReportButton(result)}</div>`;
    if (result.summaryReadError) {
        html += `<div class="fallback-note">未能读取 k6 汇总文件：${escapeHtml(result.summaryReadError)}</div>`;
    }
    html += renderProxyInfo(result.proxyInfo);
    html += renderErrors(result.errors);
    html += renderMarkers(result.markers);
    html += renderK6Summary(result.k6Summary);
    html += renderApiTable(result.apiTable);
    html += renderChecks(result.checks);
    html += renderFallback(result);
    return html;
}

// ------------------------- 查看用例：右侧抽屉 -------------------------

function closeTestCasesDrawer() {
    testcaseMaskEl.classList.remove('open');
    testcaseDrawerEl.classList.remove('open');
}

testcaseMaskEl.addEventListener('click', closeTestCasesDrawer);
testcaseDrawerCloseEl.addEventListener('click', closeTestCasesDrawer);
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && testcaseDrawerEl.classList.contains('open')) closeTestCasesDrawer();
    if (e.key === 'Escape' && logDrawerEl.classList.contains('open')) closeLogDrawer();
    if (e.key === 'Escape' && reportDrawerEl.classList.contains('open')) closeReportDrawer();
});

// ------------------------- 查看日志：右侧抽屉 -------------------------

function closeLogDrawer() {
    logMaskEl.classList.remove('open');
    logDrawerEl.classList.remove('open');
}

function openLogDrawer(scriptId, scriptTitle) {
    logDrawerEl.dataset.openForScriptId = scriptId; // 供轮询中的脚本判断"抽屉现在开着，要不要跟着刷新"
    const result = lastResults.get(scriptId);
    logDrawerTitleEl.textContent = `执行日志 · ${scriptTitle}`;
    if (!result) {
        logDrawerBodyEl.innerHTML = `<div class="tc-empty">还没有可看的日志</div>`;
    } else if (!result.tailLines || result.tailLines.length === 0) {
        logDrawerBodyEl.innerHTML = `<div class="tc-empty">目前没有日志输出${result.exitCode === null ? '(脚本还在跑，之后可能会有)' : ''}</div>`;
    } else {
        // 跑完之前 exitCode 还是 null，这时候显示"运行中"而不是字面的"退出码 null"。
        const exitLabel = result.exitCode === null ? '运行中' : `退出码 ${result.exitCode}`;
        logDrawerBodyEl.innerHTML = `
            <div class="tc-source-path">运行ID ${escapeHtml(result.runId)} · 耗时 ${(result.durationMs / 1000).toFixed(1)}s · ${exitLabel} · 最后 ${result.tailLines.length} 行</div>
            <div class="marker-block">${result.tailLines.map(escapeHtml).join('\n')}</div>
        `;
    }
    logMaskEl.classList.add('open');
    logDrawerEl.classList.add('open');
}

logMaskEl.addEventListener('click', closeLogDrawer);
logDrawerCloseEl.addEventListener('click', closeLogDrawer);

// ------------------------- 报表结果：右侧抽屉 -------------------------
//
// 跟"查看日志"抽屉展示的是同一个 result.markers，区别只是只取 tag==='REPORT'
// 的那部分，并且按脚本自己声明的 sections 结构(table/json/text)美观渲染，
// 不是原始文本行——用户原话"需要把最后重要的报表能美观的展示出来"。

function closeReportDrawer() {
    reportMaskEl.classList.remove('open');
    reportDrawerEl.classList.remove('open');
}

/** 渲染一个 kind='table' 的 section：columns+rows 拼成跟二期报告页同款的 agg-table，
 *  totalLabel/totalValue(可选)渲染在表格下方，对应人工核对表的"总计"行。 */
function renderReportTableSection(section) {
    const cols = section.columns || [];
    const rows = section.rows || [];
    if (rows.length === 0) return `<div class="tc-empty">无数据</div>`;
    const thead = `<tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr>`;
    const tbody = rows.map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell === null || cell === undefined ? '' : String(cell))}</td>`).join('')}</tr>`).join('');
    const totalLine = (section.totalLabel !== undefined && section.totalValue !== undefined)
        ? `<div class="report-section-total">${escapeHtml(section.totalLabel)}: ${escapeHtml(String(section.totalValue))}</div>`
        : '';
    return `<table class="agg-table report-table">${thead}${tbody}</table>${totalLine}`;
}

/** section.kind 决定渲染方式：table 走表格，json 走格式化代码块，text(或未声明)原样兜底展示。 */
function renderReportSection(section) {
    let bodyHtml;
    if (section.kind === 'table') {
        bodyHtml = renderReportTableSection(section);
    } else if (section.kind === 'json') {
        bodyHtml = `<pre class="marker-block">${escapeHtml(JSON.stringify(section.json, null, 2))}</pre>`;
    } else {
        bodyHtml = `<div class="marker-block">${escapeHtml(section.text || '')}</div>`;
    }
    return `<div class="result-section"><h4>${escapeHtml(section.heading || '')}</h4>${bodyHtml}</div>`;
}

/** 多天查询时每天各打一条 ##REPORT## marker，这里按原始顺序逐块渲染，用分隔线隔开，
 *  跟脚本"按天分隔打印"的习惯保持一致(用户原话"后面的报表部分就要用多天进行分隔打印出来")。 */
function renderReportMarkers(markers) {
    const reportMarkers = (markers || []).filter((m) => m.tag === 'REPORT');
    if (reportMarkers.length === 0) return `<div class="tc-empty">本次运行没有报表结果</div>`;
    return reportMarkers.map((m) => {
        const data = m.data || {};
        const sections = (data.sections || []).map(renderReportSection).join('');
        return `<div class="report-block"><div class="report-block-title">${escapeHtml(data.title || '')}</div>${sections}</div>`;
    }).join('<div class="report-block-divider"></div>');
}

function openReportDrawer(scriptId, scriptTitle) {
    reportDrawerEl.dataset.openForScriptId = scriptId;
    const result = lastResults.get(scriptId);
    reportDrawerTitleEl.textContent = `报表结果 · ${scriptTitle}`;
    reportDrawerBodyEl.innerHTML = result ? renderReportMarkers(result.markers) : `<div class="tc-empty">还没有可看的报表</div>`;
    reportMaskEl.classList.add('open');
    reportDrawerEl.classList.add('open');
}

reportMaskEl.addEventListener('click', closeReportDrawer);
reportDrawerCloseEl.addEventListener('click', closeReportDrawer);

function renderTestCaseField(f) {
    return `
    <div class="tc-field">
        <span class="tc-field-label">${escapeHtml(f.label)}：</span>
        <span class="tc-field-value">${f.value}</span>
    </div>`;
    // 注意：f.value 是后端 testcaseParser.js 已经做过 HTML 转义 + 内联 **粗体**/`代码`
    // 转换后的安全 HTML（来自项目自己的 .md 文件，不是用户输入），这里不再二次
    // escapeHtml，否则会把已经转义过的 &quot; 之类再转义一遍，显示成乱码。
}

function renderTestCaseGroups(groups) {
    if (!groups || groups.length === 0) {
        return `<div class="tc-empty">这份用例文档暂时解析不出结构化表格用例（可能是纯需求叙述，没有"编号+预期/期望"格式的表格）。</div>`;
    }
    return groups.map((g) => `
        <div class="tc-group-title">${escapeHtml(g.title)}</div>
        ${g.cases.map((c) => `
            <div class="tc-case">
                <div class="tc-case-id">${c.caseId}</div>
                ${c.fields.map(renderTestCaseField).join('')}
            </div>
        `).join('')}
    `).join('');
}

// relatedSections 是脚本注册表按需声明的"该脚本专属章节"，后端原样截取对应章节的
// Markdown 原文返回（不是结构化 case，因为这些补测记录本来就是叙述性文字+非标准
// 表格，硬拆成 caseId/fields 等于编造文档没有的格式）。section.raw 已经是后端
// testcaseParser.js 处理过 HTML 转义 + **粗体**/`代码` 内联转换后的安全 HTML，这里
// 不再二次 escapeHtml。section.title 为 null 表示没找到这个章节标题，如实提示。
function renderRelatedSections(sections) {
    if (!sections || sections.length === 0) return '';
    return `
        <div class="tc-section-title">该脚本专属记录（摘自 TESTCASES.md 对应章节，原文未改写）</div>
        ${sections.map((s) => s.title
        ? `<div class="tc-raw-section"><div class="tc-raw-section-heading">${escapeHtml(s.title)}</div><div class="tc-raw-section-body">${s.raw}</div></div>`
        : `<div class="tc-empty">未找到标题包含"${escapeHtml(s.matcher)}"的章节（registry 配置的章节关键词可能需要核对）。</div>`
    ).join('')}
    `;
}

async function openTestCasesDrawer(scriptId, scriptTitle) {
    testcaseDrawerTitleEl.textContent = `用例 · ${scriptTitle}`;
    testcaseDrawerBodyEl.innerHTML = `<div class="tc-empty">加载中…</div>`;
    testcaseMaskEl.classList.add('open');
    testcaseDrawerEl.classList.add('open');
    try {
        const data = await fetchJson(`/api/scripts/${encodeURIComponent(scriptId)}/testcases`);
        const total = (data.groups || []).reduce((n, g) => n + g.cases.length, 0);
        const hasRelated = data.relatedSections && data.relatedSections.length > 0;
        testcaseDrawerBodyEl.innerHTML = `
            <div class="tc-source-path">来源：${escapeHtml(data.sourcePath)}（通用清单共 ${total} 条）</div>
            ${renderRelatedSections(data.relatedSections)}
            ${hasRelated ? '<div class="tc-section-title">套件通用用例清单（A~I，全部脚本共享参考）</div>' : ''}
            ${renderTestCaseGroups(data.groups)}
        `;
    } catch (e) {
        testcaseDrawerBodyEl.innerHTML = `<div class="tc-empty">加载失败：${escapeHtml(e.message)}</div>`;
    }
}

loadMenu().catch((e) => {
    sidebarEl.innerHTML = `<div style="padding:16px;color:#f87171;font-size:13px">菜单加载失败：${escapeHtml(e.message)}</div>`;
});
