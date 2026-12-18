/**
 * 机器管理 —— 对标 RunnerGo 的机器池页面，当前没有多台真实机器，展示的是"本机"
 * 这一条节点的资源快照 + 可调的并行度(workerCount)。这个并行度是全局设置，对
 * 所有声明了"可拆分总量参数"的压测脚本(目前只有 load.mixedScenario)生效——
 * 跑压测计划/直接执行这类脚本时会自动读取这里的配置，不需要每次单独指定。
 */

const appEl = document.getElementById('app');

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function render(snapshot) {
    const loadAvgText = snapshot.loadAvgSupported
        ? snapshot.loadAvg.map((n) => n.toFixed(2)).join(' / ')
        : '不支持(Windows 下 Node 固定返回 0，不是真实负载)';

    appEl.innerHTML = `
    <div class="page-header">
        <h2>机器管理</h2>
        <div class="breadcrumb">当前没有多台真实机器，这里是"本机"这一个节点；并行度对所有声明了可拆分总量参数的压测脚本生效(目前有 混合压测/load.mixedScenario、压测效果演示(httpbin)/load.httpbinDemo 两个)</div>
    </div>
    <div class="result-section">
        <h4>本机资源快照</h4>
        <div class="kv-grid">
            <div class="kv-item"><div class="kv-label">主机名</div><div class="kv-value">${escapeHtml(snapshot.hostname)}</div></div>
            <div class="kv-item"><div class="kv-label">平台</div><div class="kv-value">${escapeHtml(snapshot.platform)}</div></div>
            <div class="kv-item"><div class="kv-label">CPU 核心数</div><div class="kv-value">${snapshot.cpuCount}</div></div>
            <div class="kv-item"><div class="kv-label">CPU 型号</div><div class="kv-value">${escapeHtml(snapshot.cpuModel)}</div></div>
            <div class="kv-item"><div class="kv-label">内存</div><div class="kv-value">${snapshot.freeMemGB}GB 空闲 / ${snapshot.totalMemGB}GB 总量 (已用${snapshot.usedMemPercent}%)</div></div>
            <div class="kv-item"><div class="kv-label">系统负载(1/5/15分钟)</div><div class="kv-value">${escapeHtml(loadAvgText)}</div></div>
        </div>
    </div>
    <div class="result-section">
        <h4>并行度设置</h4>
        <p style="font-size:13px;color:var(--text-2);margin:0 0 10px">同时 spawn 几个 k6 子进程并行跑，各自分到 总量/并行度 的份额，指标合并成一份报告。超过 CPU 核心数(${snapshot.maxWorkers})只会互相抢占资源，不会更快，所以上限就是核心数。设为 1 = 不并行，和改造前完全一样。</p>
        <div style="display:flex;align-items:center;gap:10px">
            <input type="number" id="workerCountInput" min="1" max="${snapshot.maxWorkers}" value="${snapshot.workerCount}" style="width:80px;padding:6px 8px;border:1px solid var(--border);border-radius:4px" />
            <button class="btn-run" id="saveBtn">保存</button>
            <span id="saveMsg" style="font-size:13px;color:var(--text-2)"></span>
        </div>
    </div>`;

    document.getElementById('saveBtn').addEventListener('click', async () => {
        const input = document.getElementById('workerCountInput');
        const msg = document.getElementById('saveMsg');
        const btn = document.getElementById('saveBtn');
        btn.disabled = true;
        try {
            const data = await fetchJson('/api/machine-pool', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ workerCount: Number(input.value) }),
            });
            input.value = data.config.workerCount; // 服务端会夹到 [1, maxWorkers] 范围内，回显真实生效值
            msg.textContent = `已保存，当前并行度=${data.config.workerCount}`;
        } catch (e) {
            msg.textContent = `保存失败：${e.message}`;
        } finally {
            btn.disabled = false;
        }
    });
}

fetchJson('/api/machine-pool').then((data) => render(data.snapshot)).catch((e) => {
    appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
});
