/**
 * freeWeeklySuite —— 3006商户(activityId=100017)缺口覆盖验证脚本。
 *
 * 100017覆盖的缺口维度（见 TESTCASES.md 六-6.3）：
 *   - premiumClaimRule=1(只能领最高一档) —— D08/D09a
 *   - resign.condition=2(全部达标，充值+投注都要满足) —— E05/E06/E17
 *   - resign.validBetLimitGame=[](全体游戏，不限广商) —— E07
 *   - resign.maxTimes=0(不限次数) —— E08/E16
 *
 * 前提：已跑过 `k6 run -e TENANT_ID=3006 seedAccounts.js`，state/accounts_3006.ndjson
 * 里存在 role=premiumHighestOnly / resignAllConditionGeneralGame 两条 success:true 记录。
 *
 * 2026-12-03补充：seedAccounts.js造数阶段实测两个新注册账号的finalVipLevel都读到了0
 * (充值金额已经够了门槛，但VIP等级字段还没同步，见vipProgressHelper.js注释里描述的
 * 延迟现象)——本脚本运行时先重新用ensureVipLevel核对一次当前VIP，不假设seed阶段记录的
 * finalVipLevel就是最终状态。
 *
 * 今天(活动开启当天，周四)自动把周一~周三算作漏签(Q12已确认)，所以E05/E06/E07/E08/E16
 * 今天就可以跑完，不需要等后续天数。
 *
 * 运行：k6 run -e TENANT_ID=3006 freeWeeklySigninVerify3006.js
 */

import { group, sleep, check } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import {
    getWeeklyCheckInData,
    weeklyCheckIn,
    weeklyReSign,
    claimWeeklyReward,
    getDailyCheckInUserList,
    waitForTodayRecharge,
    runDailyRoutine,
    REWARD_SOURCE,
    DAY_STATUS
} from './freeWeeklySigninApi.js';
import { getGapActivityConfig, getVipThresholdMapForTenant } from './freeWeeklySigninConfig.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { betRun } from '../../../runbet/betRun.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { ensureVipLevel, getUserVipInfo } from './vipProgressHelper.js';

export const options = {
    scenarios: {
        verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '20m' }
    }
};

const TENANT_ID = '3006';
const CFG = getGapActivityConfig(TENANT_ID);

let accounts = [];
try {
    // k6沙箱open()要求静态字面量路径，本脚本固定只服务3006，不走动态拼接。
    accounts = open('./state/accounts_3006.ndjson')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
} catch (error) {
    logger.error(`[Verify3006] 读取state/accounts_3006.ndjson失败: ${error.message}——请先跑 k6 run -e TENANT_ID=3006 seedAccounts.js`);
}

function getAccount(role) {
    const found = accounts.find((a) => a.role === role && a.success);
    if (!found) {
        logger.error(`[Verify3006] 角色${role}在accounts_3006.ndjson里找不到成功记录，跳过相关用例`);
    }
    return found;
}

function freshToken(account) {
    const token = loginByPasswordRetry(account.account, account.password);
    if (!token) {
        logger.error(`[Verify3006] ${account.role}(${account.account})重登失败`);
    }
    return token;
}

/** 复用3004脚本同款"后台记录表核对+脏数据检测"逻辑，见freeWeeklySigninVerify.js注释 */
function verifyRecordTable(adminToken, account, label) {
    const result = getDailyCheckInUserList(adminToken, account.userId);
    if (!result) {
        logger.warn(`[${label}] 查GetDailyCheckInUserList失败，无法核对后台记录表`);
        return;
    }
    const list = result.list || [];
    logger.info(`[${label}] 后台记录表核对: userId=${account.userId} 共${list.length}条记录`);
    for (const r of list.slice(0, 10)) {
        logger.info(
            `[${label}]   orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} ` +
            `receiveAmount=${r.receiveAmount} resignBy=${r.resignBy} checkInDate=${r.checkInDate}`
        );
    }
    const byDate = {};
    for (const r of list) {
        (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    }
    for (const [date, activityIds] of Object.entries(byDate)) {
        if (activityIds.size > 1) {
            logger.warn(`[${label}] ⚠️ 脏数据检测点: ${date}这天同时命中了${activityIds.size}个不同活动(activityId=${[...activityIds].join(',')})`);
        }
    }
}

/**
 * 造数阶段finalVipLevel可能有延迟没同步，验证前重新核对一次，不信任seed阶段的旧记录。
 * 2026-12-03实跑发现：充值成功后VIP等级字段确实有同步延迟(不是接口bug，vipProgressHelper.js
 * 注释原本就提醒过)，单次核对经常还读到旧值——这里补了充值后的轮询重试(最多3次，间隔8秒)，
 * 给服务端一点时间同步，不是查一次就放弃。
 */
function ensureVip(adminToken, account) {
    const thresholdMap = getVipThresholdMapForTenant(TENANT_ID);
    const result = ensureVipLevel({
        userToken: freshToken(account),
        adminToken,
        userId: account.userId,
        tenantId: TENANT_ID,
        targetVipLevel: account.targetVipLevel,
        vipThresholdMap: thresholdMap,
        pinBelowLevel: account.pinBelowLevel
    });

    // 2026-12-03补：vipInsufficient曾经因为下注金额没控制好，VIP从目标1被冲到3，当时
    // 这里的判断只看"finalLevel>=target"，冲过头也会被当成"达标"悄悄放过——这类账号的
    // 存在意义就是"卡在低VIP"，冲过头和没达标一样都是问题，需要单独报警，不能只看>=。
    if (account.pinBelowLevel !== undefined && result.finalLevel !== null && result.finalLevel >= account.pinBelowLevel) {
        logger.error(
            `[VIPCheck] ${account.role}的VIP(${result.finalLevel})已经冲到pinBelowLevel(${account.pinBelowLevel})或以上，` +
            `这个账号对"卡在VIP${account.targetVipLevel}"这个测试目的已经失真，需要排查下注/充值额度是不是又算多了`
        );
    }

    if (result.success && result.finalLevel !== null && result.finalLevel >= account.targetVipLevel) {
        logger.info(`[VIPCheck] ${account.role}已确认VIP${result.finalLevel}达标(目标VIP${account.targetVipLevel})`);
        return result;
    }

    // 充值已经做了(或本来就不需要充)，但VIP字段还没读到位——轮询重试，不是接口bug，是同步延迟
    const maxRetries = 3;
    let finalLevel = result.finalLevel;
    for (let i = 1; i <= maxRetries; i++) {
        sleep(8);
        const recheck = getUserVipInfo(freshToken(account));
        finalLevel = recheck?.level ?? finalLevel;
        logger.info(`[VIPCheck] ${account.role}第${i}次重新核对VIP: ${finalLevel}(目标VIP${account.targetVipLevel})`);
        if (account.pinBelowLevel !== undefined && finalLevel !== null && finalLevel >= account.pinBelowLevel) {
            logger.error(`[VIPCheck] ${account.role}的VIP(${finalLevel})已经冲到pinBelowLevel(${account.pinBelowLevel})或以上，账号对"卡在低VIP"这个测试目的已经失真`);
        }
        if (finalLevel !== null && finalLevel >= account.targetVipLevel) {
            logger.info(`[VIPCheck] ${account.role}同步完成，已确认VIP${finalLevel}达标`);
            return { ...result, finalLevel, success: true };
        }
    }

    logger.warn(
        `[VIPCheck] ${account.role}连续${maxRetries}次重试后VIP仍读到${finalLevel}(目标VIP${account.targetVipLevel}未达标)，` +
        `后续用例如因VIP不足失败，先怀疑是这个同步延迟没完全同步，不是接口bug`
    );
    return { ...result, finalLevel };
}

/** 补签投注条件消耗型进度条，循环下注直到resign.validBetProgress达标或尝试次数耗尽 */
function ensureValidBetProgress(token, targetAmount, roleLabel) {
    const maxAttempts = 6;
    for (let i = 1; i <= maxAttempts; i++) {
        const current = getWeeklyCheckInData(token);
        const progress = current?.data?.resign?.validBetProgress || 0;
        logger.info(`[BetHelper] ${roleLabel} 第${i}次检查，当前有效投注进度=${progress}/${targetAmount}`);
        if (progress >= targetAmount) return true;

        const betResult = betRun(token, roleLabel, TENANT_ID);
        if (!betResult) {
            logger.warn(`[BetHelper] ${roleLabel} 第${i}次下注失败，继续尝试`);
        }
        sleep(2);
    }
    const final = getWeeklyCheckInData(token);
    const finalProgress = final?.data?.resign?.validBetProgress || 0;
    if (finalProgress < targetAmount) {
        logger.warn(`[BetHelper] ${roleLabel} ${maxAttempts}次下注尝试后仍未达到有效投注门槛(${finalProgress}/${targetAmount})，依赖投注的补签用例可能因此验证不完整，不是接口bug`);
    }
    return finalProgress >= targetAmount;
}

export default function () {
    if (accounts.length === 0) {
        logger.error('[Verify3006] 没有可用账号数据，终止本轮验证');
        return;
    }

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error('[Verify3006] 集团后台登录失败，终止');
        return;
    }

    group('SW-D08/D09a: 充值加赠-只能领最高档模式（100017 premiumClaimRule=1）', () => {
        const account = getAccount('premiumHighestOnly');
        if (!account) return;
        ensureVip(adminToken, account);
        const token = freshToken(account);
        if (!token) return;

        const tiers = CFG.PREMIUM_TIERS; // [300->20, 600->35, 1200->70]
        const firstTier = tiers[0];
        const midTier = tiers[1];
        const topTier = tiers[tiers.length - 1];

        // Phase A（D08）：只充到第一档，第一档此时也是"最高已达档"，应该能领
        const recharge1 = hybridRecharge({
            userToken: token, adminToken, userId: account.userId,
            amount: firstTier.minRecharge, frontendFirst: true,
            remark: 'freeWeeklySuite3006-SW-D08单档充值'
        });
        check(recharge1, { 'SW-D08 第1笔充值成功': (r) => r && r.success });
        if (!recharge1 || !recharge1.success) return;

        // 2026-12-03用户确认：todayRecharge同步也有真实处理延迟(不是瞬时的)，不能充值成功
        // 后立刻查，要轮询等它真正反映出来，否则会把"还没同步"误判成"充值没生效"
        const dataA = waitForTodayRecharge(token, firstTier.minRecharge);
        check(dataA, { 'SW-D08 充值后查活动数据成功': (r) => r && r.success });
        logger.info(`[SW-D08] todayRecharge=${dataA.data?.todayRecharge}, premiumTiers=${JSON.stringify(dataA.data?.premiumTiers)}`);

        const claimFirst = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, firstTier.minRecharge);
        check(claimFirst, { [`SW-D08 只达到第一档(${firstTier.minRecharge})时应该能领(它此时就是最高档)`]: (r) => r.success === true });
        logger.info(`[SW-D08] 领取第一档minRecharge=${firstTier.minRecharge}: success=${claimFirst.success}, rewardAmount=${claimFirst.data?.rewardAmount}(期望${firstTier.rewardAmount})`);

        // Phase B（D09a）：继续追加充值，跨越到最高档——此时低档/中档都不该能再领，只有最高档能领
        const topUpAmount = topTier.minRecharge - firstTier.minRecharge;
        const recharge2 = hybridRecharge({
            userToken: token, adminToken, userId: account.userId,
            amount: topUpAmount, frontendFirst: true,
            remark: 'freeWeeklySuite3006-SW-D09a追加充值跨档'
        });
        check(recharge2, { 'SW-D09a 追加充值成功': (r) => r && r.success });
        if (!recharge2 || !recharge2.success) return;

        const dataB = waitForTodayRecharge(token, topTier.minRecharge);
        check(dataB, { 'SW-D09a 追加充值后查活动数据成功': (r) => r && r.success });
        logger.info(`[SW-D09a] todayRecharge=${dataB.data?.todayRecharge}(期望>=${topTier.minRecharge}), premiumTiers=${JSON.stringify(dataB.data?.premiumTiers)}`);

        const claimMid = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, midTier.minRecharge);
        check(claimMid, { [`SW-D09a 已跨越到最高档后，中间档(${midTier.minRecharge})不应该能领`]: (r) => r.success === false });
        logger.info(`[SW-D09a] 尝试领取中间档minRecharge=${midTier.minRecharge}: success=${claimMid.success}, msg=${claimMid.msg || claimMid.raw?.msg}`);

        const claimTop = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, topTier.minRecharge);
        check(claimTop, { [`SW-D09a 最高档(${topTier.minRecharge})应该能领`]: (r) => r.success === true });
        logger.info(`[SW-D09a] 领取最高档minRecharge=${topTier.minRecharge}: success=${claimTop.success}, rewardAmount=${claimTop.data?.rewardAmount}(期望${topTier.rewardAmount})`);

        // D08/D09a本身只测premium档位的边界规则，这里补齐"今日签到+累计天数milestone"，
        // 避免这个账号在后台报表上和用户发现的那几个账号一样变成"充值到位但签到/累计奖励
        // 全是待领取"的半成品状态。
        runDailyRoutine(token, CFG.PREMIUM_CLAIM_RULE, 'SW-D08/D09a-premiumHighestOnly');

        verifyRecordTable(adminToken, account, 'SW-D08/D09a');
    });

    group('SW-E05/E06/E07/E17/E08/E16: 补签-全部达标+全体游戏+不限次数（100017）', () => {
        const account = getAccount('resignAllConditionGeneralGame');
        if (!account) return;
        ensureVip(adminToken, account);
        const token = freshToken(account);
        if (!token) return;

        const resignCfg = CFG.RESIGN_CONFIG;
        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-E05 查活动数据成功': (r) => r && r.success });
        if (!current.success) return;

        // 2026-12-03踩坑修正：必须放在"本周没有漏签天可补"的提前return之前——这个账号
        // 之前跑过的轮次已经把本周漏签天全部补完(maxTimes=0不限次数)，missedDays经常是
        // 空的，如果放在后面(紧跟补签循环)会跟着提前return一起被跳过，runDailyRoutine
        // 永远执行不到，账号照样留下"今天没签、累计奖励没领"的半成品状态。
        runDailyRoutine(token, CFG.PREMIUM_CLAIM_RULE, 'SW-E05-resignAllConditionGeneralGame');

        const missedDays = (current.data.days || [])
            .filter((d) => d.status === DAY_STATUS.MISSED_OR_NOT_MET && d.dayIndex < current.data.todayIndex)
            .map((d) => d.dayIndex);
        logger.info(`[SW-E05] todayIndex=${current.data.todayIndex}, 本周可补签漏签天=${JSON.stringify(missedDays)}, maxTimes=${resignCfg.maxTimes}(0=不限)`);

        if (missedDays.length === 0) {
            logger.warn('[SW-E05] 本周没有漏签天可补，SW-E05~E17/E08/E16这组用例今天跳过');
            return;
        }

        const [day1, ...restDays] = missedDays;

        // SW-E05负例：只充值达标，不下注——condition=ALL要求两者都满足，预期补签失败
        const recharge = hybridRecharge({
            userToken: token, adminToken, userId: account.userId,
            amount: resignCfg.rechargeAmount, frontendFirst: true,
            remark: `freeWeeklySuite3006-SW-E05负例充值day${day1}`
        });
        check(recharge, { 'SW-E05 负例充值成功': (r) => r && r.success });
        sleep(2);

        const resignNegative = weeklyReSign(token, day1);
        check(resignNegative, { [`SW-E05 condition=ALL只满足充值不满足投注时，补day${day1}应该失败`]: (r) => r.success === false });
        logger.info(`[SW-E05] 只充值不下注，补day${day1}: success=${resignNegative.success}, msg=${resignNegative.msg || resignNegative.raw?.msg}`);

        // 补上投注条件（SW-E06：validBetLimitGame=[]全体游戏，betRun随机游戏下注本身就在验证"不限广商"）
        const betOk = ensureValidBetProgress(token, resignCfg.validBetAmount, `${account.role}-day${day1}`);
        if (!betOk) {
            logger.warn(`[SW-E06] 有效投注门槛没达标，day${day1}这条正例可能也会失败，不代表condition=ALL判断有问题`);
        }

        // SW-E05正例 + SW-E06 + SW-E17：两个条件都满足后，补签应该成功，并核对resignBy标记
        const resignPositive = weeklyReSign(token, day1);
        check(resignPositive, { [`SW-E05 充值+投注都达标后，补day${day1}应该成功`]: (r) => r.success === true });
        logger.info(`[SW-E05/E06] 充值+投注都达标，补day${day1}: success=${resignPositive.success}, rewardAmount=${resignPositive.data?.rewardAmount}`);

        // SW-E08/E16：maxTimes=0不限次数——继续对剩余漏签天重复"充值+投注达标→补签"，每一次都应该成功，
        // 不会像3004(maxTimes=2)那样第N+1次被次数上限拒绝。
        for (const dayIndex of restDays) {
            const rechargeN = hybridRecharge({
                userToken: token, adminToken, userId: account.userId,
                amount: resignCfg.rechargeAmount, frontendFirst: true,
                remark: `freeWeeklySuite3006-SW-E08不限次数充值day${dayIndex}`
            });
            if (!rechargeN || !rechargeN.success) {
                logger.error(`[SW-E08] day${dayIndex}补签前充值失败，跳过这一天`);
                continue;
            }
            sleep(2);

            const betOkN = ensureValidBetProgress(token, resignCfg.validBetAmount, `${account.role}-day${dayIndex}`);
            if (!betOkN) {
                logger.warn(`[SW-E08] day${dayIndex}有效投注门槛没达标，跳过这一天的补签断言`);
                continue;
            }

            const resignN = weeklyReSign(token, dayIndex);
            check(resignN, { [`SW-E08/E16 maxTimes=0不限次数，补day${dayIndex}(第${restDays.indexOf(dayIndex) + 2}次补签)应该成功`]: (r) => r.success === true });
            logger.info(`[SW-E08/E16] 第${restDays.indexOf(dayIndex) + 2}次补签 day${dayIndex}: success=${resignN.success}`);
        }

        verifyRecordTable(adminToken, account, 'SW-E05/E06/E07/E17/E08/E16');
    });

    group('SW-B05/E23: VIP不足对照（100017 targetDetail下限VIP1，day3/day6/day7门槛更高）', () => {
        const account = getAccount('vipInsufficient');
        if (!account) return;
        ensureVip(adminToken, account);
        const token = freshToken(account);
        if (!token) return;

        // 核心断言点：VIP1能看见活动本身（和100016上VIP0整个活动查不到是两种不同场景）
        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-B05 VIP1账号能正常查到100017活动数据(targetDetail下限VIP1，活动本身可见)': (r) => r && r.success });
        if (!current.success) {
            logger.error(`[SW-B05] 预期VIP1应该能看见活动，但查询失败: msgCode=${current.msgCode}, msg=${current.msg || current.raw?.msg}——如果是7024(Event conditions are not met)说明账号VIP还没真正同步到1，不是100017配置问题`);
            return;
        }
        logger.info(`[SW-B05] todayIndex=${current.data.todayIndex}, days=${JSON.stringify(current.data.days)}`);

        const thresholdMap = getVipThresholdMapForTenant(TENANT_ID);
        const vipThresholdByDay = CFG.DAY_CONFIG || thresholdMap;
        logger.info(`[SW-B05] 100017每日VIP门槛配置: ${JSON.stringify(vipThresholdByDay)}`);

        // day3/day6/day7门槛是VIP2/VIP3/VIP3，账号只有VIP1——正常签到和补签都应该因VIP不够失败
        for (const dayIndex of [3, 6, 7]) {
            const dayInfo = (current.data.days || []).find((d) => d.dayIndex === dayIndex);
            if (!dayInfo) {
                logger.warn(`[SW-B05] day${dayIndex}在当前返回的days[]里找不到，跳过这一天`);
                continue;
            }
            if (dayIndex === current.data.todayIndex && dayInfo.status !== DAY_STATUS.SIGNED) {
                const signResult = weeklyCheckIn(token);
                check(signResult, { [`SW-B05 VIP1不满足day${dayIndex}门槛，今天签到应该失败`]: (r) => r.success === false });
                logger.info(`[SW-B05] day${dayIndex}(今天)签到: success=${signResult.success}, msg=${signResult.msg || signResult.raw?.msg}`);
            } else if (dayIndex < current.data.todayIndex) {
                // E23：VIP不足时试图用"补签"绕过门槛，预期一样被拒
                const resignResult = weeklyReSign(token, dayIndex);
                check(resignResult, { [`SW-B05/E23 VIP1不满足day${dayIndex}门槛，尝试补签绕过应该也失败`]: (r) => r.success === false });
                logger.info(`[SW-B05/E23] day${dayIndex}补签(VIP不足绕过尝试): success=${resignResult.success}, msg=${resignResult.msg || resignResult.raw?.msg}`);
            } else {
                logger.info(`[SW-B05] day${dayIndex}是未来日期(今天是day${current.data.todayIndex})，暂不测试，等后续天数`);
            }
        }

        verifyRecordTable(adminToken, account, 'SW-B05/E23');
    });

    logger.info('[Verify3006] ========== 3006商户(100017)缺口覆盖用例批执行完毕 ==========');
}
