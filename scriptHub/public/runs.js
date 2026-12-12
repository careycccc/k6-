/**
 * 运行记录列表页：/api/runs 同时返回一期(seed/verify，跑完即存)和二期(load，异步持久化)
 * 两种运行记录。只有 kind==='load' 的记录才支持"查看报告"/"对比"（有完整的时间序列数据）；
 * seed/verify 的记录本期先不展示详情入口(数据结构不一样，看一期页面里的即时结果即可)。
 */

const appEl = document.getElementById('app');

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function statusLabel(status) {
    return { running: '运行中', completed: '已完成', failed: '失败' }[status] || status;
}

function kindLabel(kind) {
    return { create: '创建', seed: '执行/造数', verify: '验证', load: '压测' }[kind] || kind;
}

async function fetchJson(url) {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function render(runs) {
    if (runs.length === 0) {
        appEl.innerHTML = `<div class="empty-state">还没有任何运行记录——先去脚本页执行一个</div>`;
        return;
    }
    const rows = runs.map((r) => `
        <tr>
            <td>${r.kind === 'load' ? `<input type="checkbox" class="run-pick" value="${escapeHtml(r.runId)}" />` : ''}</td>
            <td>${escapeHtml(r.title)}</td>
            <td><span class="badge badge-${r.kind === 'verify' ? 'verify' : r.kind === 'create' ? 'create' : 'seed'}">${kindLabel(r.kind)}</span></td>
            <td>${statusLabel(r.status)}</td>
            <td>${escapeHtml(r.startedAt || '')}</td>
            <td>${r.durationMs !== undefined && r.durationMs !== null ? (r.durationMs / 1000).toFixed(1) + 's' : '-'}</td>
            <td>${r.kind === 'load' ? `<a href="/report.html?id=${encodeURIComponent(r.runId)}">查看报告</a>` : '-'}</td>
        </tr>`).join('');
    appEl.innerHTML = `
    <div class="page-header">
        <h2>运行记录</h2>
        <div class="breadcrumb">勾选 2 条及以上"压测"类记录可发起聚合对比</div>
    </div>
    <div class="card-actions" style="margin-bottom:10px">
        <button class="btn-run" id="compare-btn" disabled>对比选中记录</button>
    </div>
    <table class="agg-table">
        <thead><tr><th></th><th>脚本</th><th>类型</th><th>状态</th><th>开始时间</th><th>耗时</th><th>操作</th></tr></thead>
        <tbody>${rows}</tbody>
    </table>`;

    const compareBtn = document.getElementById('compare-btn');
    function refreshCompareBtn() {
        const picked = document.querySelectorAll('.run-pick:checked');
        compareBtn.disabled = picked.length < 2;
    }
    document.querySelectorAll('.run-pick').forEach((el) => el.addEventListener('change', refreshCompareBtn));
    compareBtn.addEventListener('click', () => {
        const ids = Array.from(document.querySelectorAll('.run-pick:checked')).map((el) => el.value);
        location.href = `/compare.html?ids=${ids.map(encodeURIComponent).join(',')}`;
    });
}

fetchJson('/api/runs').then((data) => render(data.runs)).catch((e) => {
    appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
});
