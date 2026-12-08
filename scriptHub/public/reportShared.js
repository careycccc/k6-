/**
 * report.js / compare.js 共用的渲染逻辑：
 *   - buildChartOption()：原样移植自 RunnerGo fe-open 的
 *     `src/pages/Report/reportDetail/reportContent/index.jsx` 第 310~380 行
 *     `getOption(name, data, unit)`（tooltip/grid/xAxis/yAxis/dataZoom 的配置结构，
 *     以及 20 色循环调色板），去掉了 React/Redux(主题切换)相关的部分，改成纯函数。
 *   - renderAggregateTable()：对应同一个文件 243~308 行 `columns1`（单报告页）和
 *     `ReportContrast/contrastDetail/contrastContent/index.jsx` 267~335 行
 *     `column2`（对比页）——两边字段完全一致，所以这里只写一份。
 */

// 20 色循环调色板，原样取自 RunnerGo reportContent/index.jsx 的 colorList。
const CHART_COLORS = [
    '#FF5959', '#FF9559', '#FFD159', '#8EFF59', '#59FFF5', '#59AFFF', '#5D59FF', '#8E59FF', '#CA59FF', '#FF59DB',
    '#B90000', '#B9A600', '#5CB900', '#00B9AE', '#0098B9', '#0029B9', '#7300B9', '#9F00B9', '#B9006F', '#B94E00',
];

/**
 * @param {string} title 图表标题
 * @param {Array<{label:string, xData:string[], yData:number[]}>} seriesList
 * @param {string} unit y 轴单位
 */
function buildChartOption(title, seriesList, unit) {
    return {
        title: { text: title, left: 'center', textStyle: { fontSize: 14 } },
        tooltip: { trigger: 'axis' },
        grid: { left: '3%', right: '4%', bottom: '3%', top: '15%', containLabel: true },
        xAxis: {
            type: 'category',
            boundaryGap: false,
            data: seriesList[0] ? seriesList[0].xData : [],
            axisLabel: { rotate: 30 },
        },
        yAxis: {
            type: 'value',
            name: unit,
            axisLabel: {
                formatter: (value) => (String(value).length > 6 ? String(value).slice(0, 6) + '…' : value),
            },
        },
        dataZoom: { type: 'inside' },
        series: seriesList.map((s, i) => ({
            name: s.label,
            type: 'line',
            color: CHART_COLORS[i % CHART_COLORS.length],
            data: s.yData,
            showSymbol: false,
        })),
    };
}

/**
 * 把 liveRunner 的 chartSeries[metricKey] = {apiName: [{t,v},...]} 转成
 * buildChartOption 要的 seriesList 形状，x 轴统一格式化成"Ns"。
 */
function toSeriesList(byApi) {
    return Object.keys(byApi).map((apiName) => ({
        label: apiName,
        xData: byApi[apiName].map((p) => `${p.t}s`),
        yData: byApi[apiName].map((p) => p.v),
    }));
}

const AGG_COLUMNS = [
    { key: 'apiName', label: '接口' },
    { key: 'totalRequestNum', label: '总请求数' },
    { key: 'totalRequestTime', label: '总耗时(ms)' },
    { key: 'maxRequestTime', label: 'Max(ms)' },
    { key: 'minRequestTime', label: 'Min(ms)' },
    { key: 'avgRequestTime', label: 'Avg(ms)' },
    { key: 'p90', label: '90%' },
    { key: 'p95', label: '95%' },
    { key: 'p99', label: '99%' },
    { key: 'rps', label: 'QPS' },
    { key: 'srps', label: '成功QPS' },
    { key: 'errorRate', label: '错误率(%)' },
];

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * @param {Array<object>} rows 每行一个 api 的聚合结果（metrics.formatTotalsTable 的输出）；
 *   对比页在调用前先给每行加一个 `__report` 字段(报告名)，这里检测到就自动多渲染一列。
 */
function renderAggregateTable(rows) {
    if (!rows || rows.length === 0) return '<div class="empty-state">暂无数据</div>';
    const hasReportCol = rows.some((r) => r.__report !== undefined);
    const cols = hasReportCol ? [{ key: '__report', label: '报告' }, ...AGG_COLUMNS] : AGG_COLUMNS;
    const thead = cols.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('');
    const tbody = rows.map((r) => {
        const tds = cols.map((c) => `<td>${escapeHtml(r[c.key] ?? '-')}</td>`).join('');
        return `<tr>${tds}</tr>`;
    }).join('');
    return `<table class="agg-table"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`;
}
