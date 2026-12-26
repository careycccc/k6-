/**
 * 免费代理IP池 —— 两部分内容：
 * 1) 数据来源跳转：展示后端抓取候选池用的那几个公开网站/项目，点击直接跳转过去看。
 * 2) 随机获取：点一下按钮，后端会从候选池里随机抽一批、实时逐个测试连通性，只把
 *    "刚测通过"的那一条返回——所以这个按钮点下去不是秒回，是真的在等一次网络探测
 *    (/api/proxy-pool/random 内部有并发+多批重试，但免费代理池本身质量参差，遇上
 *    连续几批都测不通的情况、等待时间会明显变长，这是真实情况，不是前端卡死)。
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

function renderSourcesSection(sources, cacheInfo) {
    const cards = sources.map((s) => `
        <div class="source-card">
            <div class="source-name">${escapeHtml(s.name)}</div>
            <div class="source-note">${escapeHtml(s.note)}</div>
            <div class="source-link"><a href="${escapeHtml(s.homepage)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.homepage)}</a></div>
        </div>`).join('');
    const cacheText = cacheInfo.totalCandidates > 0
        ? `候选池当前缓存 ${cacheInfo.totalCandidates} 条，最近一次抓取时间 ${new Date(cacheInfo.fetchedAt).toLocaleString('zh-CN')}${cacheInfo.lastError ? `（部分源抓取失败：${escapeHtml(cacheInfo.lastError)}）` : ''}`
        : '候选池还没抓取过，首次点击"随机获取"时会自动拉取';
    return `
    <div class="result-section">
        <h4>数据来源（点击可跳转查看原始列表）</h4>
        <p style="font-size:13px;color:var(--text-2);margin:0 0 10px">免费代理IP普遍几分钟到几小时就会失效，这里不维护一份静态"保真"列表——候选池只是"可能可用"的原始清单，真正能不能用以下面"随机获取"按钮每次实时测试的结果为准。</p>
        <div class="source-grid">${cards}</div>
        <p style="font-size:12px;color:var(--text-2);margin:10px 0 0">${cacheText}</p>
    </div>`;
}

function renderResultCard(data) {
    if (data.ok) {
        return `
        <div class="result-section">
            <div class="kv-grid">
                <div class="kv-item"><div class="kv-label">IP:PORT</div><div class="kv-value good">${escapeHtml(data.proxy.ip)}:${data.proxy.port}</div></div>
                <div class="kv-item"><div class="kv-label">来源</div><div class="kv-value" style="font-size:13px">${escapeHtml(data.proxy.source)}</div></div>
                <div class="kv-item"><div class="kv-label">响应延迟(本批最低)</div><div class="kv-value good">${data.latencyMs}ms</div></div>
                <div class="kv-item"><div class="kv-label">验证方式</div><div class="kv-value" style="font-size:13px"><span class="badge badge-verify">实时验证</span></div></div>
                <div class="kv-item"><div class="kv-label">验证时间</div><div class="kv-value" style="font-size:13px">${new Date(data.verifiedAt).toLocaleString('zh-CN')}</div></div>
                <div class="kv-item"><div class="kv-label">测试耗时</div><div class="kv-value" style="font-size:13px">本批 ${data.triedCount} 个中 ${data.okCountInBatch} 个连通</div></div>
            </div>
            <p style="font-size:12px;color:var(--text-2);margin:10px 0 0">
                ${escapeHtml(data.note || '')}
                ${data.originSeenByTarget ? `<br/>刚才测试时目标网站看到的来源IP：<code>${escapeHtml(data.originSeenByTarget)}</code>（即代理生效后你的请求对外呈现的出口IP）` : ''}
            </p>
        </div>
        <div class="result-section" id="verifyUrlSection">
            <h4>用这个代理直接验证指定网址（不用再复制去命令行跑）</h4>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <input type="text" id="verifyUrlInput" placeholder="https://www.baidu.com" style="flex:1;min-width:260px;padding:6px 8px;border:1px solid var(--border);border-radius:4px" />
                <button class="btn-run" id="verifyUrlBtn">验证</button>
            </div>
            <div id="verifyUrlResult" style="margin-top:10px"></div>
        </div>`;
    }
    return `
        <div class="result-section">
            <div class="empty-state" style="padding:20px 0">
                获取失败：${escapeHtml(data.reason || '未知原因')}
                <br/><span style="font-size:12px">测试了 ${data.triedCount || 0}/${data.totalCandidates || 0} 个候选，免费代理存活率本来就不稳定，换一批再点一次「随机获取」通常就能拿到。</span>
            </div>
        </div>`;
}

function renderVerifyUrlResult(data) {
    if (data.ok) {
        const codeClass = data.statusCode >= 200 && data.statusCode < 400 ? 'good' : 'bad';
        return `
        <div class="kv-grid">
            <div class="kv-item"><div class="kv-label">HTTP状态码</div><div class="kv-value ${codeClass}">${data.statusCode}</div></div>
            <div class="kv-item"><div class="kv-label">响应耗时</div><div class="kv-value">${data.latencyMs}ms</div></div>
        </div>
        <pre style="font-size:12px;background:#fafafa;border:1px solid var(--border);border-radius:6px;padding:10px;margin-top:8px;white-space:pre-wrap;word-break:break-all;max-height:300px;overflow:auto">${escapeHtml(data.bodyPreview || '(响应体为空)')}</pre>`;
    }
    return `<div class="empty-state" style="padding:14px 0">
        验证失败：${escapeHtml(data.reason || '未知原因')}
        <br/><span style="font-size:12px">免费代理的存活窗口通常只有几秒到几十秒，"随机获取"拿到的那一条可能在你填网址这几秒内就已经失效了——这是数据源本身的特性，不代表功能坏了。重新点一次上面的「随机获取」换一个代理，再立刻验证，通常就能成功。</span>
    </div>`;
}

/** 验证按钮绑定需要知道"当前这一条代理"是谁——每次渲染结果卡片时重新绑定一次，闭包里带上这次的 proxy。 */
function bindVerifyUrlForm(proxy) {
    const btn = document.getElementById('verifyUrlBtn');
    const input = document.getElementById('verifyUrlInput');
    const resultEl = document.getElementById('verifyUrlResult');
    if (!btn) return;
    btn.addEventListener('click', async () => {
        const targetUrl = input.value.trim();
        if (!targetUrl) {
            resultEl.innerHTML = `<div class="empty-state" style="padding:14px 0">请先填目标网址，比如 https://www.baidu.com</div>`;
            return;
        }
        btn.disabled = true;
        btn.textContent = '验证中…';
        resultEl.innerHTML = `<div class="empty-state" style="padding:14px 0">正在通过 ${escapeHtml(proxy.ip)}:${proxy.port} 实际请求这个网址…</div>`;
        try {
            const data = await fetchJson('/api/proxy-pool/test-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ip: proxy.ip, port: proxy.port, targetUrl }),
            });
            resultEl.innerHTML = renderVerifyUrlResult(data);
        } catch (e) {
            resultEl.innerHTML = `<div class="empty-state" style="padding:14px 0">请求失败：${escapeHtml(e.message)}</div>`;
        } finally {
            btn.disabled = false;
            btn.textContent = '验证';
        }
    });
}

function bindRandomButton() {
    const btn = document.getElementById('randomBtn');
    const resultBox = document.getElementById('resultBox');
    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = '正在实时测试候选代理…';
        resultBox.innerHTML = `<div class="empty-state" style="padding:20px 0">正在从候选池随机抽一批、全部并发测试连通性后挑延迟最低的一个，免费代理池质量参差，这一步可能要等几秒到十几秒…</div>`;
        try {
            const data = await fetchJson('/api/proxy-pool/random');
            resultBox.innerHTML = renderResultCard(data);
            if (data.ok) bindVerifyUrlForm(data.proxy);
        } catch (e) {
            resultBox.innerHTML = `<div class="result-section"><div class="empty-state" style="padding:20px 0">请求失败：${escapeHtml(e.message)}</div></div>`;
        } finally {
            btn.disabled = false;
            btn.textContent = '随机获取一个免费代理IP';
        }
    });
}

async function init() {
    try {
        const sourcesData = await fetchJson('/api/proxy-pool/sources');
        appEl.innerHTML = `
        <div class="page-header">
            <h2>免费代理IP</h2>
            <div class="breadcrumb">免费公共代理IP能让HTTP请求伪装成别的IP发出去；因为免费代理存活率低，这里不保证静态列表长期有效，只保证"随机获取"按钮返回的那一条是刚刚实时测过真的能用的</div>
        </div>
        ${renderSourcesSection(sourcesData.sources, sourcesData.cache)}
        <div class="result-section">
            <h4>随机获取一个当前可用的免费代理IP</h4>
            <button class="btn-run" id="randomBtn">随机获取一个免费代理IP</button>
        </div>
        <div id="resultBox"></div>`;
        bindRandomButton();
    } catch (e) {
        appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
    }
}

init();
