/**
 * freeWeeklySuite —— 每日常规推进：对10个核心角色账号(排除故意不操作的对照组)逐个调用
 * `runDailyRoutine`，把"今天该做的事"(签到/领milestone/领premium)补齐，不包含任何
 * "只应该成立一次"的一次性断言，可以安全地每天重跑。
 *
 * 不推进(故意跳过)的对照组：expiredForfeit/noOperation/vipInsufficient(3004,VIP0)。
 * vip6Boundary(3004)额外加一条断言：day6(targetDetail上限VIP10门槛)应该签不了——
 * 今天(2026-12-05)活动开启后第6天，这是这个账号的核心验证点。
 * vipInsufficient(3006)也顺带推进(VIP1能看见活动但day3/6/7应该签不了)，不强制断言今天
 * 具体是第几天对应卡在哪，只记录观察结果。
 * 3003的closeTimingOldMember已经在freeWeeklySigninVerify3003.js的day1/2/3分支里处理，
 * 本脚本不重复。
 *
 * **2026-12-05重要澄清（用户质疑"为什么只有fullAttendance签到成功"后排查确认）**：
 * `resignByBet`/`resignOverLimit`/`premiumAllTiers`/`resignByRecharge`这4个账号
 * `targetVipLevel`只做到VIP6，100016的day6门槛是VIP10——它们今天推进时报
 * "VIP level too low"是**VIP门槛限制导致的预期内结果**，脚本确实每天都在尝试推进它们
 * (不是被漏跑)，不代表用例设计有缺陷。这4个账号的核心验证点(补签/充值加赠规则本身)
 * 在Day1~Day4已经完成，不需要像`fullAttendance`/`vip6Boundary`那样硬撑到day6/day7。
 *
 * 但排查过程中发现了一个**真正的执行缺口**：查这5个账号(含vip6Boundary)的`days[]`，
 * day5(对应2026-12-04)的门槛统一是`vipLevel=0`——不管VIP多高都该能免费正常签到，
 * 但因为"2026-12-04当天完全没有执行任何每日推进"，这5个账号全部白白错过了这个窗口。
 * `resignOverLimit`/`resignByRecharge`的`resign.remainTimes`已经是0(之前验证"补签次数
 * 超限"场景时正常耗尽)，day5这一天已经永久补不回来了；`resignByBet`(remainTimes=1)/
 * `premiumAllTiers`(remainTimes=2)/`vip6Boundary`(remainTimes=2)理论上还能选择性地
 * 用补签补回day5，但是否要补、会不会影响这几个账号各自定位的"次数验证"后续走向，
 * 留给人工决定，本脚本不擅自执行。
 *
 * 用法：
 *   k6 run -e TENANT_ID=3004 dailyRoutineAdvance.js
 *   k6 run -e TENANT_ID=3006 dailyRoutineAdvance.js
 *   k6 run -e TENANT_ID=3007 dailyRoutineAdvance.js
 */

import { check, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { getWeeklyCheckInData, weeklyCheckIn, getDailyCheckInUserList, runDailyRoutine } from './freeWeeklySigninApi.js';
import { getGapActivityConfig, CURRENT_PREMIUM_CLAIM_RULE } from './freeWeeklySigninConfig.js';

export const options = {
    scenarios: { advance: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '15m' } }
};

const TENANT_ID = __ENV.TENANT_ID;

// k6限制：open()只能在init阶段调用
let accounts3004 = [];
try { accounts3004 = open('./state/accounts_3004.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { /* 非3004商户运行时正常读不到 */ }
let accounts3006 = [];
try { accounts3006 = open('./state/accounts_3006.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { /* 同上 */ }
let accounts3007 = [];
try { accounts3007 = open('./state/accounts_3007.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { /* 同上 */ }

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function checkRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${userId} 共${list.length}条`);
    const byDate = {};
    for (const r of list) (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    for (const [date, ids] of Object.entries(byDate)) {
        if (ids.size > 1) logger.warn(`[${label}] ⚠️脏数据: ${date}同时命中${ids.size}个活动(${[...ids].join(',')})`);
    }
    return list;
}

// 这几个账号targetVipLevel只做到VIP6，100016的day6/day7门槛是VIP10/12——它们在day6起
// 推进必然报"VIP level too low"，这是VIP门槛限制导致的预期内结果，不是脚本漏跑/用例缺陷
// (2026-12-05用户质疑后排查确认，见文件头部说明)。
const VIP6_CAPPED_ROLES = new Set(['resignByBet', 'resignOverLimit', 'premiumAllTiers', 'resignByRecharge']);

function advanceAccount(acct, premiumClaimRule, adminToken, label) {
    const token = loginByPasswordRetry(acct.account, acct.password);
    if (!token) {
        logger.error(`[${label}] 登录失败`);
        return;
    }
    const before = getWeeklyCheckInData(token);
    logger.info(`[${label}] 推进前GetData: ${msgOf(before)}, todayIndex=${before.data?.todayIndex}`);
    const routine = runDailyRoutine(token, premiumClaimRule, label);
    const vipTooLow = (routine?.errors || []).some((e) => /VIP level too low/i.test(e));
    if (vipTooLow && VIP6_CAPPED_ROLES.has(acct.role)) {
        logger.info(`[${label}] ⚪ 预期内结果：该角色targetVipLevel=6，今天门槛更高，签不了是VIP限制导致，非异常`);
    }
    logger.info(`[${label}] runDailyRoutine完成: signedToday=${routine?.signedToday}, milestonesClaimed=${JSON.stringify(routine?.milestonesClaimed)}, premiumsClaimed=${JSON.stringify(routine?.premiumsClaimed)}, errors=${JSON.stringify(routine?.errors)}`);
    checkRecordTable(adminToken, acct.userId, label);
}

function advance3004(adminToken) {
    const skip = new Set(['expiredForfeit', 'noOperation', 'vipInsufficient']);
    for (const acct of accounts3004) {
        if (skip.has(acct.role)) {
            logger.info(`[3004-${acct.role}] 故意不操作的对照组，跳过`);
            continue;
        }
        group(`3004-${acct.role}: 今日常规推进`, () => {
            advanceAccount(acct, CURRENT_PREMIUM_CLAIM_RULE, adminToken, `3004-${acct.role}`);
        });
    }

    group('vip6Boundary: day6核心验证——VIP10门槛应该签不了(账号卡在VIP6)', () => {
        const acct = accounts3004.find((a) => a.role === 'vip6Boundary');
        if (!acct) return;
        const token = loginByPasswordRetry(acct.account, acct.password);
        const data = getWeeklyCheckInData(token);
        logger.info(`[vip6Boundary-day6] GetData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
        const sign = weeklyCheckIn(token);
        logger.info(`[vip6Boundary-day6] 尝试今日签到: ${msgOf(sign)}`);
        check(sign, { 'vip6Boundary day6(VIP10门槛) 应该签不了(账号卡在VIP6)': (r) => r.success === false });
        checkRecordTable(adminToken, acct.userId, 'vip6Boundary-day6');
    });
}

function advance3006(adminToken) {
    const advanceRoles = new Set(['premiumHighestOnly', 'resignAllConditionGeneralGame']);
    for (const acct of accounts3006) {
        if (!advanceRoles.has(acct.role)) continue;
        group(`3006-${acct.role}: 今日常规推进`, () => {
            advanceAccount(acct, 1, adminToken, `3006-${acct.role}`); // 3006是HIGHEST_ONLY模式
        });
    }

    group('vipInsufficient(3006): 观察今天是否卡在VIP门槛(不强制断言，只记录)', () => {
        const acct = accounts3006.find((a) => a.role === 'vipInsufficient');
        if (!acct) return;
        const token = loginByPasswordRetry(acct.account, acct.password);
        const data = getWeeklyCheckInData(token);
        logger.info(`[vipInsufficient3006-观察] GetData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
        const sign = weeklyCheckIn(token);
        logger.info(`[vipInsufficient3006-观察] 尝试今日签到: ${msgOf(sign)}`);
        checkRecordTable(adminToken, acct.userId, 'vipInsufficient3006-观察');
    });
}

function advance3007(adminToken) {
    const advanceRoles = new Set(['resignFreeNoCondition']);
    for (const acct of accounts3007) {
        if (!advanceRoles.has(acct.role)) continue;
        group(`3007-${acct.role}: 今日常规推进`, () => {
            advanceAccount(acct, 1, adminToken, `3007-${acct.role}`);
        });
    }
}

export default function () {
    if (!TENANT_ID) {
        logger.error('[DailyAdvance] 必须传 -e TENANT_ID=3004/3006/3007 运行');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    if (TENANT_ID === '3004') advance3004(adminToken);
    else if (TENANT_ID === '3006') advance3006(adminToken);
    else if (TENANT_ID === '3007') advance3007(adminToken);
    else logger.error(`[DailyAdvance] 未知TENANT_ID=${TENANT_ID}，可选值: 3004/3006/3007`);
}
