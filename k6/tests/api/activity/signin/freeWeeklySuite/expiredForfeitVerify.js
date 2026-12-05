/**
 * freeWeeklySuite —— 验证"充值加赠奖励达标后故意不领取，过了当天(expireTime)是否真的作废"。
 * 用户2026-12-05要求实测这条规则，专用`expiredForfeit`账号（它本来就是"过期作废对照账号"，
 * 角色定位就是"某天签到后故意不领取/充值达标后不领，验证过24点后作废"）。
 *
 * 两阶段，隔天运行：
 *   k6 run -e TENANT_ID=3004 -e STAGE=seed expiredForfeitVerify.js   —— 今天：充值500触发300/500两档
 *     premium"待领取"，不调用claimWeeklyReward，故意留着
 *   k6 run -e TENANT_ID=3004 -e STAGE=verify expiredForfeitVerify.js —— 明天：重新查premiumTiers状态，
 *     并尝试调用claimWeeklyReward(PREMIUM,300)/(PREMIUM,500)，断言应该失败(过期/找不到可领记录)
 *
 * 账号：912026112323 / qwer1234 / userId=171293 / 3004商户
 */

import { check, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getWeeklyCheckInData, waitForTodayRecharge, getDailyCheckInUserList, claimWeeklyReward, REWARD_SOURCE } from './freeWeeklySigninApi.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' } } };

const TENANT_ID = __ENV.TENANT_ID;
const STAGE = __ENV.STAGE || 'seed';
const ACCOUNT = '912026112323';
const PASSWORD = 'qwer1234';
const USER_ID = 171293;
const RECHARGE_AMOUNT = 500;

function dumpRecordTable(adminToken, label) {
    const result = getDailyCheckInUserList(adminToken, USER_ID);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} dayIndex=${r.dayIndex} rewardSource=${r.rewardSource} tierValue=${r.tierValue} receiveMode=${r.receiveMode} receiveTime=${r.receiveTime} checkInDate=${r.checkInDate} expireTime=${r.expireTime}`);
    }
    return list;
}

function stageSeed(adminToken) {
    const token = loginByPasswordRetry(ACCOUNT, PASSWORD);
    if (!token) { logger.error('[ExpiredForfeit-seed] 登录失败'); return; }

    group('今天：充值500触发300/500两档premium待领取，故意不调用claim', () => {
        logger.info(`[ExpiredForfeit-seed] 充值${RECHARGE_AMOUNT}，故意不领取，留到明天验证过期作废`);
        const r = hybridRecharge({ userToken: token, adminToken, userId: USER_ID, amount: RECHARGE_AMOUNT, frontendFirst: true, remark: 'freeWeeklySuite-expiredForfeit故意不领', forceTenant: false });
        logger.info(`[ExpiredForfeit-seed] 充值结果: success=${r?.success}, amount=${r?.amount}, message=${r?.message}`);

        const after = waitForTodayRecharge(token, RECHARGE_AMOUNT, 6, 10);
        logger.info(`[ExpiredForfeit-seed] 充值后todayRecharge=${after?.data?.todayRecharge}`);
        logger.info(`[ExpiredForfeit-seed] premiumTiers=${JSON.stringify(after?.data?.premiumTiers)}`);

        check(after, {
            '充值后300档应达标(status=1待领取)': (d) => d?.data?.premiumTiers?.find((t) => t.minRecharge === 300)?.status === 1,
            '充值后500档应达标(status=1待领取)': (d) => d?.data?.premiumTiers?.find((t) => t.minRecharge === 500)?.status === 1
        });

        dumpRecordTable(adminToken, 'ExpiredForfeit-seed');
        logger.info('[ExpiredForfeit-seed] 埋点完成。明天运行 -e STAGE=verify 验证这两档是否真的过期作废');
    });
}

function stageVerify(adminToken) {
    const token = loginByPasswordRetry(ACCOUNT, PASSWORD);
    if (!token) { logger.error('[ExpiredForfeit-verify] 登录失败'); return; }

    group('明天：验证昨天达标但未领的300/500档充值加赠是否真的过期作废', () => {
        const data = getWeeklyCheckInData(token);
        logger.info(`[ExpiredForfeit-verify] 今天premiumTiers=${JSON.stringify(data.data?.premiumTiers)}, todayRecharge=${data.data?.todayRecharge}`);

        const claim300 = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, 300);
        logger.info(`[ExpiredForfeit-verify] 尝试领取昨天的300档: success=${claim300?.success}, msgCode=${claim300?.msgCode}, msg=${claim300?.msg}`);
        const claim500 = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, 500);
        logger.info(`[ExpiredForfeit-verify] 尝试领取昨天的500档: success=${claim500?.success}, msgCode=${claim500?.msgCode}, msg=${claim500?.msg}`);

        check(claim300, { '昨天的300档今天应该领不到(过期作废)': (r) => r.success === false });
        check(claim500, { '昨天的500档今天应该领不到(过期作废)': (r) => r.success === false });

        dumpRecordTable(adminToken, 'ExpiredForfeit-verify');
    });
}

export default function () {
    if (!TENANT_ID) {
        logger.error('[ExpiredForfeit] 必须传 -e TENANT_ID=3004 运行');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    if (STAGE === 'seed') stageSeed(adminToken);
    else if (STAGE === 'verify') stageVerify(adminToken);
    else logger.error(`[ExpiredForfeit] 未知STAGE=${STAGE}，可选值: seed/verify`);
}
