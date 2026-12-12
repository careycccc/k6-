/**
 * freeWeeklySuite —— "同类型跨VIP段活动进度继承"当天即时验证版(不需要跨天/等次日生效)。
 *
 * **背景**：2026-12-10设计的3天压缩版(day1→dayFast2→dayFast3)之所以要分3天，是因为
 * 脚本当时假设"VIP锁定次日才真正生效"（代码注释原话"今天锁，预期明天才真正生效"）。
 * 但2026-12-10晚~12-11的实测**已经推翻了这个假设**：`lockVipLevel`+`unlockVipLevel`后，
 * VIP数值几分钟内（甚至更快）就会生效并稳定保持，不会在解锁后自动回弹。
 * 这意味着"同类型VIP段切换继承"这条规则，根本不需要等任何自然日边界——当天内"锁VIP→
 * 产生一条真实记录(签到/充值/漏签)→立即切VIP→立即查询"，继承该不该生效当场就能看到。
 *
 * **机制澄清(2026-12-11用户后台截图纠正)**：`activityType`相同=同一个签到"类型"，
 * `targetDetail`决定当天VIP落在哪个范围就匹配哪张活动卡片，`GetWeeklyCheckInData`
 * 返回的`activityId`字段其实是"今天匹配到的卡片"，不是"记录归属的活动实体"——底层
 * `days[]`数据本来就是整个activityType连续记录的一份，不是"从活动A迁移到活动B"。
 * 这次验证的真正目标：origin VIP下产生的一条真实记录，切到target VIP后，查询target
 * 活动能不能看到这条记录(或者补签/领取能不能跨VIP段继续生效)。
 *
 * **5个场景(-e SCENARIO=)**：
 *   upgrade    VIP5→VIP10，今天先签到(origin)，切VIP后查today的签到状态是否仍为已签
 *   downgrade  VIP10→VIP5，反向对称验证
 *   premium    VIP5→VIP10，今天先充值到premium门槛但不领，切VIP后能否成功领取
 *   resign     VIP5→VIP10，今天故意不签到(留漏签)，切VIP后立即补签"今天"(不是昨天，
 *              同一天场景下故意漏签的那天就是today本身，不需要推算-1)
 *   existing   100023(VIP0段)→100024(VIP6-7段)，用真实存在的正式活动补充验证；
 *              2026-12-11已查明今天(周五,dayIndex=5)100023门槛数组[1,1,2,1,2,3,3]
 *              第5项=vipLevel 2，纯VIP0签不了，origin VIP要做到2才能先产生真实记录
 *
 * 运行：k6 run -e TENANT_ID=3006 -e SCENARIO=upgrade vipSegmentInheritanceSameDayVerify3006.js
 */

import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getDailyCheckInUserList } from '../signinApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, weeklyReSign, claimWeeklyReward, REWARD_SOURCE } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel, satisfyResignCondition } from './vipProgressHelper.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '15m' } } };

const TENANT_ID = '3006';
const SCENARIO = __ENV.SCENARIO || 'upgrade';
const PASSWORD = 'qwer1234';

const ACTIVITY_VIP5 = 100029;
const ACTIVITY_VIP10 = 100030;
const EXISTING_ORIGIN_ACTIVITY_ID = 100023;
const EXISTING_TARGET_ACTIVITY_ID = 100024;

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function dumpWeekly(token, label) {
    const data = getWeeklyCheckInData(token);
    logger.info(`[${label}] GetWeeklyCheckInData: ${msgOf(data)}`);
    if (data?.success) {
        logger.info(`[${label}] activityId=${data.data?.activityId}, todayIndex=${data.data?.todayIndex}, signedDays=${data.data?.signedDays}`);
        logger.info(`[${label}] days=${JSON.stringify(data.data?.days)}`);
        logger.info(`[${label}] premiumTiers=${JSON.stringify(data.data?.premiumTiers)}`);
        logger.info(`[${label}] resign=${JSON.stringify(data.data?.resign)}`);
    }
    return data;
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

function checkNoDuplicateAcrossActivities(list, originActivityId, targetActivityId, label) {
    const originKeys = new Set(
        list.filter((r) => r.activityId === originActivityId).map((r) => `${r.dayIndex}-${r.rewardSource}-${r.tierValue}`)
    );
    const targetKeys = list.filter((r) => r.activityId === targetActivityId).map((r) => `${r.dayIndex}-${r.rewardSource}-${r.tierValue}`);
    const duplicated = targetKeys.filter((k) => originKeys.has(k));
    logger.info(`[${label}] 重复计数核查: origin活动${originActivityId}记录${originKeys.size}条, target活动${targetActivityId}记录${targetKeys.length}条, 重复key=${JSON.stringify(duplicated)}`);
    check(duplicated, { [`${label} 不应该在origin和target活动下对同一天/同一奖励各记一条`]: (d) => d.length === 0 });
}

/** 锁定前先尝试解锁一次兜底(已处于锁定状态时直接再锁会报错) */
function lockVipSafely(adminToken, userId, targetVip) {
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    sleep(1);
    const ok = lockVipLevel(adminToken, userId, targetVip, TENANT_ID, false);
    sleep(1);
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    return ok;
}

function registerAndLock(adminToken, originVip, label) {
    const account = registerPhoneAccount(TENANT_ID, PASSWORD);
    if (!account) { logger.error(`[${label}] 注册失败`); return null; }
    const token = account.token;
    const userInfo = getFrontUserInfo(token);
    const userId = userInfo?.userId;
    logger.info(`[${label}] 注册成功 account=${account.username}, userId=${userId}`);

    const vip = getUserVipInfo(token);
    check(vip, { [`${label} 新注册账号应天然是VIP0`]: (v) => v?.level === 0 });

    const ok = lockVipSafely(adminToken, userId, originVip);
    check(ok, { [`${label} 锁定VIP=${originVip}操作应成功发起`]: (v) => v === true });
    sleep(5);
    const after = getUserVipInfo(token);
    logger.info(`[${label}] 锁定后VIP=${after?.level}(预期${originVip})`);
    check(after, { [`${label} 锁定后VIP应立即变为${originVip}(验证"几乎立即生效")`]: (v) => v?.level === originVip });

    return { token, userId, account: account.username };
}

function switchVipAndVerify(adminToken, token, userId, targetVip, label) {
    logger.info(`[${label}] 开始把VIP切换到${targetVip}`);
    const ok = lockVipSafely(adminToken, userId, targetVip);
    check(ok, { [`${label} 切换VIP=${targetVip}操作应成功发起`]: (v) => v === true });
    sleep(5);
    const after = getUserVipInfo(token);
    logger.info(`[${label}] 切换后VIP=${after?.level}(预期${targetVip})`);
    check(after, { [`${label} 切换后VIP应立即变为${targetVip}`]: (v) => v?.level === targetVip });
    return after?.level === targetVip;
}

function runUpgradeOrDowngrade(adminToken, originVip, targetVip, label) {
    const reg = registerAndLock(adminToken, originVip, label);
    if (!reg) return;
    const { token, userId } = reg;

    group(`${label}: origin(VIP${originVip})下今日签到`, () => {
        const before = dumpWeekly(token, `${label}-origin签到前`);
        check(before, { [`${label} origin活动GetData应成功`]: (d) => d.success === true });

        const sign = weeklyCheckIn(token);
        logger.info(`[${label}] WeeklyCheckIn: ${msgOf(sign)}`);
        check(sign, { [`${label} origin今日签到应成功`]: (r) => r.success === true });

        const after = dumpWeekly(token, `${label}-origin签到后`);
        const todayIndex = after?.data?.todayIndex;
        const todayStatus = after?.data?.days?.find((d) => d.dayIndex === todayIndex)?.status;
        logger.info(`[${label}] origin活动${after?.data?.activityId}, todayIndex=${todayIndex}, today状态=${todayStatus}(预期3=已签)`);
        check(todayStatus, { [`${label} origin签到后today应为已签(status=3)`]: (s) => s === 3 });

        dumpRecordTable(adminToken, userId, `${label}-origin签到后`);
    });

    group(`${label}: 切换VIP${originVip}→${targetVip}，核心验证continuance`, () => {
        const switched = switchVipAndVerify(adminToken, token, userId, targetVip, label);
        if (!switched) {
            logger.error(`${label} VIP切换未生效，后续核心断言跳过`);
            return;
        }

        const data = dumpWeekly(token, `${label}-切换后`);
        check(data, { [`${label} 切换后GetData应成功`]: (d) => d.success === true });

        const expectedTargetActivityId = targetVip === 10 ? ACTIVITY_VIP10 : ACTIVITY_VIP5;
        logger.info(`[${label}] ⭐核心观察⭐ 切换后activityId=${data?.data?.activityId}(预期${expectedTargetActivityId})`);
        check(data, { [`${label} 切换后应路由到target活动${expectedTargetActivityId}`]: (d) => d.data?.activityId === expectedTargetActivityId });

        const todayIndex = data?.data?.todayIndex;
        const todayStatus = data?.data?.days?.find((d) => d.dayIndex === todayIndex)?.status;
        logger.info(`[${label}] ⭐核心断言⭐ target活动里today(dayIndex=${todayIndex})状态=${todayStatus}(继承预期仍是3=已签；不继承则会变回1=可签或其它)`);
        check(todayStatus, {
            [`${label} 核心断言-切VIP后target活动里today应仍显示已签(继承生效)`]: (s) => s === 3
        });

        const records = dumpRecordTable(adminToken, userId, `${label}-切换后`);
        const originActivityId = originVip === 10 ? ACTIVITY_VIP10 : ACTIVITY_VIP5;
        checkNoDuplicateAcrossActivities(records, originActivityId, expectedTargetActivityId, label);
    });
}

function runPremium(adminToken) {
    const label = '[Premium]';
    const originVip = 5, targetVip = 10;
    const reg = registerAndLock(adminToken, originVip, label);
    if (!reg) return;
    const { token, userId } = reg;

    group(`${label}: origin(VIP${originVip})下充值到premium门槛但不领`, () => {
        const before = dumpWeekly(token, `${label}-充值前`);
        const tiers = before?.data?.premiumTiers || [];
        const firstTier = tiers[0];
        logger.info(`[${label}] premiumTiers配置=${JSON.stringify(tiers)}`);
        if (!firstTier) {
            logger.error(`${label} 没有查到premiumTiers配置，无法继续`);
            return;
        }

        // 2026-12-11教训：前台300这种小额充值常常没有对应商品面额导致前台通道全部失败，
        // 会退到后台人工充值(manualRecharge.js已知假成功bug：返回success但不落库)。
        // 用Math.max确保实际充值金额走前台真实成功路径，仍然能满足minRecharge门槛。
        const rechargeAmount = Math.max(firstTier.minRecharge, 1500);
        const rechargeResult = hybridRecharge({
            userToken: token, adminToken, userId, amount: rechargeAmount,
            frontendFirst: true, remark: 'freeWeeklySuite-sameDayPremium', forceTenant: false
        });
        check(rechargeResult, { [`${label} 充值${rechargeAmount}应成功`]: (r) => r?.success === true });
        sleep(10);

        const after = dumpWeekly(token, `${label}-充值后(故意不领)`);
        // 实际充值金额被放大到1500，premiumClaimRule=1(只能领最高档)下可能直接命中最高档
        // (1200)而不是firstTier(300)——不死板按firstTier找，改为找"当前status=1"的那档
        const tierAfter = after?.data?.premiumTiers?.find((t) => t.status === 1);
        logger.info(`[${label}] 充值后待领取档位=${JSON.stringify(tierAfter)}(预期能找到某个status=1的档位)`);
        check(tierAfter, { [`${label} 充值达标后应有某个premium档位变为待领取(status=1)`]: (t) => t !== undefined });

        dumpRecordTable(adminToken, userId, `${label}-充值后`);
    });

    group(`${label}: 切换VIP${originVip}→${targetVip}，核心验证premium待领取是否继承`, () => {
        const switched = switchVipAndVerify(adminToken, token, userId, targetVip, label);
        if (!switched) {
            logger.error(`${label} VIP切换未生效，后续核心断言跳过`);
            return;
        }

        const data = dumpWeekly(token, `${label}-切换后`);
        check(data, { [`${label} 切换后GetData应成功`]: (d) => d.success === true });
        logger.info(`[${label}] ⭐核心观察⭐ 切换后activityId=${data?.data?.activityId}(预期${ACTIVITY_VIP10})`);
        check(data, { [`${label} 切换后应路由到target活动${ACTIVITY_VIP10}`]: (d) => d.data?.activityId === ACTIVITY_VIP10 });

        const tiers = data?.data?.premiumTiers || [];
        logger.info(`[${label}] target活动premiumTiers=${JSON.stringify(tiers)}`);
        const matchTier = tiers.find((t) => t.status === 1);
        logger.info(`[${label}] ⭐核心断言⭐ target活动里是否仍有待领取档位: ${JSON.stringify(matchTier)}(继承预期应能找到;不继承则全部变回4或消失)`);
        check(matchTier, { [`${label} 核心断言-切VIP后target活动premium待领取应仍存在(继承生效)`]: (t) => t !== undefined });

        if (matchTier) {
            const claim = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, matchTier.minRecharge);
            logger.info(`[${label}] 尝试领取: ${msgOf(claim)}`);
            check(claim, { [`${label} 核心断言-切VIP后应能成功领取origin产生的premium待领取(跨VIP段继承)`]: (r) => r.success === true });
        }

        const records = dumpRecordTable(adminToken, userId, `${label}-切换后`);
        checkNoDuplicateAcrossActivities(records, ACTIVITY_VIP5, ACTIVITY_VIP10, label);
    });
}

function runResign(adminToken) {
    const label = '[Resign]';
    const originVip = 5, targetVip = 10;
    const reg = registerAndLock(adminToken, originVip, label);
    if (!reg) return;
    const { token, userId } = reg;

    group(`${label}: origin(VIP${originVip})下故意不签到(留今天漏签)`, () => {
        const data = dumpWeekly(token, `${label}-只查不签`);
        check(data, { [`${label} origin活动GetData应成功(本阶段故意不调WeeklyCheckIn)`]: (d) => d.success === true });
        logger.warn(`[${label}] 故意不签到——今天(dayIndex=${data?.data?.todayIndex})会变成漏签记录`);
    });

    group(`${label}: 切换VIP${originVip}→${targetVip}，核心验证能否补签"今天"`, () => {
        const switched = switchVipAndVerify(adminToken, token, userId, targetVip, label);
        if (!switched) {
            logger.error(`${label} VIP切换未生效，后续核心断言跳过`);
            return;
        }

        const data = dumpWeekly(token, `${label}-切换后`);
        check(data, { [`${label} 切换后GetData应成功`]: (d) => d.success === true });
        logger.info(`[${label}] ⭐核心观察⭐ 切换后activityId=${data?.data?.activityId}(预期${ACTIVITY_VIP10})`);
        check(data, { [`${label} 切换后应路由到target活动${ACTIVITY_VIP10}`]: (d) => d.data?.activityId === ACTIVITY_VIP10 });

        // 同一天场景：故意漏签的那天就是todayIndex本身，不需要像跨天压缩版那样推算-1
        const todayIndex = data?.data?.todayIndex;
        const todayDay = data?.data?.days?.find((d) => d.dayIndex === todayIndex);
        logger.info(`[${label}] ⭐核心观察⭐ target活动里today(dayIndex=${todayIndex})状态=${JSON.stringify(todayDay)}(预期status=1可补签)`);
        check(todayDay, { [`${label} target活动里today应是可补签状态(status=1)`]: (d) => d?.status === 1 });

        // 2026-12-11教训：充值300可能撞上manualRecharge.js假成功bug(前台通道都失败退到
        // 后台"返回data"兜底判成功但不落库)，放大金额确保走前台真实成功路径
        const condMet = satisfyResignCondition(token, adminToken, userId, 1500, 500);
        check(condMet, { [`${label} 补签条件(充值300+有效投注500)应满足`]: (c) => c.success === true });

        const resign = weeklyReSign(token, todayIndex);
        logger.info(`[${label}] 尝试补签today(dayIndex=${todayIndex}): ${msgOf(resign)}`);
        check(resign, {
            [`${label} 核心断言-origin漏签的今天，切VIP后应能在target活动成功补签(继承生效)`]: (r) => r.success === true
        });

        const records = dumpRecordTable(adminToken, userId, `${label}-切换后`);
        checkNoDuplicateAcrossActivities(records, ACTIVITY_VIP5, ACTIVITY_VIP10, label);
    });
}

function runExisting(adminToken) {
    const label = '[Existing]';
    const targetVip = 6;
    // 2026-12-11重大发现(对照实验VIP0/1/2实测confirm)：targetDetail="0"是精确匹配，只有
    // VIP恰好=0才能命中100023；VIP1/2查GetWeeklyCheckInData直接7024(Event conditions are
    // not met，这个VIP段已被路由到100025老类型活动，走的是另一套接口)。
    // 100023本身存在结构性配置缺陷：targetDetail="0"精确匹配VIP0，但其7天签到门槛数组
    // [1,1,2,1,2,3,3]没有一天是vipLevel=0——VIP0用户在任何一天都无法完成"今日签到"这个
    // 专属于自己的活动的每日任务。existing场景因此不能像upgrade/downgrade那样用"今日签到"
    // 验证继承(VIP0必然签到失败，非bug，是活动本身配置缺陷)，改用不受每日vipLevel门槛
    // 限制的"充值加赠premium"维度验证(premium只检查targetDetail是否命中，不检查当天
    // rewardDetail[].vipLevel)。
    const originVip = 0;

    const account = registerPhoneAccount(TENANT_ID, PASSWORD);
    if (!account) { logger.error(`${label} 注册失败`); return; }
    const token = account.token;
    const userInfo = getFrontUserInfo(token);
    const userId = userInfo?.userId;
    logger.info(`[${label}] 注册成功 account=${account.username}, userId=${userId}`);

    group(`${label}: VIP0下验证100023配置缺陷(今日签到必然失败)，并用premium维度产生真实记录`, () => {
        const vip = getUserVipInfo(token);
        logger.info(`[${label}] 新注册账号VIP=${vip?.level}(预期天然0)`);
        check(vip, { [`${label} 新注册账号应天然是VIP0`]: (v) => v?.level === 0 });

        const before = dumpWeekly(token, `${label}-充值前`);
        check(before, { [`${label} origin活动GetData应成功(命中100023)`]: (d) => d.success === true && d.data?.activityId === EXISTING_ORIGIN_ACTIVITY_ID });

        // ⭐配置缺陷复现⭐：VIP0今日签到100023必然失败(msgCode=7122)，不是bug，是已知
        // 结构性配置缺陷(targetDetail=0精确匹配但门槛数组没有一天是vipLevel0)，只记录
        // 观察日志，不作为失败断言计入核心继承结论
        const sign = weeklyCheckIn(token);
        logger.warn(`[${label}] ⚠️配置缺陷复现(非本次回归bug,已知问题)⚠️ VIP0今日签到100023: ${msgOf(sign)}(预期必然失败msgCode=7122，因为今天门槛要求vipLevel>=2)`);

        const tiers = before?.data?.premiumTiers || [];
        const firstTier = tiers[0];
        if (!firstTier) { logger.error(`${label} 没有premiumTiers配置，无法继续验证`); return; }

        const rechargeAmount = Math.max(firstTier.minRecharge, 1500);
        const rechargeResult = hybridRecharge({
            userToken: token, adminToken, userId, amount: rechargeAmount,
            frontendFirst: true, remark: 'freeWeeklySuite-existingPremium', forceTenant: false
        });
        check(rechargeResult, { [`${label} 充值${rechargeAmount}应成功`]: (r) => r?.success === true });
        sleep(10);

        const afterRecharge = dumpWeekly(token, `${label}-充值后(故意不领)`);
        const tierAfter = afterRecharge?.data?.premiumTiers?.find((t) => t.status === 1);
        logger.info(`[${label}] 充值后待领取档位=${JSON.stringify(tierAfter)}`);
        check(tierAfter, { [`${label} origin(100023)充值达标后应有premium档位待领取(status=1)`]: (t) => t !== undefined });

        dumpRecordTable(adminToken, userId, `${label}-充值后`);
    });

    group(`${label}: 切换VIP${originVip}→${targetVip}，核心验证100023→100024继承`, () => {
        const ok = lockVipSafely(adminToken, userId, targetVip);
        check(ok, { [`${label} 切换VIP=${targetVip}应成功发起`]: (v) => v === true });
        sleep(5);
        const vip = getUserVipInfo(token);
        logger.info(`[${label}] 切换后VIP=${vip?.level}(预期${targetVip})`);
        check(vip, { [`${label} 切换后VIP应为${targetVip}`]: (v) => v?.level === targetVip });
        if (vip?.level !== targetVip) {
            logger.error(`${label} VIP切换未生效，后续核心断言跳过`);
            return;
        }

        const data = dumpWeekly(token, `${label}-切换后`);
        check(data, { [`${label} 切换后GetData应成功`]: (d) => d.success === true });
        logger.info(`[${label}] ⭐核心观察⭐ 切换后activityId=${data?.data?.activityId}(预期${EXISTING_TARGET_ACTIVITY_ID})`);
        check(data, { [`${label} 切换后应路由到target活动${EXISTING_TARGET_ACTIVITY_ID}`]: (d) => d.data?.activityId === EXISTING_TARGET_ACTIVITY_ID });

        const tiers = data?.data?.premiumTiers || [];
        const matchTier = tiers.find((t) => t.status === 1);
        logger.info(`[${label}] ⭐核心断言⭐ target活动(100024)里是否仍有premium待领取: ${JSON.stringify(matchTier)}(继承预期应能找到)`);
        check(matchTier, { [`${label} 核心断言-切VIP后target活动(100023→100024)premium待领取应仍存在(继承生效)`]: (t) => t !== undefined });

        if (matchTier) {
            const claim = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, matchTier.minRecharge);
            logger.info(`[${label}] 尝试领取: ${msgOf(claim)}`);
            check(claim, { [`${label} 核心断言-切VIP后应能成功领取origin(100023)产生的premium待领取(跨活动继承)`]: (r) => r.success === true });
        }

        const records = dumpRecordTable(adminToken, userId, `${label}-切换后`);
        checkNoDuplicateAcrossActivities(records, EXISTING_ORIGIN_ACTIVITY_ID, EXISTING_TARGET_ACTIVITY_ID, label);
    });
}

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);

    if (SCENARIO === 'upgrade') {
        runUpgradeOrDowngrade(adminToken, 5, 10, '[Upgrade-SameDay]');
    } else if (SCENARIO === 'downgrade') {
        runUpgradeOrDowngrade(adminToken, 10, 5, '[Downgrade-SameDay]');
    } else if (SCENARIO === 'premium') {
        runPremium(adminToken);
    } else if (SCENARIO === 'resign') {
        runResign(adminToken);
    } else if (SCENARIO === 'existing') {
        runExisting(adminToken);
    } else {
        logger.error(`未知SCENARIO=${SCENARIO}`);
    }
}
