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
    <div class="card-actions" style="margin-bottom:10px">
        <button class="btn-run" id="download-report-btn">下载报告(HTML)</button>
    </div>
    <table class="agg-table" id="reports-table">
        <thead><tr>
            <th>序号</th><th>状态</th><th>用例名称</th><th>用例场景</th><th>期望</th><th>实际执行结果</th><th>会员ID</th><th>来源脚本</th><th>时间</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table>`;

    const downloadBtn = document.getElementById('download-report-btn');
    if (downloadBtn) downloadBtn.addEventListener('click', () => downloadStandaloneReport());
}

/**
 * 导出当前这份报告归档为一份独立、不依赖服务端的静态HTML文件——把当前页面已经渲染好
 * 的表格(跟页面上看到的一模一样，包含状态徽标颜色)连同它依赖的style.css原样内联进
 * 一份完整的HTML文档里，本地双击打开就能看，不需要再启动scriptHub服务。
 */
async function downloadStandaloneReport() {
    const table = document.getElementById('reports-table');
    if (!table) return;
    let css = '';
    try {
        const res = await fetch('/style.css');
        css = await res.text();
    } catch (e) {
        console.warn('获取style.css失败，导出文件将缺少样式', e);
    }
    const exportedAt = new Date().toLocaleString('zh-CN', { hour12: false });
    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>报告管理归档导出 - k6 脚本聚合执行平台</title>
<style>${css}</style>
</head>
<body>
    <main class="content" style="max-width:1400px;margin:0 auto">
        <div class="page-header">
            <h2>报告管理(离线导出)</h2>
            <div class="breadcrumb">用例级验证结果归档快照，导出时间：${escapeHtml(exportedAt)}；本文件为静态快照，不会随后续新用例自动更新</div>
        </div>
        ${table.outerHTML}
    </main>
</body>
</html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `scriptHub-reports-${new Date().toISOString().replace(/[:.]/g, '-')}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

fetchJson('/api/reports').then((data) => render(data.reports)).catch((e) => {
    appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
});
