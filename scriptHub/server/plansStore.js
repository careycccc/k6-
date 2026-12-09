/**
 * 「压测计划」的文件 CRUD —— 每个计划一份 scriptHub/registry/plans/<id>.json，
 * 纯数据，不用数据库；和 scriptHub/registry/scripts/*.js(注册表)不同的是这些文件
 * 由用户在 plans.html 里增删改，不是靠改代码维护，所以单独放一个目录、读写都在
 * 这一个文件里（scripts/*.js 的新增条目仍然是改代码，两者职责不混）。
 *
 * 计划结构：
 *   {
 *     id, title, tenantId, redisUrl, totalOnlineVUs, duration, withdrawAudit,
 *     scenes: [ { key, vus } | { key, pct } ]   // 数组里出现的 key = 这个场景被勾选启用；
 *                                                // login_register 用 vus(独立设并发)，
 *                                                // 其余场景用 pct(按在线人数占比切分)
 *   }
 *
 * 这份 JSON 会在"执行计划"时被 routes.js 转换成 load.mixedScenario 这个既有脚本
 * 条目的表单参数(SCENES=勾选的key列表 + PCT_XXX/LOGIN_REGISTER_VUS 等)，复用
 * liveRunner.js 现成的执行引擎，不新增任何执行路径。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PLANS_DIR = path.join(__dirname, '..', 'registry', 'plans');

function ensureDir() {
    fs.mkdirSync(PLANS_DIR, { recursive: true });
}

function planPath(id) {
    // id 只允许字母数字下划线短横线，避免被构造成路径穿越（虽然这是本地工具，
    // 不暴露公网，但养成习惯比事后排查更便宜）。
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new Error(`非法的计划 id: ${id}`);
    }
    return path.join(PLANS_DIR, `${id}.json`);
}

function listPlans() {
    ensureDir();
    let files;
    try {
        files = fs.readdirSync(PLANS_DIR).filter((f) => f.endsWith('.json'));
    } catch (e) {
        return [];
    }
    const plans = [];
    for (const f of files) {
        try {
            const data = JSON.parse(fs.readFileSync(path.join(PLANS_DIR, f), 'utf-8'));
            plans.push(data);
        } catch (e) {
            // 单个坏文件不影响其它计划列出
        }
    }
    plans.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh'));
    return plans;
}

function getPlan(id) {
    ensureDir();
    const p = planPath(id);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

function validatePlan(data) {
    if (!data || typeof data !== 'object') throw new Error('计划数据格式不对');
    if (!data.title || !String(data.title).trim()) throw new Error('计划标题不能为空');
    if (!Array.isArray(data.scenes) || data.scenes.length === 0) {
        throw new Error('至少要勾选一个场景');
    }
    for (const s of data.scenes) {
        if (!s || !s.key) throw new Error('场景清单里有一项缺少 key');
    }
}

/** 新建(不传 id)或更新(传 id)一个计划，返回保存后的完整对象。 */
function savePlan(data) {
    ensureDir();
    validatePlan(data);
    const id = data.id || `plan_${crypto.randomBytes(5).toString('hex')}`;
    const toSave = { ...data, id };
    fs.writeFileSync(planPath(id), JSON.stringify(toSave, null, 2));
    return toSave;
}

function deletePlan(id) {
    const p = planPath(id);
    if (!fs.existsSync(p)) return false;
    fs.unlinkSync(p);
    return true;
}

module.exports = { listPlans, getPlan, savePlan, deletePlan, PLANS_DIR };
