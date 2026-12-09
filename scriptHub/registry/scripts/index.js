/**
 * 汇总导出全部脚本注册条目。
 *
 * 新增一个"功能模块"（比如"报表管理→充提报表"）：
 *   1) 新建一个 xxx.js，照着 signin.js 的格式导出一个数组；
 *   2) 在下面 require 进来、拼进 ALL_SCRIPTS 数组。
 * 不需要改 server/ 或 public/ 下任何代码——菜单计数、参数表单都是运行时
 * 从这份数组里统计/读取的。
 */

const memberScripts = require('./member');
const signinScripts = require('./signin');
const loadScripts = require('./load');
const gameScripts = require('./game');
const inviteWheelScripts = require('./inviteWheel');
const rechargeWheelScripts = require('./rechargeWheel');
const cycleRewardScripts = require('./cycleReward');
const megaJackpotScripts = require('./megaJackpot');
const withdrawalTimeoutScripts = require('./withdrawalTimeout');
const workOrderScripts = require('./workOrder');
const retentionScripts = require('./retention');
const groupReportScripts = require('./groupReport');
const agentHierarchyScripts = require('./agentHierarchy');
const agentL3Scripts = require('./agentL3');
const agentL6Scripts = require('./agentL6');
const financeScripts = require('./finance');
const operationScripts = require('./operation');
const systemToolsScripts = require('./systemTools');

const ALL_SCRIPTS = [
    ...memberScripts,
    ...signinScripts,
    ...loadScripts,
    ...gameScripts,
    ...inviteWheelScripts,
    ...rechargeWheelScripts,
    ...cycleRewardScripts,
    ...megaJackpotScripts,
    ...withdrawalTimeoutScripts,
    ...workOrderScripts,
    ...retentionScripts,
    ...groupReportScripts,
    ...agentHierarchyScripts,
    ...agentL3Scripts,
    ...agentL6Scripts,
    ...financeScripts,
    ...operationScripts,
    ...systemToolsScripts,
];

// 启动期自检：id 必须唯一，menu 必须是 [一级key, 二级key]，否则直接报错，
// 避免写错注册表导致前端菜单/执行悄悄对不上。
const seenIds = new Set();
for (const entry of ALL_SCRIPTS) {
    if (!entry || typeof entry.id !== 'string' || !entry.id) {
        throw new Error('[registry] 存在缺少 id 的脚本条目: ' + JSON.stringify(entry));
    }
    if (seenIds.has(entry.id)) {
        throw new Error(`[registry] 脚本 id 重复: ${entry.id}`);
    }
    seenIds.add(entry.id);
    if (!Array.isArray(entry.menu) || entry.menu.length !== 2) {
        throw new Error(`[registry] 脚本 ${entry.id} 的 menu 字段必须是 [一级key, 二级key]`);
    }
    if (!entry.scriptPath) {
        throw new Error(`[registry] 脚本 ${entry.id} 缺少 scriptPath`);
    }
    if (!Array.isArray(entry.params)) {
        throw new Error(`[registry] 脚本 ${entry.id} 缺少 params（没有参数也要写空数组 []）`);
    }
}

module.exports = { ALL_SCRIPTS };
