/**
 * 聚合对比页：把多份"压测(load)"运行记录的聚合表(按报告分组堆叠)+8张图(按
 * "报告名·接口名"区分系列)并排展示，对应 RunnerGo 的 ReportContrast 页面——它的
 * 对比表字段和单报告页完全一样(同一套 column2/columns1)，不是另一套指标体系，
 * 这里也不单独设计数据模型。
 */

const appEl = document.getElementById('app');
const params = new URLSearchParams(location.search);
const ids = (params.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);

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

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function fetchJson(url) {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function render(reports) {
    if (reports.length === 0) {
        appEl.innerHTML = `<div class="empty-state">没有找到可对比的运行记录</div>`;
        return;
    }

    const combinedRows = [];
    for (const r of reports) {
        for (const row of (r.totalsTable || [])) {
            combinedRows.push({ __report: r.title, ...row });
        }
    }

    appEl.innerHTML = `
    <div class="page-header">
        <h2>聚合对比</h2>
        <div class="breadcrumb">${reports.map((r) => escapeHtml(r.title)).join(' vs ')}</div>
    </div>
    <div class="result-section">
        <h4>各报告概览</h4>
        <table class="agg-table">
            <thead><tr><th>报告</th><th>状态</th><th>开始时间</th><th>运行时长</th></tr></thead>
            <tbody>${reports.map((r) => `
                <tr><td>${escapeHtml(r.title)}</td><td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.startedAt)}</td><td>${(r.elapsedMs / 1000).toFixed(1)}s</td></tr>`).join('')}</tbody>
        </table>
    </div>
    <div class="result-section">
        <h4>聚合报表(按报告 · 接口)</h4>
        <div>${renderAggregateTable(combinedRows)}</div>
    </div>
    <div class="result-section">
        <h4>曲线对比</h4>
        <div class="chart-grid" id="chart-grid">
            ${CHART_SPECS.map((c) => `<div class="chart-box"><div class="chart" id="chart-${c.key}"></div></div>`).join('')}
        </div>
    </div>`;

    for (const spec of CHART_SPECS) {
        const el = document.getElementById(`chart-${spec.key}`);
        const chart = echarts.init(el);
        let seriesList = [];
        for (const r of reports) {
            if (spec.key === 'concurrency') {
                seriesList.push({
                    label: `${r.title} · VUs`,
                    xData: (r.concurrencySeries || []).map((p) => `${p.t}s`),
                    yData: (r.concurrencySeries || []).map((p) => p.v),
                });
            } else {
                const perApi = toSeriesList(r.charts[spec.key] || {});
                for (const s of perApi) {
                    seriesList.push({ label: `${r.title} · ${s.label}`, xData: s.xData, yData: s.yData });
                }
            }
        }
        chart.setOption(buildChartOption(spec.title, seriesList, spec.unit));
        // 同 report.js：echarts.init() 读到的容器宽度有时早于 CSS Grid 布局完成，
        // canvas 会锁死在一个偏窄的初始尺寸，补一次 resize() 用真实尺寸纠正。这个
        // 页面只渲染一次(不像 report.js 会轮询)，没有这行就会一直错下去。
        chart.resize();
    }
}

if (ids.length < 1) {
    appEl.innerHTML = `<div class="empty-state">缺少 ids 参数</div>`;
} else {
    fetchJson(`/api/runs/compare?ids=${ids.map(encodeURIComponent).join(',')}`)
        .then((data) => render(data.reports))
        .catch((e) => { appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`; });
}
