/**
 * freeWeeklySuite —— 用VIP锁定/解锁接口模拟"VIP降级"跨天场景探测。
 *
 * 背景(2026-12-04，用户确认的真实业务规则)：
 *   - `/api/Users/LockVipLevel`锁定某会员VIP后，**VIP等级数值立即变化**(马上能查到新等级)。
 *   - 但"今天应该参与哪个每日签到活动"这个归属判定**要等到第二天**才会按新VIP重新计算——
 *     今天即使VIP已经降了，今天应该还能继续参与之前已经归属的活动(开发原话)。
 *   - `/api/Users/UnLockVipLevel`解锁只是解除"锁定状态"，**不会撤销已经发生的这次降级**。
 *     锁定后必须立即解锁，否则账号VIP会永久锁死，之后不管充值/投注多少都不会再变化。
 *   - 3004同时有3个按VIP段互斥的每日签到活动：100016(新类型,VIP6-10)/100013(VIP0)/
 *     100012(vip每日签到常驻,VIP1-5/11-12)——一个会员只有一个VIP等级，一天只能参与一个。
 *
 * 场景：账号今天VIP6已签新类型100016 -> 锁VIP5 -> 立即解锁(不解锁会永久锁死) -> 验证：
 *   - 账号A：今天锁定+解锁后，立即再查/再签新类型，预期"今天仍能参与"(归属今天不变，
 *     哪怕VIP数值已经降到5)。
 *   - 账号B：今天锁定+解锁后保持干净，留到明天(STAGE=tomorrow)查，预期归属切回老活动
 *     100012(VIP1-5段)，新类型100016不再可见。
 *
 * **STAGE=today用新注册账号跑过一次已证明不可行**：新账号注册瞬间就被系统锁定归属VIP0
 * 的100013(待领取)，当天不管怎么充值升VIP都没法真正签到成功新类型100016(报7024，不是
 * bug，是归属按天锁定这个机制的正常体现)——`getDailyCheckInUserList`还查不到"待领取"
 * 状态的记录，容易误判成"记录表是空的"。**改用`STAGE=existing`**：直接复用
 * `typeRouting_3004.ndjson`里171750(routeUpgradeResign)/171751(routeUpgradeNoResign)
 * 这两个老账号——day1(12-03)已升VIP6，day2(12-04,今天)已经真实签到成功新类型100016，
 * 是干净的"今天已签新类型100016"账号，直接在它们身上锁VIP5。
 *
 * 用法：
 *   existing(推荐): k6 run -e TENANT_ID=3004 -e STAGE=existing vipDowngradeCrossDayProbe.js
 *   明天验证171751: k6 run -e TENANT_ID=3004 -e STAGE=tomorrow vipDowngradeCrossDayProbe.js
 *   (171751的信息需要从existing跑完的##ACCT##日志行手动落盘到
 *    state/vipDowngradeCrossDayProbe.ndjson，供tomorrow阶段读取——项目既有惯例，
 *    脚本本身不会自动写文件)
 *   STAGE=today(新注册账号，已验证此路不通，保留代码仅供参考，不建议再用)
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
import { getWeeklyCheckInData, weeklyCheckIn, getDailyCheckInUserList } from './freeWeeklySigninApi.js';
import { ensureVipLevel, getUserVipInfo, lockVipLevel, unlockVipLevel } from './vipProgressHelper.js';

export const options = {
    scenarios: { probe: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '25m' } }
};

const TENANT_ID = '3004';
const STAGE = __ENV.STAGE || 'today';
const NEW_TYPE_VIP_FLOOR = 6;
const DOWNGRADE_TO_VIP = 5;
const OLD_VIP1_5_ACTIVITY_ID = 100012; // vip每日签到(常驻)_1793359157294, VIP1-5/11-12

// k6限制：open()只能在init阶段(模块顶层)调用，不能放进stage函数体内部，必须在这里一次性读好
let typeRoutingAccounts = [];
try {
    typeRoutingAccounts = open('./state/typeRouting_3004.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
} catch (error) {
    // STAGE=today/existing之外的情况下文件可能不存在，正常
}
let crossDayAccounts = [];
try {
    crossDayAccounts = open('./state/vipDowngradeCrossDayProbe.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
} catch (error) {
    // STAGE=tomorrow之前文件可能还不存在，正常
}

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function recharge(token, adminToken, userId, amount, label) {
    const r = hybridRecharge({ userToken: token, adminToken, userId, amount, frontendFirst: true, remark: `freeWeeklySuite-vipDowngrade-${label}` });
    logger.info(`[${label}] 充值${amount}: success=${r?.success}, amount=${r?.amount}`);
    return !!(r && r.success);
}

function checkRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${userId} 共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} checkInDate=${r.checkInDate}`);
    }
    return list;
}

/** 注册新账号 -> 充值到VIP6 -> 签新类型100016第1天 -> 锁VIP5 -> 立即查VIP验证是否立即生效 -> 立即解锁 */
function setupTodayBaseline(role, adminToken) {
    const reg = registerPhoneAccount(TENANT_ID);
    if (!reg || !reg.token) {
        logger.error(`[VipDowngrade] ${role}注册失败`);
        return null;
    }
    const info = getFrontUserInfo(reg.token);
    const userId = info?.userId;
    const account = { role, tenantId: TENANT_ID, account: reg.username, password: reg.password, userId, createdAt: new Date().toISOString() };
    console.log(`##ACCT##${JSON.stringify(account)}`);
    logger.info(`[VipDowngrade] ${role} 新账号userId=${userId} account=${reg.username}`);

    ensureVipLevel({ userToken: reg.token, adminToken, userId, tenantId: TENANT_ID, targetVipLevel: NEW_TYPE_VIP_FLOOR, vipThresholdMap: {} });
    let vip = null;
    for (let i = 0; i <= 12; i++) {
        const token = loginByPasswordRetry(account.account, account.password);
        vip = getUserVipInfo(token);
        logger.info(`[VIP轮询-${role}] t=${i}min VIP=${vip?.level} 累计充值=${vip?.recharges}`);
        if (vip?.level >= NEW_TYPE_VIP_FLOOR) break;
        if (i < 12) sleep(60);
    }
    if (!vip || vip.level < NEW_TYPE_VIP_FLOOR) {
        logger.error(`[VipDowngrade] ${role} 升级VIP6失败，终止`);
        return null;
    }

    const token = loginByPasswordRetry(account.account, account.password);
    const sign = weeklyCheckIn(token);
    logger.info(`[VipDowngrade] ${role} 签新类型100016第1天: ${msgOf(sign)}`);
    check(sign, { [`${role} 签新类型100016应成功`]: (r) => r.success === true });

    const lockOk = lockVipLevel(adminToken, userId, DOWNGRADE_TO_VIP, TENANT_ID);
    logger.info(`[VipDowngrade] ${role} 锁定VIP${DOWNGRADE_TO_VIP}: ${lockOk ? '成功' : '失败'}`);
    check(lockOk, { [`${role} 锁定VIP${DOWNGRADE_TO_VIP}应成功`]: (v) => v === true });

    sleep(3);
    const afterLock = getUserVipInfo(loginByPasswordRetry(account.account, account.password));
    logger.info(`[VipDowngrade] ${role} 锁定后立即查VIP: VIP=${afterLock?.level}(用户确认预期立即变成${DOWNGRADE_TO_VIP})`);
    check(afterLock, { [`${role} 锁定后VIP数值立即变成${DOWNGRADE_TO_VIP}`]: (v) => v?.level === DOWNGRADE_TO_VIP });

    const unlockOk = unlockVipLevel(adminToken, userId, TENANT_ID);
    logger.info(`[VipDowngrade] ${role} 解锁: ${unlockOk ? '成功' : '失败'}(必须成功，否则账号会被永久锁死)`);
    check(unlockOk, { [`${role} 解锁应成功`]: (v) => v === true });

    checkRecordTable(adminToken, userId, `记录表-${role}-today`);
    return account;
}

function stageToday(adminToken) {
    group('账号A：今天锁定VIP5+解锁后，今天立即验证能否继续参与新类型100016(归属是否今天就变)', () => {
        const accountA = setupTodayBaseline('vipDowngradeTodayA', adminToken);
        if (!accountA) return;
        const token = loginByPasswordRetry(accountA.account, accountA.password);
        const data = getWeeklyCheckInData(token);
        logger.info(`[VipDowngrade-A] 锁定+解锁后立即查新类型GetData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
        check(data, { 'A 今天立即查新类型应仍可见(归属当天不变)': (r) => r.success === true });
        const sign2 = weeklyCheckIn(token);
        logger.info(`[VipDowngrade-A] 锁定+解锁后立即再签新类型(今天已签过，预期因"今天已签过"而失败，不是因为VIP不够): ${msgOf(sign2)}`);
        checkRecordTable(adminToken, accountA.userId, '记录表-vipDowngradeTodayA-afterlock');
    });

    group('账号B：今天锁定VIP5+解锁后保持干净，留到明天(STAGE=tomorrow)验证', () => {
        const accountB = setupTodayBaseline('vipDowngradeTomorrowB', adminToken);
        if (!accountB) return;
        logger.info('[VipDowngrade-B] 今天流程完成，账号信息已打印##ACCT##行，需手动落盘到state/vipDowngradeCrossDayProbe.ndjson，明天STAGE=tomorrow读取');
    });
}

/**
 * 2026-12-04用户新要求：新注册账号当天注册瞬间就已被锁定归属VIP0的100013，当天没办法
 * 真正签到成功新类型100016，不适合做降级实验。改用`typeRouting_3004.ndjson`里171750
 * (routeUpgradeResign)/171751(routeUpgradeNoResign)这两个老账号——它们day1(12-03)已升
 * VIP6，day2(12-04,今天)T-ROUTE-05已经验证过"今日签到"(weeklyCheckIn)成功签到了新类型
 * 100016，是干净的"今天已签新类型100016"账号，直接在它们身上做锁定VIP5实验。
 */
function stageExisting(adminToken) {
    if (typeRoutingAccounts.length === 0) {
        logger.error('[VipDowngrade] state/typeRouting_3004.ndjson为空或读取失败');
        return;
    }
    const b171750 = typeRoutingAccounts.find((a) => a.role === 'routeUpgradeResign');
    const c171751 = typeRoutingAccounts.find((a) => a.role === 'routeUpgradeNoResign');
    if (!b171750 || !c171751) {
        logger.error('[VipDowngrade] 找不到171750/171751账号');
        return;
    }

    function lockAndUnlock(acct, label) {
        const token = loginByPasswordRetry(acct.account, acct.password);
        const beforeVip = getUserVipInfo(token);
        logger.info(`[VipDowngrade-${label}] 锁定前VIP=${beforeVip?.level}(应为6)`);

        const lockOk = lockVipLevel(adminToken, acct.userId, DOWNGRADE_TO_VIP, TENANT_ID);
        logger.info(`[VipDowngrade-${label}] 锁定VIP${DOWNGRADE_TO_VIP}: ${lockOk ? '成功' : '失败'}`);
        check(lockOk, { [`${label} 锁定VIP${DOWNGRADE_TO_VIP}应成功`]: (v) => v === true });

        sleep(3);
        const afterLock = getUserVipInfo(loginByPasswordRetry(acct.account, acct.password));
        logger.info(`[VipDowngrade-${label}] 锁定后立即查VIP: VIP=${afterLock?.level}(用户确认预期立即变成${DOWNGRADE_TO_VIP})`);
        check(afterLock, { [`${label} 锁定后VIP数值立即变成${DOWNGRADE_TO_VIP}`]: (v) => v?.level === DOWNGRADE_TO_VIP });

        const unlockOk = unlockVipLevel(adminToken, acct.userId, TENANT_ID);
        logger.info(`[VipDowngrade-${label}] 解锁: ${unlockOk ? '成功' : '失败'}(必须成功，否则账号会被永久锁死)`);
        check(unlockOk, { [`${label} 解锁应成功`]: (v) => v === true });

        checkRecordTable(adminToken, acct.userId, `记录表-${label}-today`);
    }

    group('171750(今天验证): 锁VIP5+解锁后，今天立即验证能否继续参与新类型100016(归属今天是否不变)', () => {
        lockAndUnlock(b171750, 'vipDowngrade171750Today');
        const token = loginByPasswordRetry(b171750.account, b171750.password);
        const data = getWeeklyCheckInData(token);
        logger.info(`[VipDowngrade-171750] 锁定+解锁后立即查新类型GetData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
        check(data, { '171750 今天立即查新类型应仍可见(归属当天不变，今天已经签过)': (r) => r.success === true });
        const sign2 = weeklyCheckIn(token);
        logger.info(`[VipDowngrade-171750] 锁定+解锁后立即再签新类型(今天已签过，预期因"今天已签过"而失败，不是因为VIP不够): ${msgOf(sign2)}`);
    });

    group('171751(明天验证): 锁VIP5+解锁后保持干净，留到明天(STAGE=tomorrow)验证', () => {
        lockAndUnlock(c171751, 'vipDowngrade171751Tomorrow');
        console.log(`##ACCT##${JSON.stringify({ role: 'vipDowngradeTomorrowB', tenantId: TENANT_ID, account: c171751.account, password: c171751.password, userId: c171751.userId, note: '复用171751(routeUpgradeNoResign)，今天12-04已在day2签过新类型100016，今天锁VIP5+解锁', createdAt: new Date().toISOString() })}`);
        logger.info('[VipDowngrade-171751] 今天流程完成，账号信息已打印##ACCT##行，需手动落盘到state/vipDowngradeCrossDayProbe.ndjson，明天STAGE=tomorrow读取');
    });
}

function stageTomorrow(adminToken) {
    if (crossDayAccounts.length === 0) {
        logger.error('[VipDowngrade] state/vipDowngradeCrossDayProbe.ndjson为空或读取失败，先跑STAGE=existing/today并落盘账号信息');
        return;
    }
    const b = crossDayAccounts.find((a) => a.role === 'vipDowngradeTomorrowB');
    if (!b) {
        logger.error('[VipDowngrade] state文件里没有vipDowngradeTomorrowB角色');
        return;
    }

    group('明天：验证账号B是否正确切回老活动100012，新类型100016是否正确不可见', () => {
        const token = loginByPasswordRetry(b.account, b.password);
        const vip = getUserVipInfo(token);
        logger.info(`[VipDowngrade-明天] VIP=${vip?.level}(预期已降到${DOWNGRADE_TO_VIP})`);
        check(vip, { [`明天VIP应已降到${DOWNGRADE_TO_VIP}`]: (v) => v?.level === DOWNGRADE_TO_VIP });

        const newData = getWeeklyCheckInData(token);
        logger.info(`[VipDowngrade-明天] 查新类型100016: ${msgOf(newData)}(预期失败，VIP${DOWNGRADE_TO_VIP}<${NEW_TYPE_VIP_FLOOR}门槛)`);
        check(newData, { '明天新类型100016应不可见(VIP降到5<6)': (r) => r.success === false });

        const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP1_5_ACTIVITY_ID);
        logger.info(`[VipDowngrade-明天] 老活动100012配置: targetDetail=${oldCfg?.targetDetail}, rewardDetail=${JSON.stringify(oldCfg?.rewardDetail)?.slice(0, 300)}`);
        const dayCfg = (oldCfg?.rewardDetail || [])[0];
        const oldSign = receiveDailyCheckInReward(token, OLD_VIP1_5_ACTIVITY_ID, dayCfg ? dayCfg.rewardType : 0);
        logger.info(`[VipDowngrade-明天] 老活动100012签到(观察，不强制断言成功因为具体门槛/是否要充值还没核实): ${msgOf(oldSign)}`);

        checkRecordTable(adminToken, b.userId, '记录表-vipDowngradeTomorrowB-明天');
    });
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[VipDowngrade] 必须 -e TENANT_ID=3004 运行(否则请求会路由到别的商户)');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    logger.info(`[VipDowngrade] STAGE=${STAGE}`);
    if (STAGE === 'today') stageToday(adminToken);
    else if (STAGE === 'existing') stageExisting(adminToken);
    else if (STAGE === 'tomorrow') stageTomorrow(adminToken);
    else logger.error(`[VipDowngrade] 未知STAGE=${STAGE}`);
}
