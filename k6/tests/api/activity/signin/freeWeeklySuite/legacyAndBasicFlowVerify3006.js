/**
 * freeWeeklySuite —— 2026-12-11用户要求"把3006上当前开启的全部活动，根据实际配置设计用例
 * 重新回归一遍，一个账号一个用例"。本脚本覆盖继承验证(vipSegmentInheritanceSameDayVerify3006.js)
 * 之外的另外6个活动的"主流程+异常点"：
 *
 *   100023(VIP0,新类型)   —— 已知配置缺陷复现：今天(dayIndex=5)门槛数组[1,1,2,1,2,3,3]第5项
 *                            =vipLevel2，纯VIP0账号今天签不了(msgCode=7122)；VIP做到2后应能正常签
 *   100024(VIP6-7,新类型) —— 门槛数组同100023，远低于VIP6-7，签到/补签/充值加赠主流程验证
 *   100025(VIP1-2,老类型-常驻15天)
 *   100026(VIP8-9,老类型-常驻15天)
 *   100027(VIP3-4,老类型-自定义周期5天，今天activityStartTime=12-11刚好是day1)
 *   100028(VIP11-12,老类型-自定义周期5天，同上)
 *
 * 老类型(activityType=0/2)只有一个会员端接口receiveDailyCheckInReward(今天达标直接领)，没有
 * 单独的"查我的进度"接口——今天对应的dayIndex由(今天-activityStartTime)天数差推算，
 * 门槛(rechargeAmount/rewardType)从rewardDetail[dayIndex-1]读。
 *
 * 用法：k6 run -e TENANT_ID=3006 -e SCENARIO=<100023|100024|100025|100026|100027|100028> legacyAndBasicFlowVerify3006.js
 */

import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getDailyCheckInUserList, getDailyCheckInInfoById, receiveDailyCheckInReward } from '../signinApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, weeklyReSign, claimWeeklyReward, REWARD_SOURCE, waitForTodayRecharge } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel, satisfyResignCondition } from './vipProgressHelper.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '15m' } } };

const TENANT_ID = '3006';
const SCENARIO = __ENV.SCENARIO || '100024';
const PASSWORD = 'qwer1234';

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function lockVipSafely(adminToken, userId, targetVip) {
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    sleep(1);
    const ok = lockVipLevel(adminToken, userId, targetVip, TENANT_ID, false);
    sleep(1);
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    return ok;
}

function registerAndLock(adminToken, targetVip, label) {
    const account = registerPhoneAccount(TENANT_ID, PASSWORD);
    if (!account) { logger.error(`[${label}] 注册失败`); return null; }
    const token = account.token;
    const userInfo = getFrontUserInfo(token);
    const userId = userInfo?.userId;
    logger.info(`[${label}] 注册成功 account=${account.username}, userId=${userId}`);

    const ok = lockVipSafely(adminToken, userId, targetVip);
    check(ok, { [`${label} 锁定VIP=${targetVip}操作应成功发起`]: (v) => v === true });
    sleep(5);
    const after = getUserVipInfo(token);
    logger.info(`[${label}] 锁定后VIP=${after?.level}(预期${targetVip})`);
    check(after, { [`${label} 锁定后VIP应为${targetVip}`]: (v) => v?.level === targetVip });

    return { token, userId, account: account.username };
}

function dumpRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} dayIndex=${r.dayIndex} rewardSource=${r.rewardSource} tierValue=${r.tierValue} receiveMode=${r.receiveMode} checkInDate=${r.checkInDate}`);
    }
    return list;
}

/** 100023/100024新类型基础业务流程：签到+补签+充值加赠，不涉及VIP切换 */
function runNewTypeBasicFlow(adminToken, activityId, targetVip, label) {
    const reg = registerAndLock(adminToken, targetVip, label);
    if (!reg) return;
    const { token, userId } = reg;

    group(`${label}: 今日签到主流程`, () => {
        const before = getWeeklyCheckInData(token);
        logger.info(`[${label}] GetData: ${msgOf(before)}, activityId=${before?.data?.activityId}(预期${activityId}), todayIndex=${before?.data?.todayIndex}`);
        check(before, { [`${label} GetData应成功且命中活动${activityId}`]: (d) => d.success === true && d.data?.activityId === activityId });

        if (!before?.success) {
            logger.error(`${label} GetData失败(msgCode=${before?.msgCode})，这是已知配置缺陷的复现——今天的vipLevel门槛可能高于VIP${targetVip}，不继续后续步骤`);
            return;
        }

        const sign = weeklyCheckIn(token);
        logger.info(`[${label}] WeeklyCheckIn: ${msgOf(sign)}`);
        check(sign, { [`${label} 今日签到应成功`]: (r) => r.success === true });

        const after = getWeeklyCheckInData(token);
        const todayIndex = after?.data?.todayIndex;
        const todayStatus = after?.data?.days?.find((d) => d.dayIndex === todayIndex)?.status;
        check(todayStatus, { [`${label} 签到后today应为已签(status=3)`]: (s) => s === 3 });
    });

    group(`${label}: 充值加赠(premium)主流程`, () => {
        const data = getWeeklyCheckInData(token);
        const tiers = data?.data?.premiumTiers || [];
        const firstTier = tiers[0];
        if (!firstTier) { logger.error(`${label} 没有premiumTiers配置`); return; }

        // 2026-12-11教训：前台小额充值常无对应商品面额导致前台通道全失败，退到后台人工
        // 充值会撞上manualRecharge.js已知假成功bug(返回success但不落库)。放大金额确保走
        // 前台真实成功路径；premiumClaimRule=1(只能领最高档)下放大后可能直接命中更高档，
        // 不死板按firstTier找，改为找"当前status=1"的那档。
        const rechargeAmount = Math.max(firstTier.minRecharge, 1500);
        const rechargeResult = hybridRecharge({
            userToken: token, adminToken, userId, amount: rechargeAmount,
            frontendFirst: true, remark: 'freeWeeklySuite-basicFlowPremium', forceTenant: false
        });
        check(rechargeResult, { [`${label} 充值${rechargeAmount}应成功`]: (r) => r?.success === true });
        sleep(8);

        const after = getWeeklyCheckInData(token);
        const tierAfter = after?.data?.premiumTiers?.find((t) => t.status === 1);
        logger.info(`[${label}] 充值后待领取档位=${JSON.stringify(tierAfter)}`);
        check(tierAfter, { [`${label} 充值达标后应有某个premium档位变为待领取(status=1)`]: (t) => t !== undefined });

        if (tierAfter) {
            const claim = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, tierAfter.minRecharge);
            logger.info(`[${label}] 领取premium: ${msgOf(claim)}`);
            check(claim, { [`${label} premium应能成功领取`]: (r) => r.success === true });
        }
    });

    group(`${label}: 补签(resign)主流程`, () => {
        // 用weeklyReSign尝试补签一个"更早"的天(今天之前的某天，如果不存在/未漏签会收到
        // 对应错误信息，本身就是观察性验证——不强行断言一定成功，只验证接口行为符合预期)
        const data = getWeeklyCheckInData(token);
        const todayIndex = data?.data?.todayIndex;
        if (!todayIndex || todayIndex <= 1) {
            logger.info(`[${label}] todayIndex=${todayIndex}，本周还没有"之前的天"可补签，跳过`);
            return;
        }
        const missedDay = data?.data?.days?.find((d) => d.dayIndex < todayIndex && d.status === 4);
        if (!missedDay) {
            logger.info(`[${label}] 本周之前的天都不是status=4(可补签)，跳过补签验证`);
            return;
        }
        const condMet = satisfyResignCondition(token, adminToken, userId, 1500, 500);
        check(condMet, { [`${label} 补签条件应满足`]: (c) => c.success === true });
        const resign = weeklyReSign(token, missedDay.dayIndex);
        logger.info(`[${label}] 补签dayIndex=${missedDay.dayIndex}: ${msgOf(resign)}`);
        check(resign, { [`${label} 补签应成功`]: (r) => r.success === true });
    });

    dumpRecordTable(adminToken, userId, label);
}

/** 老类型(100025/100026/100027/100028)基础领取流程：今天充值达标后直接领 */
function runLegacyFlow(adminToken, activityId, targetVip, label) {
    const detail = getDailyCheckInInfoById(adminToken, activityId);
    if (!detail) { logger.error(`${label} 查不到活动${activityId}配置`); return; }

    // 2026-12-11修正：cycleCheckInDays是"账号自己累计签到的次数"，不是"活动开始以来的
    // 自然日历天数差"(TESTCASES.md第1304行明确记录"老类型100013周期=总共7次，账号现在
    // 才第3次"这个表述，证实是账号自己的签到次数)。用全新注册、从未参与过这个活动的账号
    // 验证主流程时，"今天"必然就是dayIndex=1(第一次签到)，不需要按日历天数推算。
    const dayIndex = 1;
    const cfg = detail.rewardDetail?.find((d) => d.dayIndex === dayIndex);
    logger.info(`[${label}] 活动${activityId}全新账号第一次签到=dayIndex${dayIndex}, 配置=${JSON.stringify(cfg)}`);

    if (!cfg) { logger.error(`${label} dayIndex=${dayIndex}在rewardDetail里找不到对应配置`); return; }

    const reg = registerAndLock(adminToken, targetVip, label);
    if (!reg) return;
    const { token, userId } = reg;

    group(`${label}: 今天(dayIndex=${dayIndex})充值${cfg.rechargeAmount}达标后领取`, () => {
        // 2026-12-11教训：LocalUSDT渠道"经典模式"内部固定随机50-300到账，完全忽略传入的
        // amount参数——放大amount对这个渠道没有意义。改为"充值一次→尝试领取→不行再充一次"
        // 循环，让多笔随机金额自然累加到超过门槛，比赌一次随机数命中更稳妥；同时每轮充值
        // 都用hybridRecharge(前台优先)，天然规避manualRecharge.js假成功bug(假成功不会让
        // 真实累计充值变多，领取仍会持续失败，不会被误判通过)。
        let receive = null;
        let totalRecharged = 0;
        for (let i = 1; i <= 5; i++) {
            if (cfg.rechargeAmount > 0 && totalRecharged < cfg.rechargeAmount) {
                const rechargeResult = hybridRecharge({
                    userToken: token, adminToken, userId, amount: cfg.rechargeAmount,
                    frontendFirst: true, remark: 'freeWeeklySuite-legacyFlow', forceTenant: false
                });
                if (rechargeResult?.success) totalRecharged += rechargeResult.amount || 0;
                logger.info(`[${label}] 第${i}轮充值: ${JSON.stringify(rechargeResult)}, 累计约${totalRecharged}(门槛${cfg.rechargeAmount})`);
                sleep(8);
            }
            // 2026-12-11教训(用户用118900/118903手动测试戳破)：cfg.rewardType来自
            // rewardDetail[dayIndex-1].rewardType字段，这个字段只是"奖励展示形态"
            // (0=现金/1=商品)标记，不是接口要传的参数——接口固定传0才能成功，即使
            // 配置里day1是1(如100027/100028)也一样。证据：100025(配置0)脚本传0最终
            // 成功；100027/100028(配置1)脚本传1(=cfg.rewardType)持续失败，但用户
            // 手动传0立即成功。专门起的干净账号(118906)想确认"延迟期过后1是否也行"，
            // 但等了87分钟1和0都仍失败——"固定延迟时长"假说本身不成立，没能给出
            // "1到底行不行"的确定性答案，但现有证据已经足够支持"固定传0更稳妥"这个
            // 结论：目前所有观测到成功的案例全部是传0，从未观测到传1成功的案例。
            receive = receiveDailyCheckInReward(token, activityId, 0);
            logger.info(`[${label}] 第${i}次ReceiveDailyCheckInReward: ${msgOf(receive)}`);
            if (receive?.success) break;
            sleep(5);
        }
        check(receive, { [`${label} 今天(dayIndex=${dayIndex})充值达标后应能成功领取`]: (r) => r?.success === true });

        // 重复领取应该失败(防止重复发放)
        const receiveAgain = receiveDailyCheckInReward(token, activityId, 0);
        logger.info(`[${label}] 重复领取(应失败): ${msgOf(receiveAgain)}`);
        check(receiveAgain, { [`${label} 同一天重复领取应该失败(防重复发放)`]: (r) => r.success === false });
    });

    dumpRecordTable(adminToken, userId, label);
}

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);

    if (SCENARIO === '100023') {
        runNewTypeBasicFlow(adminToken, 100023, 0, '[100023-VIP0]');
    } else if (SCENARIO === '100023-vip2') {
        // 异常点验证：VIP做到"今天门槛"(vipLevel2)后，该活动是否恢复可签
        runNewTypeBasicFlow(adminToken, 100023, 2, '[100023-VIP2对照]');
    } else if (SCENARIO === '100024') {
        runNewTypeBasicFlow(adminToken, 100024, 6, '[100024-VIP6]');
    } else if (SCENARIO === '100025') {
        runLegacyFlow(adminToken, 100025, 1, '[100025-VIP1]');
    } else if (SCENARIO === '100026') {
        runLegacyFlow(adminToken, 100026, 8, '[100026-VIP8]');
    } else if (SCENARIO === '100027') {
        runLegacyFlow(adminToken, 100027, 3, '[100027-VIP3]');
    } else if (SCENARIO === '100028') {
        runLegacyFlow(adminToken, 100028, 11, '[100028-VIP11]');
    } else {
        logger.error(`未知SCENARIO=${SCENARIO}`);
    }
}
