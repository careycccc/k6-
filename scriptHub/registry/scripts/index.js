/**
 * 汇总导出全部脚本注册条目。
 *
 * 新增一个"功能模块"（比如"报表管理→充提报表"）：
 *   1) 新建一个 xxx.js，照着 signin.js 的格式导出一个数组；
 *   2) 在下面 require 进来、拼进 ALL_SCRIPTS 数组。
 * 不需要改 server/ 或 public/ 下任何代码——菜单计数、参数表单都是运行时
 * 从这份数组里统计/读取的。
 *
 * 2026-12-09 批量扩容：盘点发现"活动管理"原来31个业务子目录只接入了6个、
 * "报表管理"也漏了3个真实存在的方向，这次一次性补齐（见下面分组注释），
 * 23个活动新文件+orderSystem并入现有workOrder.js、3个报表新文件、
 * arupi(归到财务管理)、mixedStress(并入现有load.js)。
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

// ---- 2026-12-09 新增：活动管理 23 个此前未接入的子目录 ----
const activityGuideScripts = require('./activityGuide');
const bannerScripts = require('./banner');
const championScripts = require('./champion');
const codeWashingScripts = require('./codeWashing');
const couponScripts = require('./coupon');
const customizePopupScripts = require('./customizePopup');
const dailyTasksScripts = require('./dailyTasks');
const giftCodesScripts = require('./giftCodes');
const giftPackScripts = require('./giftPack');
const inmailScripts = require('./inmail');
const loginPopupScripts = require('./loginPopup');
const luckyDoubleBonusScripts = require('./luckyDoubleBonus');
const newagentScripts = require('./newagent');
const rankingScripts = require('./ranking');
const rechargeGiftPackScripts = require('./rechargeGiftPack');
const redRainActivityScripts = require('./redRainActivity');
const systemActiveScripts = require('./systemActive');
const tagScripts = require('./tag');
const weekCardScripts = require('./weekCard');
const partnerBonusScripts = require('./partnerBonus');
const rescueScripts = require('./rescue');
const memberLimitAdapterScripts = require('./memberLimitAdapter');

// ---- 2026-12-09 新增：报表管理 3 个新方向 ----
const rptDashboardScripts = require('./rptDashboard');
const fbAdScripts = require('./fbAd');
const memberExportScripts = require('./memberExport');

// ---- 2026-12-09 新增：财务管理新增 arupi(外部钱包交易所) ----
const arupiScripts = require('./arupi');

// ---- 2027-01-01 新增：财务管理·测试账号提现模拟出款(saas-dev#1，55条独立用例) ----
const testAccountWithdrawScripts = require('./testAccountWithdraw');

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
    ...activityGuideScripts,
    ...bannerScripts,
    ...championScripts,
    ...codeWashingScripts,
    ...couponScripts,
    ...customizePopupScripts,
    ...dailyTasksScripts,
    ...giftCodesScripts,
    ...giftPackScripts,
    ...inmailScripts,
    ...loginPopupScripts,
    ...luckyDoubleBonusScripts,
    ...newagentScripts,
    ...rankingScripts,
    ...rechargeGiftPackScripts,
    ...redRainActivityScripts,
    ...systemActiveScripts,
    ...tagScripts,
    ...weekCardScripts,
    ...partnerBonusScripts,
    ...rescueScripts,
    ...memberLimitAdapterScripts,
    ...rptDashboardScripts,
    ...fbAdScripts,
    ...memberExportScripts,
    ...arupiScripts,
    ...testAccountWithdrawScripts,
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
