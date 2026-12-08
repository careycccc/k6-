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
    return { running: '运行中', completed: '已完成', failed: '失败' }[status] || status;
}

async function fetchJson(url) {
    const res = await fetch(url);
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
        if (!chartInstances[spec.key]) {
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
    }
}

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
    document.getElementById('report-meta').textContent = `开始于 ${run.startedAt}${run.finishedAt ? ' · 结束于 ' + run.finishedAt : ''} · 已运行 ${(run.elapsedMs / 1000).toFixed(1)}s`;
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
    if (run.status === 'running') {
        pollTimer = setTimeout(poll, 3000);
    }
}

if (!runId) {
    appEl.innerHTML = `<div class="empty-state">缺少 id 参数</div>`;
} else {
    renderSkeleton();
    poll();
}
