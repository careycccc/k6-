/**
 * freeWeeklySuite —— 3004"新/老类型签到分配"验证 + D10(范围外会员领充值加赠)。
 *
 * 3004当前同时开着3个签到活动(2026-12-03 GetDailyCheckInList实查，不是猜的)：
 *   - 100016 新类型(免费+充值-按自然周)  targetDetail=VIP6-10
 *   - 100013 老类型(不连续签到)          targetDetail=VIP0，奖励只有3天(充100得10/充300得100/充1000得500)，配置cycleDays=7
 *   - 100012 老类型(vip每日签到常驻)     targetDetail=VIP1-5,11,12，cycleDays=15
 * 关键拐点：3004的VIP1门槛就是累计充值100(GetVipLevelConfig实查)——100013第1天要求"当日充值100"，
 * 签完、等系统处理后账号会自动变VIP1，按配置应归100012。VIP6只要累计充值10000，打码量门槛0。
 *
 * 用户要求(2026-12-03)：几个拐点用多个账号分别测，互不影响后续进度：
 *   A routeVip0Control      新注册VIP0对照：新类型查询/免费签到都应失败；不充值领老类型应失败；充100领100013第1天应成功
 *   B routeUpgradeResign    同A走完第1天→充到VIP6→当天请求新类型补签，应失败
 *   C routeUpgradeNoResign  同A走完第1天→充到VIP6→只读观察，不碰新类型写接口(留给第2天/下个周期)
 *   D premiumOutOfRange     D10：VIP6以下充300(新类型充值加赠最低档真实门槛)，领新类型充值加赠应失败
 *
 * 分阶段运行(账号state在 state/typeRouting_3004.ndjson，gitignore已排除state/)：
 *   STAGE=day1      今天(周四)：注册4个账号(打印##ACCT##行，需落盘到state文件)+第1天全部用例
 *   STAGE=day2      明天(周五)：B/C/A先请求新类型免费签到(应失败，老类型周期还没结束)，再观察老类型第2天
 *   STAGE=nextcycle 老类型周期结束后：C(VIP6+)是否按VIP被分配到新类型(新类型免费签到应成功)
 *   k6 run -e TENANT_ID=3004 -e STAGE=day1 typeRoutingVerify3004.js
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
    scenarios: { typeRouting: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '40m' } }
};

const TENANT_ID = '3004';
const STAGE = __ENV.STAGE || 'day1';
const OLD_VIP0_ACTIVITY_ID = 100013;
const OLD_VIP1_5_ACTIVITY_ID = 100012;
const NEW_TYPE_VIP_FLOOR = 6;
const LOWEST_PREMIUM_TIER = PREMIUM_TIERS[0]; // 100016真实最低档：充300得16(没有"充200得20"这档)

const ROLES = [
    { role: 'routeVip0Control', nameCn: '新老类型分配-VIP0对照账号' },
    { role: 'routeUpgradeResign', nameCn: '新老类型分配-第1天升VIP6后补签账号' },
    { role: 'routeUpgradeNoResign', nameCn: '新老类型分配-第1天升VIP6只读账号(留给第2天/下周期)' },
    { role: 'premiumOutOfRange', nameCn: 'D10-VIP6以下领新类型充值加赠账号' }
];

let accounts = [];
try {
    accounts = open('./state/typeRouting_3004.ndjson')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
} catch (error) {
    // day1阶段自己注册，没有state文件是正常的
}

function getAccount(role) {
    const found = accounts.find((a) => a.role === role);
    if (!found) logger.error(`[TypeRouting] state/typeRouting_3004.ndjson里没有角色${role}，先跑STAGE=day1并落盘`);
    return found;
}

function freshToken(account) {
    const token = loginByPasswordRetry(account.account, account.password);
    if (!token) logger.error(`[TypeRouting] ${account.role}(${account.account})重登失败`);
    return token;
}

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

/** 老类型签到：充值后数据不是瞬时同步，失败就隔10秒重试(最多6次)，只要有一次成功即返回 */
function receiveOldWithRetry(account, activityId, rewardType, label) {
    let last = null;
    for (let i = 1; i <= 6; i++) {
        last = receiveDailyCheckInReward(freshToken(account), activityId, rewardType);
        logger.info(`[${label}] 第${i}次领取老类型${activityId}(rewardType=${rewardType}): ${msgOf(last)}, data=${JSON.stringify(last?.data)}`);
        if (last.success) return last;
        if (i < 6) sleep(10);
    }
    return last;
}

function recharge(account, adminToken, amount, label) {
    const r = hybridRecharge({
        userToken: freshToken(account),
        adminToken,
        userId: account.userId,
        amount,
        frontendFirst: true,
        remark: `freeWeeklySuite-typeRouting-${label}`
    });
    logger.info(`[${label}] 充值${amount}: success=${r?.success}, amount=${r?.amount}`);
    return !!(r && r.success);
}

/** 每60秒查一次VIP(用户要求一分钟轮询，不硬等)，到target或超时返回最后读到的等级 */
function waitVipAtLeast(accountList, target, maxMin) {
    const reached = {};
    for (let i = 0; i <= maxMin; i++) {
        let allDone = true;
        for (const account of accountList) {
            if (reached[account.role] !== undefined && reached[account.role] >= target) continue;
            const info = getUserVipInfo(freshToken(account));
            reached[account.role] = info?.level ?? null;
            logger.info(`[VIP轮询] t=${i}min ${account.role} VIP=${info?.level} 累计充值=${info?.recharges}`);
            if (info?.level === null || info?.level === undefined || info.level < target) allDone = false;
        }
        if (allDone) return reached;
        if (i < maxMin) sleep(60);
    }
    return reached;
}

/** 记录表核对：列出今天命中的activityId，同一天命中多个活动类型=脏数据 */
function checkRecordTable(adminToken, account, label) {
    const result = getDailyCheckInUserList(adminToken, account.userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${account.userId} 共${list.length}条`);
    for (const r of list.slice(0, 10)) {
        logger.info(`[${label}]   activityId=${r.activityId} orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} checkInDate=${r.checkInDate}`);
    }
    const byDate = {};
    for (const r of list) (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    for (const [date, ids] of Object.entries(byDate)) {
        check(ids, { [`${label} ${date}这一天只应命中1个签到活动(实际${[...ids].join(',')})`]: (s) => s.size === 1 });
    }
    return list;
}

function stageDay1(adminToken) {
    const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP0_ACTIVITY_ID);
    const day1Cfg = (oldCfg?.rewardDetail || []).find((d) => d.dayIndex === 1);
    if (!day1Cfg) {
        logger.error(`[TypeRouting] 读不到老类型${OLD_VIP0_ACTIVITY_ID}的第1天配置，终止`);
        return;
    }
    logger.info(`[TypeRouting] 老类型${OLD_VIP0_ACTIVITY_ID}第1天配置: 当日充值${day1Cfg.rechargeAmount}得${day1Cfg.rewardAmount}, rewardType=${day1Cfg.rewardType}, targetDetail=${oldCfg.targetDetail}, cycleDays=${oldCfg.cycleCheckInDays}`);

    const created = {};
    for (const def of ROLES) {
        const reg = registerPhoneAccount(TENANT_ID);
        if (!reg || !reg.token) {
            logger.error(`[TypeRouting] ${def.role}注册失败`);
            continue;
        }
        const info = getFrontUserInfo(reg.token);
        const record = { ...def, tenantId: TENANT_ID, account: reg.username, password: reg.password, userId: info?.userId, createdAt: new Date().toISOString() };
        console.log(`##ACCT##${JSON.stringify(record)}`);
        created[def.role] = record;
        sleep(3);
    }
    const A = created.routeVip0Control;
    const B = created.routeUpgradeResign;
    const C = created.routeUpgradeNoResign;
    const D = created.premiumOutOfRange;

    group('T-ROUTE-01/02: VIP0新注册应走老类型100013，新类型不应命中', () => {
        if (!A) return;
        const tA = freshToken(A);
        const data = getWeeklyCheckInData(tA);
        check(data, { 'T-ROUTE-01 VIP0新号查新类型GetWeeklyCheckInData应失败(不在VIP6-10)': (r) => r.success === false });
        const sign = weeklyCheckIn(tA);
        check(sign, { 'T-ROUTE-01 VIP0新号请求新类型免费签到WeeklyCheckIn应失败(成功=分配有问题)': (r) => r.success === false });
        logger.info(`[T-ROUTE-01] GetData: ${msgOf(data)} | WeeklyCheckIn: ${msgOf(sign)}`);

        const noDeposit = receiveDailyCheckInReward(freshToken(A), OLD_VIP0_ACTIVITY_ID, day1Cfg.rewardType);
        check(noDeposit, { [`T-ROUTE-02 未充值直接领老类型第1天应失败(要求当日充值${day1Cfg.rechargeAmount})`]: (r) => r.success === false });
        logger.info(`[T-ROUTE-02] 未充值领取: ${msgOf(noDeposit)}`);
    });

    for (const acct of [A, B, C]) {
        if (!acct) continue;
        group(`T-ROUTE-02b: ${acct.role} 充${day1Cfg.rechargeAmount}后领老类型100013第1天应成功`, () => {
            if (acct !== A) {
                const data = getWeeklyCheckInData(freshToken(acct));
                check(data, { [`T-ROUTE-01 ${acct.role}(VIP0)查新类型应失败`]: (r) => r.success === false });
            }
            if (!recharge(acct, adminToken, day1Cfg.rechargeAmount, `${acct.role}-day1`)) return;
            const res = receiveOldWithRetry(acct, OLD_VIP0_ACTIVITY_ID, day1Cfg.rewardType, `T-ROUTE-02b-${acct.role}`);
            check(res, {
                [`T-ROUTE-02b ${acct.role} 充值后领老类型100013第1天应成功`]: (r) => r.success === true,
                [`T-ROUTE-02b ${acct.role} 第1天奖励应为${day1Cfg.rewardAmount}`]: (r) => Number(r.data?.rewardAmount) === Number(day1Cfg.rewardAmount)
            });
        });
    }

    group(`T-D10: VIP6以下会员充${LOWEST_PREMIUM_TIER.minRecharge}后领新类型充值加赠应失败`, () => {
        if (!D) return;
        if (!recharge(D, adminToken, LOWEST_PREMIUM_TIER.minRecharge, 'D10')) return;
        const data = getWeeklyCheckInData(freshToken(D));
        logger.info(`[T-D10] 新类型GetData(预期看不到): ${msgOf(data)}`);
        check(data, { 'T-D10 VIP6以下查新类型应失败(不在展示目标VIP6-10)': (r) => r.success === false });
        const claim1 = claimWeeklyReward(freshToken(D), REWARD_SOURCE.PREMIUM, LOWEST_PREMIUM_TIER.minRecharge);
        logger.info(`[T-D10] 充值后立即领加赠${LOWEST_PREMIUM_TIER.minRecharge}: ${msgOf(claim1)}`);
        check(claim1, { [`T-D10 VIP6以下领新类型充值加赠(${LOWEST_PREMIUM_TIER.minRecharge}档)应失败(成功=有问题)`]: (r) => r.success === false });
        // 排除"充值还没同步所以失败"：等60秒充值确定同步后再领一次，仍应失败
        sleep(60);
        const claim2 = claimWeeklyReward(freshToken(D), REWARD_SOURCE.PREMIUM, LOWEST_PREMIUM_TIER.minRecharge);
        logger.info(`[T-D10] 60秒后再领一次: ${msgOf(claim2)}`);
        check(claim2, { [`T-D10 充值同步后再领新类型充值加赠仍应失败`]: (r) => r.success === false });
    });

    const upgraded = [B, C].filter(Boolean);
    for (const acct of upgraded) {
        ensureVipLevel({ userToken: freshToken(acct), adminToken, userId: acct.userId, tenantId: TENANT_ID, targetVipLevel: NEW_TYPE_VIP_FLOOR, vipThresholdMap: {} });
    }
    const vipNow = waitVipAtLeast(upgraded, NEW_TYPE_VIP_FLOOR, 12);
    logger.info(`[TypeRouting] B/C升级后VIP: ${JSON.stringify(vipNow)}`);

    group('T-ROUTE-03: 第1天已签老类型，当天升到VIP6后请求新类型补签应失败', () => {
        if (!B) return;
        if (!(vipNow.routeUpgradeResign >= NEW_TYPE_VIP_FLOOR)) {
            logger.warn('[T-ROUTE-03] B还没升到VIP6，补签失败不能说明问题，本用例今天不下结论');
            return;
        }
        const tB = freshToken(B);
        const data = getWeeklyCheckInData(tB);
        logger.info(`[T-ROUTE-03] 升VIP6后新类型GetData(观察): ${msgOf(data)}, todayIndex=${data.data?.todayIndex}, remainTimes=${data.data?.resign?.remainTimes}, todayRecharge=${data.data?.todayRecharge}`);
        const resign = weeklyReSign(tB, 1);
        logger.info(`[T-ROUTE-03] 新类型补签day1: ${msgOf(resign)}`);
        check(resign, { 'T-ROUTE-03 当天已走老类型、升VIP6后新类型补签应失败(成功=同一天命中两个类型)': (r) => r.success === false });
    });

    group('T-ROUTE-04: 第1天升到VIP6后新类型是否可见(只读观察，C不做任何新类型写操作)', () => {
        if (!C) return;
        const data = getWeeklyCheckInData(freshToken(C));
        logger.info(`[T-ROUTE-04] C VIP=${vipNow.routeUpgradeNoResign} 新类型GetData(观察，不断言): ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
    });

    for (const acct of [A, B, C, D]) {
        if (acct) checkRecordTable(adminToken, acct, `记录表-${acct.role}`);
    }
}

function stageDay2(adminToken) {
    const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP0_ACTIVITY_ID);
    const day2Cfg = (oldCfg?.rewardDetail || []).find((d) => d.dayIndex === 2);
    for (const role of ['routeUpgradeNoResign', 'routeUpgradeResign', 'routeVip0Control']) {
        const acct = getAccount(role);
        if (!acct) continue;
        group(`T-ROUTE-05: ${role} 第2天VIP达标后请求新类型免费签到应成功(用户2026-12-04确认：VIP达标后下一次签到自动切新类型，设计如此非bug)`, () => {
            const vip = getUserVipInfo(freshToken(acct));
            const data = getWeeklyCheckInData(freshToken(acct));
            logger.info(`[T-ROUTE-05] ${role} VIP=${vip?.level} 新类型GetData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
            const sign = weeklyCheckIn(freshToken(acct));
            logger.info(`[T-ROUTE-05] ${role} 新类型WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`T-ROUTE-05 ${role} VIP达标后第2天新类型免费签到应成功(设计如此)`]: (r) => r.success === true });

            // 观察老类型第2天还能不能继续(账号VIP已变，周期是否锁定在100013)，只记录不断言
            if (day2Cfg && recharge(acct, adminToken, day2Cfg.rechargeAmount, `${role}-day2`)) {
                const old13 = receiveOldWithRetry(acct, OLD_VIP0_ACTIVITY_ID, day2Cfg.rewardType, `T-ROUTE-05-old-${role}`);
                logger.info(`[T-ROUTE-05] ${role} 老类型100013第2天(观察): ${msgOf(old13)}`);
                if (!old13.success) {
                    // 100013领不了时，看是不是已经按新VIP(1-5)被改分到100012
                    const old12 = receiveDailyCheckInReward(freshToken(acct), OLD_VIP1_5_ACTIVITY_ID, 0);
                    logger.info(`[T-ROUTE-05] ${role} 老类型100012(观察是否被改分配): ${msgOf(old12)}`);
                }
            }
        });
        checkRecordTable(adminToken, acct, `记录表-${role}`);
    }
}

function stageNextCycle(adminToken) {
    const acct = getAccount('routeUpgradeNoResign');
    if (!acct) return;
    group('T-ROUTE-06: 老类型周期结束后，VIP6+账号应按VIP被分配到新类型', () => {
        const vip = getUserVipInfo(freshToken(acct));
        const data = getWeeklyCheckInData(freshToken(acct));
        logger.info(`[T-ROUTE-06] VIP=${vip?.level} 新类型GetData: ${msgOf(data)}`);
        check(data, { 'T-ROUTE-06 新周期VIP6+查新类型应可见': (r) => r.success === true });
        const sign = weeklyCheckIn(freshToken(acct));
        logger.info(`[T-ROUTE-06] 新类型WeeklyCheckIn: ${msgOf(sign)}`);
        check(sign, { 'T-ROUTE-06 新周期VIP6+新类型免费签到应成功': (r) => r.success === true });
        const old13 = receiveDailyCheckInReward(freshToken(acct), OLD_VIP0_ACTIVITY_ID, 0);
        logger.info(`[T-ROUTE-06] 老类型100013(观察): ${msgOf(old13)}`);
    });
    checkRecordTable(adminToken, acct, '记录表-routeUpgradeNoResign');
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[TypeRouting] 必须 -e TENANT_ID=3004 运行(否则请求会路由到别的商户)');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    logger.info(`[TypeRouting] STAGE=${STAGE}`);
    if (STAGE === 'day1') stageDay1(adminToken);
    else if (STAGE === 'day2') stageDay2(adminToken);
    else if (STAGE === 'nextcycle') stageNextCycle(adminToken);
    else logger.error(`[TypeRouting] 未知STAGE=${STAGE}`);
}
