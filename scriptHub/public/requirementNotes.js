/**
 * 需求特殊说明 —— 记录容易被遗忘/混淆的特殊业务规则(比如"充值未到账"按钮什么
 * 时机出现、"集团导出"什么条件下第一格才有商户号)。数据直接落在 k6/ 目录下的
 * REQUIREMENT_NOTES.md 里(见 server/requirementNotesStore.js)，这个页面只是
 * 对它的展示/新增/查询封装，文件本身也能直接用编辑器打开手动改。
 */

const appEl = document.getElementById('app');
let ALL_NOTES = [];

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 把关键字在文本里的命中部分包一层高亮，其余部分照常转义；keyword 为空就只转义不高亮 */
function escapeAndHighlight(text, keyword) {
    const escaped = escapeHtml(text);
    if (!keyword) return escaped;
    const escapedKeyword = escapeHtml(keyword).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return escaped.replace(new RegExp(escapedKeyword, 'gi'), (m) => `<span class="reqnote-mark">${m}</span>`);
}

async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `请求失败(${res.status})`);
    return body;
}

function renderList(keyword) {
    const kw = (keyword || '').trim();
    const filtered = kw
        ? ALL_NOTES.filter((n) => n.name.toLowerCase().includes(kw.toLowerCase()) || n.description.toLowerCase().includes(kw.toLowerCase()))
        : ALL_NOTES;

    const listEl = document.getElementById('reqnoteList');
    const countEl = document.getElementById('reqnoteCount');
    countEl.textContent = kw ? `共 ${ALL_NOTES.length} 条，匹配 ${filtered.length} 条` : `共 ${ALL_NOTES.length} 条`;

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="empty-state">${ALL_NOTES.length === 0 ? '还没有任何记录——用上面的表单新增第一条' : '没有匹配的记录'}</div>`;
        return;
    }
    listEl.innerHTML = filtered.map((n, i) => `
        <div class="reqnote-card">
            <div class="reqnote-card-head">
                <span class="reqnote-idx">${i + 1}</span>
                <span class="reqnote-name">${escapeAndHighlight(n.name, kw)}</span>
                <span class="reqnote-time">${escapeHtml(n.createdAt)}</span>
            </div>
            <div class="reqnote-desc">${escapeAndHighlight(n.description, kw)}</div>
        </div>`).join('');
}

function render() {
    appEl.innerHTML = `
    <div class="page-header">
        <h2>需求特殊说明</h2>
        <div class="breadcrumb">记录容易被遗忘/混淆的特殊业务规则；数据直接存在 k6/REQUIREMENT_NOTES.md，也可以直接用编辑器打开手动改</div>
    </div>
    <div class="result-section">
        <h4>新增一条说明</h4>
        <div class="reqnote-form">
            <div>
                <label for="reqnoteName">需求名称</label>
                <input type="text" id="reqnoteName" placeholder="例如：充值未到账" maxlength="100" />
            </div>
            <div>
                <label for="reqnoteDesc">需求描述</label>
                <textarea id="reqnoteDesc" placeholder="例如：前台按钮提交出现时机---&gt;只要发起充值就会立马出现"></textarea>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
                <button class="btn-run" id="reqnoteAddBtn">新增记录</button>
                <span class="reqnote-form-msg" id="reqnoteFormMsg"></span>
            </div>
        </div>
    </div>
    <div class="reqnote-toolbar">
        <input type="text" id="reqnoteSearch" placeholder="按需求名称/描述关键字查询…" />
        <span class="reqnote-count" id="reqnoteCount"></span>
    </div>
    <div class="reqnote-list" id="reqnoteList"></div>`;

    document.getElementById('reqnoteAddBtn').addEventListener('click', async () => {
        const nameInput = document.getElementById('reqnoteName');
        const descInput = document.getElementById('reqnoteDesc');
        const msg = document.getElementById('reqnoteFormMsg');
        const btn = document.getElementById('reqnoteAddBtn');
        const name = nameInput.value.trim();
        const description = descInput.value.trim();
        if (!name || !description) {
            msg.className = 'reqnote-form-msg err';
            msg.textContent = '需求名称和需求描述都不能为空';
            return;
        }
        btn.disabled = true;
        msg.className = 'reqnote-form-msg';
        msg.textContent = '提交中…';
        try {
            const data = await fetchJson('/api/requirement-notes', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, description }),
            });
            ALL_NOTES.unshift(data.note);
            nameInput.value = '';
            descInput.value = '';
            msg.className = 'reqnote-form-msg ok';
            msg.textContent = '已新增';
            document.getElementById('reqnoteSearch').value = '';
            renderList('');
        } catch (e) {
            msg.className = 'reqnote-form-msg err';
            msg.textContent = `新增失败：${e.message}`;
        } finally {
            btn.disabled = false;
        }
    });

    document.getElementById('reqnoteSearch').addEventListener('input', (e) => renderList(e.target.value));

    renderList('');
}

fetchJson('/api/requirement-notes').then((data) => {
    ALL_NOTES = data.notes || [];
    render();
}).catch((e) => {
    appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
});
