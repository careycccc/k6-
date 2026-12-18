/**
 * 压测报告详情页。运行中每 3 秒轮询一次 /api/runs/:id/live（这个 3 秒节奏抄自
 * RunnerGo 前端源码实测出来的真实经验值，不是我们自己定的），状态变成
 * completed/failed 后停止轮询，图表/表格定格在最终态。
 */

const appEl = document.getElementById('app');
const params = new URLSearchParams(location.search);
const runId = params.get('id');

const CHART_SPECS = [
    { key: 'avg', title: '平均响应时间', unit: 'ms' },
    { key: 'rps', title: 'QPS(每秒请求数)', unit: '次/s' },
    { key: 'concurrency', title: '并发数(VUs)', unit: '个' },
    { key: 'tps', title: 'TPS', unit: '次/s' },
    { key: 'p50', title: '50%响应时间线', unit: 'ms' },
    { key: 'p90', title: '90%响应时间线', unit: 'ms' },
    { key: 'p95', title: '95%响应时间线', unit: 'ms' },
    { key: 'p99', title: '99%响应时间线', unit: 'ms' },
];

const chartInstances = {};
let pollTimer = null;

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function statusLabel(status) {
    return { running: '运行中', stopping: '正在停止…', completed: '已完成', failed: '失败' }[status] || status;
}

async function stopCurrentRun() {
    const btn = document.getElementById('report-stop-btn');
    if (btn) { btn.disabled = true; btn.textContent = '正在停止…'; }
    try {
        // 后端路由按 POST 识别这个接口——fetchJson 默认发 GET，这里必须显式传 method。
        await fetchJson(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' });
    } catch (e) {
        if (btn) { btn.disabled = false; btn.textContent = '停止运行'; }
        alert(`停止失败：${e.message}`);
    }
}

async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function renderSkeleton() {
    appEl.innerHTML = `
    <div class="page-header">
        <div class="breadcrumb">运行ID ${escapeHtml(runId || '')}</div>
        <h2 id="report-title">加载中…</h2>
        <div id="report-meta" class="result-meta"></div>
        <div id="report-actions"></div>
    </div>
    <div id="report-errors"></div>
    <div id="report-summary" class="result-section"></div>
    <div class="result-section">
        <h4>聚合报表(按接口)</h4>
        <div id="report-table"></div>
    </div>
    <div class="result-section">
        <h4>实时曲线（每 3 秒刷新）</h4>
        <div class="chart-grid" id="chart-grid">
            ${CHART_SPECS.map((c) => `<div class="chart-box"><div class="chart" id="chart-${c.key}"></div></div>`).join('')}
        </div>
    </div>`;
}

function updateCharts(run) {
    for (const spec of CHART_SPECS) {
        const el = document.getElementById(`chart-${spec.key}`);
        const isNewInstance = !chartInstances[spec.key];
        if (isNewInstance) {
            chartInstances[spec.key] = echarts.init(el);
        }
        let seriesList;
        if (spec.key === 'concurrency') {
            seriesList = [{
                label: 'VUs',
                xData: (run.concurrencySeries || []).map((p) => `${p.t}s`),
                yData: (run.concurrencySeries || []).map((p) => p.v),
            }];
        } else {
            seriesList = toSeriesList(run.charts[spec.key] || {});
        }
        chartInstances[spec.key].setOption(buildChartOption(spec.title, seriesList, spec.unit));
        // echarts.init() 读容器宽度的那一刻，CSS Grid 的最终布局有时还没跑完(实测
        // 会先拿到一个偏窄的中间态宽度，比如 320px，而不是 Grid 分配好的真实宽度)，
        // 之后不会自动感知容器变化——canvas 就一直锁在那个偏窄的初始尺寸，右侧露出
        // 大片空白。每次 setOption 后补一次 resize()，用容器当前的真实尺寸纠正。
        chartInstances[spec.key].resize();
    }
}

// 浏览器窗口尺寸变化时(比如用户拖动窗口)，所有图表跟着重新适配容器宽度。
window.addEventListener('resize', () => {
    for (const key of Object.keys(chartInstances)) chartInstances[key].resize();
});

function renderK6Summary(run) {
    if (!run.k6Summary) return '';
    const s = run.k6Summary;
    const items = [];
    if (s.checksRate !== undefined) items.push(['Checks通过率', `${s.checksRate}%`]);
    if (s.httpReqs !== undefined) items.push(['HTTP请求总数', s.httpReqs]);
    if (s.httpReqFailedRate !== undefined) items.push(['HTTP失败率', `${s.httpReqFailedRate}%`]);
    if (s.httpReqDuration) {
        items.push(['Avg', `${s.httpReqDuration.avg}ms`], ['P90', `${s.httpReqDuration.p90}ms`], ['P95', `${s.httpReqDuration.p95}ms`], ['P99', `${s.httpReqDuration.p99}ms`]);
    }
    if (items.length === 0) return '';
    return `<h4>k6 执行汇总(全程口径)</h4><div class="kv-grid">${items.map(([l, v]) => `
        <div class="kv-item"><div class="kv-label">${escapeHtml(l)}</div><div class="kv-value">${escapeHtml(v)}</div></div>`).join('')}</div>`;
}

function render(run) {
    document.getElementById('report-title').textContent = `${run.title}（${statusLabel(run.status)}）`;
    document.getElementById('report-meta').textContent = `开始于 ${run.startedAt}${run.finishedAt ? ' · 结束于 ' + run.finishedAt : ''} · 已运行 ${(run.elapsedMs / 1000).toFixed(1)}s` +
        (run.generatedFrom ? ` · 来自压测计划 ${run.generatedFrom}` : '') +
        (run.distributed ? ` · 本机${run.workerCount}个进程并行汇总` : '');
    document.getElementById('report-actions').innerHTML = (run.status === 'running' || run.status === 'stopping')
        ? `<button id="report-stop-btn" class="btn-stop-run" ${run.status === 'stopping' ? 'disabled' : ''}>${run.status === 'stopping' ? '正在停止…' : '停止运行'}</button>` : '';
    const stopBtn = document.getElementById('report-stop-btn');
    if (stopBtn) stopBtn.addEventListener('click', stopCurrentRun);
    document.getElementById('report-errors').innerHTML = (run.errors && run.errors.length > 0)
        ? `<div class="result-section"><h4>错误</h4><div class="error-block">${run.errors.map(escapeHtml).join('\n')}</div></div>` : '';
    document.getElementById('report-summary').innerHTML = renderK6Summary(run);
    document.getElementById('report-table').innerHTML = renderAggregateTable(run.totalsTable);
    updateCharts(run);
}

async function poll() {
    let run;
    try {
        const data = await fetchJson(`/api/runs/${encodeURIComponent(runId)}/live`);
        run = data.run;
    } catch (e) {
        appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
        return;
    }
    render(run);
    if (run.status === 'running' || run.status === 'stopping') {
        pollTimer = setTimeout(poll, 3000);
    }
}

if (!runId) {
    appEl.innerHTML = `<div class="empty-state">缺少 id 参数</div>`;
} else {
    renderSkeleton();
    poll();
}
