/**
 * freeWeeklySuite —— "同一天先签老类型、当天升VIP6"场景下的完整探测补测。
 *
 * 背景（2026-12-04）：typeRoutingVerify3004.js的T-ROUTE-03只主动调用了"补签"(weeklyReSign)
 * 一个接口，就复现了"同一天拿两份签到奖励"的bug(账号171770)。用户指出：这个"错误场景"下，
 * 目前只请求了补签和(被动观察到的)累计签到奖励，还没主动测过"每日免费签到"(weeklyCheckIn)
 * 和"充值加赠"(claimWeeklyReward PREMIUM)这两类，怕遗漏了哪些触发点——本脚本补齐这两类，
 * 连同补签、累计签到奖励一起，在同一个账号/同一天内依次全部尝试，一次性摸清影响面。
 *
 * 用法：k6 run -e TENANT_ID=3004 sameDayBugFullProbe.js
 */

import { check, sleep, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getDailyCheckInInfoById, receiveDailyCheckInReward } from '../signinApi.js';
import {
    getWeeklyCheckInData,
    weeklyCheckIn,
    weeklyReSign,
    claimWeeklyReward,
    getDailyCheckInUserList,
    REWARD_SOURCE
} from './freeWeeklySigninApi.js';
import { PREMIUM_TIERS } from './freeWeeklySigninConfig.js';
import { ensureVipLevel, getUserVipInfo } from './vipProgressHelper.js';

export const options = {
    scenarios: { probe: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '25m' } }
};

const TENANT_ID = '3004';
const OLD_VIP0_ACTIVITY_ID = 100013;
const NEW_TYPE_VIP_FLOOR = 6;
const PREMIUM_TIER = PREMIUM_TIERS[0]; // 300档

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function recharge(token, adminToken, userId, amount, label) {
    const r = hybridRecharge({ userToken: token, adminToken, userId, amount, frontendFirst: true, remark: `freeWeeklySuite-sameDayProbe-${label}` });
    logger.info(`[${label}] 充值${amount}: success=${r?.success}, amount=${r?.amount}`);
    return !!(r && r.success);
}

function receiveOldWithRetry(token, activityId, rewardType, label) {
    let last = null;
    for (let i = 1; i <= 6; i++) {
        last = receiveDailyCheckInReward(token, activityId, rewardType);
        logger.info(`[${label}] 第${i}次领取老类型${activityId}: ${msgOf(last)}`);
        if (last.success) return last;
        if (i < 6) sleep(10);
    }
    return last;
}

function checkRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${userId} 共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} checkInDate=${r.checkInDate}`);
    }
    const byDate = {};
    for (const r of list) (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    for (const [date, ids] of Object.entries(byDate)) {
        check(ids, { [`${label} ${date}这一天只应命中1个签到活动(实际${[...ids].join(',')})`]: (s) => s.size === 1 });
    }
    return list;
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[SameDayProbe] 必须 -e TENANT_ID=3004 运行(否则请求会路由到别的商户)');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP0_ACTIVITY_ID);
    const day1Cfg = (oldCfg?.rewardDetail || []).find((d) => d.dayIndex === 1);
    if (!day1Cfg) {
        logger.error('[SameDayProbe] 读不到老类型第1天配置，终止');
        return;
    }

    const reg = registerPhoneAccount(TENANT_ID);
    if (!reg || !reg.token) {
        logger.error('[SameDayProbe] 注册失败');
        return;
    }
    const info = getFrontUserInfo(reg.token);
    const userId = info?.userId;
    console.log(`##ACCT##${JSON.stringify({ role: 'sameDayFullProbe', nameCn: '同一天全路径探测账号', tenantId: TENANT_ID, account: reg.username, password: reg.password, userId, createdAt: new Date().toISOString() })}`);
    logger.info(`[SameDayProbe] 新账号userId=${userId} account=${reg.username}`);

    group('步骤1：充值100并领老类型100013第1天(建立"今天已走老类型"的前提)', () => {
        if (!recharge(reg.token, adminToken, userId, day1Cfg.rechargeAmount, 'step1-old')) return;
        const res = receiveOldWithRetry(reg.token, OLD_VIP0_ACTIVITY_ID, day1Cfg.rewardType, 'step1-old');
        check(res, { '步骤1 老类型100013第1天应成功': (r) => r.success === true });
    });

    group(`步骤2：再充值${PREMIUM_TIER.minRecharge - day1Cfg.rechargeAmount}凑够当日累计${PREMIUM_TIER.minRecharge}(新类型充值加赠最低档)`, () => {
        recharge(reg.token, adminToken, userId, PREMIUM_TIER.minRecharge - day1Cfg.rechargeAmount, 'step2-premium-topup');
    });

    group('步骤3：升级到VIP6(新类型最低展示门槛)', () => {
        ensureVipLevel({ userToken: reg.token, adminToken, userId, tenantId: TENANT_ID, targetVipLevel: NEW_TYPE_VIP_FLOOR, vipThresholdMap: {} });
        for (let i = 0; i <= 12; i++) {
            const token = loginByPasswordRetry(reg.username, reg.password);
            const info2 = getUserVipInfo(token);
            logger.info(`[VIP轮询] t=${i}min VIP=${info2?.level} 累计充值=${info2?.recharges}`);
            if (info2?.level >= NEW_TYPE_VIP_FLOOR) break;
            if (i < 12) sleep(60);
        }
    });

    const token = loginByPasswordRetry(reg.username, reg.password);
    const beforeData = getWeeklyCheckInData(token);
    logger.info(`[SameDayProbe] 升级后新类型GetData: ${msgOf(beforeData)}, todayIndex=${beforeData.data?.todayIndex}, todayRecharge=${beforeData.data?.todayRecharge}, signedDays=${beforeData.data?.signedDays}`);

    group('步骤4：主动尝试"每日免费签到"(WeeklyCheckIn)', () => {
        const sign = weeklyCheckIn(loginByPasswordRetry(reg.username, reg.password));
        logger.info(`[步骤4-今日签到] ${msgOf(sign)}`);
        check(sign, { '步骤4 今日签到(今天已在老类型领过)应失败(成功=同一天命中两个类型)': (r) => r.success === false });
    });

    group('步骤5：主动尝试"累计签到奖励"(ClaimWeeklyReward MILESTONE=1天档)', () => {
        const claim = claimWeeklyReward(loginByPasswordRetry(reg.username, reg.password), REWARD_SOURCE.MILESTONE, 1);
        logger.info(`[步骤5-累计签到] ${msgOf(claim)}`);
        check(claim, { '步骤5 累计签到1天档(今天已在老类型领过)应失败(成功=同一天命中两个类型)': (r) => r.success === false });
    });

    group(`步骤6：主动尝试"充值加赠"(ClaimWeeklyReward PREMIUM=${PREMIUM_TIER.minRecharge}档)`, () => {
        const claim = claimWeeklyReward(loginByPasswordRetry(reg.username, reg.password), REWARD_SOURCE.PREMIUM, PREMIUM_TIER.minRecharge);
        logger.info(`[步骤6-充值加赠] ${msgOf(claim)}`);
        check(claim, { '步骤6 充值加赠(今天已在老类型领过)应失败(成功=同一天命中两个类型)': (r) => r.success === false });
    });

    group('步骤7：主动尝试"补签day1"(WeeklyReSign，对照typeRoutingVerify3004.js T-ROUTE-03)', () => {
        const resign = weeklyReSign(loginByPasswordRetry(reg.username, reg.password), 1);
        logger.info(`[步骤7-补签] ${msgOf(resign)}`);
        check(resign, { '步骤7 补签day1(今天已在老类型领过)应失败(成功=同一天命中两个类型)': (r) => r.success === false });
    });

    checkRecordTable(adminToken, userId, '记录表-sameDayFullProbe');
}
