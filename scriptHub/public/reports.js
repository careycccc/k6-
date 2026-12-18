/**
 * 报告管理列表页 —— 用例级(不是脚本级)验证结果，供复盘/后台查看。
 * 数据来自各脚本调 k6/libs/testcaseMarker.js 的 reportTestCase() 产出的
 * ##TESTCASE## 标记，脚本跑完由后端(reportsStore.js)落盘成一行一条用例记录。
 * 序号按"当前列表里的位置"现算(最新一条=1)，不是存死的编号——报告本身长期
 * 追加不清理，序号固定会无限增长没意义，位置序号才是复盘时真正想要的"第几条"。
 */

const appEl = document.getElementById('app');

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function kindLabel(kind) {
    return { create: '创建', seed: '执行/造数', verify: '验证', load: '压测' }[kind] || kind || '-';
}

function passedBadge(passed) {
    if (passed === true) return `<span class="badge badge-create">通过</span>`;
    if (passed === false) return `<span class="badge badge-verify">失败</span>`;
    return `<span class="badge">未判定</span>`;
}

async function fetchJson(url) {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function render(reports) {
    if (reports.length === 0) {
        appEl.innerHTML = `<div class="empty-state">还没有任何报告——脚本里调用 reportTestCase() 上报的用例结果会出现在这里</div>`;
        return;
    }
    const rows = reports.map((r, i) => `
        <tr>
            <td>${i + 1}</td>
            <td>${passedBadge(r.passed)}</td>
            <td>${escapeHtml(r.caseName || '-')}</td>
            <td class="wrap-cell">${escapeHtml(r.scenario || '-')}</td>
            <td class="wrap-cell">${escapeHtml(r.expected || '-')}</td>
            <td class="wrap-cell">${escapeHtml(r.actual || '-')}</td>
            <td>${escapeHtml(r.memberId || '-')}</td>
            <td><span class="badge badge-${r.kind === 'verify' ? 'verify' : r.kind === 'create' ? 'create' : 'seed'}">${kindLabel(r.kind)}</span><br/><span style="font-size:12px;color:var(--text-2)">${escapeHtml(r.scriptTitle || '')}</span></td>
            <td>${escapeHtml(r.createdAt || '')}</td>
        </tr>`).join('');
    appEl.innerHTML = `
    <div class="page-header">
        <h2>报告管理</h2>
        <div class="breadcrumb">用例级验证结果归档，长期保留不自动清理；"运行记录"页只保留最近 10 条过程数据</div>
    </div>
    <table class="agg-table">
        <thead><tr>
            <th>序号</th><th>状态</th><th>用例名称</th><th>用例场景</th><th>期望</th><th>实际执行结果</th><th>会员ID</th><th>来源脚本</th><th>时间</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
}

fetchJson('/api/reports').then((data) => render(data.reports)).catch((e) => {
    appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
});
