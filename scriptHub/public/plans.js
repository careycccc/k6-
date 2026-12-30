/**
 * 压测计划管理页 —— 一个"计划"=从 /api/scenes 声明的 6 个混合压测场景里勾选若干个
 * + 各自的并发数/占比 + 几个全局参数，持久化成 scriptHub/registry/plans/<id>.json。
 * 执行计划时后端会把这份 JSON 转换成 load.mixedScenario 这个既有脚本的表单参数
 * (SCENES=勾选的 key 列表 + PCT_XXX)，复用 liveRunner.js 现成的执行引擎，不是
 * 另起一套压测执行逻辑。
 *
 * 纯 hash 路由，不引入任何前端框架：#list(默认)/#new/#edit/<id>。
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

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];

// ------------------------- 列表视图 -------------------------

function renderPlanCard(plan) {
    const sceneCount = (plan.scenes || []).length;
    const sceneTitles = (plan.scenes || []).map((s) => s.key).join(' / ');
    return `
    <div class="script-card">
        <div class="script-card-head">
            <span class="script-title">${escapeHtml(plan.title)}</span>
            <span class="badge badge-load">${sceneCount}个场景</span>
        </div>
        <div class="script-desc">
            租户 ${escapeHtml(plan.tenantId || '')} · 在线人数 ${escapeHtml(String(plan.totalOnlineVUs || ''))}
            · 时长 ${escapeHtml(plan.duration || '')} · 已选场景：${escapeHtml(sceneTitles)}
        </div>
        <div class="card-actions">
            <button class="btn-run" data-run-plan="${plan.id}">执行</button>
            <button class="btn-view-testcases" data-edit-plan="${plan.id}">编辑</button>
            <button class="btn-stop-run" style="margin-top:0" data-delete-plan="${plan.id}">删除</button>
            <span class="run-status" data-plan-status="${plan.id}"></span>
        </div>
    </div>`;
}

async function renderList() {
    appEl.innerHTML = `<div class="empty-state">加载中…</div>`;
    let plans = [];
    try {
        const data = await fetchJson('/api/plans');
        plans = data.plans;
    } catch (e) {
        appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
        return;
    }

    appEl.innerHTML = `
        <div class="page-header">
            <h2>压测计划</h2>
            <div class="breadcrumb">从 6 个混合压测场景(登录注册/浏览/充值/提现/投注/活动)里任意勾选组合，保存成可复用的计划</div>
        </div>
        <div class="card-actions" style="margin-bottom:14px">
            <button class="btn-run" id="new-plan-btn">+ 新建计划</button>
        </div>
        <div id="plan-cards">
            ${plans.length === 0
                ? `<div class="empty-state">还没有任何计划——点上面"新建计划"创建第一个</div>`
                : plans.map(renderPlanCard).join('')}
        </div>`;

    document.getElementById('new-plan-btn').addEventListener('click', () => { location.hash = '#new'; });

    appEl.querySelectorAll('[data-edit-plan]').forEach((btn) => {
        btn.addEventListener('click', () => { location.hash = `#edit/${btn.dataset.editPlan}`; });
    });

    appEl.querySelectorAll('[data-run-plan]').forEach((btn) => {
        btn.addEventListener('click', () => runPlan(btn.dataset.runPlan, btn));
    });

    appEl.querySelectorAll('[data-delete-plan]').forEach((btn) => {
        btn.addEventListener('click', () => deletePlan(btn.dataset.deletePlan));
    });
}

async function runPlan(planId, btn) {
    const statusEl = document.querySelector(`[data-plan-status="${planId}"]`);
    btn.disabled = true;
    statusEl.textContent = '正在启动压测…';
    try {
        const { result } = await fetchJson(`/api/plans/${encodeURIComponent(planId)}/run`, { method: 'POST' });
        statusEl.textContent = '已启动，正在跳转到报告页…';
        location.href = `/report.html?id=${encodeURIComponent(result.runId)}`;
    } catch (e) {
        statusEl.textContent = `启动失败：${e.message}`;
        btn.disabled = false;
    }
}

async function deletePlan(planId) {
    if (!confirm('确定删除这个计划吗？(只删计划配置，不影响已经跑过的历史报告)')) return;
    try {
        await fetchJson(`/api/plans/${encodeURIComponent(planId)}`, { method: 'DELETE' });
        renderList();
    } catch (e) {
        alert(`删除失败：${e.message}`);
    }
}

// ------------------------- 新建/编辑视图 -------------------------

function renderSceneRow(sceneDef, savedEntry) {
    const checked = !!savedEntry;
    const valueField = sceneDef.independent ? 'vus' : 'pct';
    const defaultValue = sceneDef.independent ? sceneDef.defaultVus : sceneDef.defaultPct;
    const currentValue = savedEntry ? (savedEntry[valueField] ?? defaultValue) : defaultValue;
    const valueLabel = sceneDef.independent ? '并发数(VU)' : '占比(%)';
    return `
    <div class="param-row" style="align-items:flex-start">
        <label class="param-label" style="width:170px">
            <input type="checkbox" data-scene-check="${sceneDef.key}" ${checked ? 'checked' : ''} />
            ${escapeHtml(sceneDef.title)}
        </label>
        <div style="flex:1">
            <div style="font-size:12px;color:var(--text-2);margin-bottom:4px">${escapeHtml(sceneDef.description)}</div>
            <span style="font-size:12px;color:var(--text-2);margin-right:6px">${valueLabel}</span>
            <input type="text" style="max-width:100px;display:inline-block"
                data-scene-value="${sceneDef.key}" data-scene-value-field="${valueField}"
                value="${escapeHtml(String(currentValue))}" ${checked ? '' : 'disabled'} />
        </div>
    </div>`;
}

function collectFormPlan(scenesDefs, planId) {
    const get = (id) => document.getElementById(id).value;
    const scenes = [];
    for (const def of scenesDefs) {
        const checkEl = document.querySelector(`[data-scene-check="${def.key}"]`);
        if (!checkEl.checked) continue;
        const valueEl = document.querySelector(`[data-scene-value="${def.key}"]`);
        const field = valueEl.dataset.sceneValueField;
        scenes.push({ key: def.key, [field]: Number(valueEl.value) || 0 });
    }
    return {
        id: planId || undefined,
        title: get('plan-title'),
        tenantId: get('plan-tenant'),
        redisUrl: get('plan-redis'),
        totalOnlineVUs: Number(get('plan-vus')) || 200,
        duration: get('plan-duration') || '60s',
        withdrawAudit: get('plan-audit') === 'true',
        scenes,
    };
}

async function renderEditor(planId) {
    appEl.innerHTML = `<div class="empty-state">加载中…</div>`;
    let scenesDefs = [];
    let plan = null;
    try {
        const scenesData = await fetchJson('/api/scenes');
        scenesDefs = scenesData.scenes;
        if (planId) {
            const planData = await fetchJson(`/api/plans/${encodeURIComponent(planId)}`);
            plan = planData.plan;
        }
    } catch (e) {
        appEl.innerHTML = `<div class="empty-state">加载失败：${escapeHtml(e.message)}</div>`;
        return;
    }

    const sceneMap = {};
    if (plan) for (const s of plan.scenes) sceneMap[s.key] = s;
    // 新建时默认全选，用各场景在 scenes.js 里声明的默认值——和 mixedLoadScenario.js
    // 脚本本身"不传 SCENES/PCT_XXX 时"的老默认行为完全一致，方便对照验证。
    const defaultAllChecked = !plan;

    appEl.innerHTML = `
        <div class="page-header">
            <div class="breadcrumb"><a href="#list">← 返回计划列表</a></div>
            <h2>${plan ? '编辑计划' : '新建计划'}</h2>
        </div>
        <div class="script-card">
            <div class="param-row">
                <label class="param-label">计划标题<span class="req">*</span></label>
                <input type="text" id="plan-title" value="${escapeHtml((plan && plan.title) || '')}" placeholder="例如：首页/充值/提现/投注/活动 混合压测" />
            </div>
            <div class="param-row">
                <label class="param-label">租户ID</label>
                <select id="plan-tenant">
                    ${TENANT_OPTS.map((t) => `<option value="${t}" ${(plan && plan.tenantId) === t || (!plan && t === '3004') ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
            </div>
            <div class="param-row">
                <label class="param-label">Redis地址(留空=默认)</label>
                <input type="text" id="plan-redis" value="${escapeHtml((plan && plan.redisUrl) || '')}" placeholder="redis://localhost:6379" />
            </div>
            <div class="param-row">
                <label class="param-label">在线人数(单机建议几百以内)</label>
                <input type="text" id="plan-vus" value="${escapeHtml(String((plan && plan.totalOnlineVUs) || 200))}" />
            </div>
            <div class="param-row">
                <label class="param-label">压测时长</label>
                <input type="text" id="plan-duration" value="${escapeHtml((plan && plan.duration) || '60s')}" />
            </div>
            <div class="param-row">
                <label class="param-label">提现是否走审核</label>
                <select id="plan-audit">
                    <option value="false" ${!(plan && plan.withdrawAudit) ? 'selected' : ''}>false(仅申请，不审核，默认)</option>
                    <option value="true" ${(plan && plan.withdrawAudit) ? 'selected' : ''}>true(完整走审核放款流程)</option>
                </select>
            </div>

            <div class="kind-section-title" style="margin-top:20px">勾选要启用的场景</div>
            <div id="scene-rows">
                ${scenesDefs.map((def) => renderSceneRow(def, plan ? sceneMap[def.key] : (defaultAllChecked ? { [def.independent ? 'vus' : 'pct']: def.independent ? def.defaultVus : def.defaultPct } : undefined))).join('')}
            </div>

            <div class="card-actions" style="margin-top:16px">
                <button class="btn-run" id="save-plan-btn">保存</button>
                <span class="run-status" id="save-status"></span>
            </div>
        </div>`;

    // 勾选框联动：没勾选的场景，占比/并发数输入框禁用(避免误以为还生效)
    document.querySelectorAll('[data-scene-check]').forEach((el) => {
        el.addEventListener('change', () => {
            const valueEl = document.querySelector(`[data-scene-value="${el.dataset.sceneCheck}"]`);
            valueEl.disabled = !el.checked;
        });
    });

    document.getElementById('save-plan-btn').addEventListener('click', async () => {
        const statusEl = document.getElementById('save-status');
        try {
            const data = collectFormPlan(scenesDefs, planId);
            if (!data.title.trim()) throw new Error('计划标题不能为空');
            if (data.scenes.length === 0) throw new Error('至少要勾选一个场景');
            const url = planId ? `/api/plans/${encodeURIComponent(planId)}` : '/api/plans';
            const method = planId ? 'PUT' : 'POST';
            await fetchJson(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
            });
            location.hash = '#list';
        } catch (e) {
            statusEl.textContent = `保存失败：${e.message}`;
        }
    });
}

// ------------------------- hash 路由 -------------------------

function route() {
    const hash = location.hash || '#list';
    if (hash === '#new') { renderEditor(null); return; }
    const editMatch = hash.match(/^#edit\/(.+)$/);
    if (editMatch) { renderEditor(decodeURIComponent(editMatch[1])); return; }
    renderList();
}

window.addEventListener('hashchange', route);
route();
