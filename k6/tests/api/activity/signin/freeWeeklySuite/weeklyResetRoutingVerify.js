/**
 * freeWeeklySuite —— 新自然周重置后(周一)，VIP达标/未达标账号的新/老类型路由复核。
 *
 * **背景**：`typeRoutingVerify3004.js`原计划用C账号(`routeUpgradeNoResign`=171751)跑
 * `STAGE=nextcycle`，验证"老类型周期结束后，VIP6+账号应按VIP被分配到新类型"。但2026-12-07
 * (周一)实查发现171750/171751这两个账号在2026-12-04~05被另一个实验(`vipDowngradeCrossDayProbe.js`)
 * 锁定过VIP5——**实测确认"锁定→解锁"后VIP不会自动恢复为按真实充值计算的等级，而是永久停留在
 * 锁定时设置的值，直到有新的升级动作**(这本身是上次验证已确认的结论，不是意外)。所以这两个
 * 账号现在真实VIP=5(低于新类型门槛6)，已经不能再用来验证"VIP6+应路由到新类型"这条路径。
 *
 * 改用`state/typeRouting_3004.ndjson`里另外两个**未被锁定污染**的账号验证同样的路由逻辑：
 *   - routeVip0Control(171749)：当前VIP2，已经签过老类型100013的day1/day2——真实充值(不走
 *     lockVipLevel锁定接口)升到VIP6，验证"新自然周开始后，首次操作新类型100016应直接成功"。
 *   - premiumOutOfRange(171752)：当前VIP2，不额外充值，作VIP未达标对照，验证"继续维持老类型"。
 *
 * k6 run -e TENANT_ID=3004 weeklyResetRoutingVerify.js
 */
import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { getDailyCheckInInfoById, receiveDailyCheckInReward } from '../signinApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, getDailyCheckInUserList } from './freeWeeklySigninApi.js';
import { ensureVipLevel, getUserVipInfo } from './vipProgressHelper.js';

export const options = {
    scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '30m' } }
};

const TENANT_ID = '3004';
const OLD_VIP0_ACTIVITY_ID = 100013;
const OLD_VIP1_5_ACTIVITY_ID = 100012;
const NEW_TYPE_VIP_FLOOR = 6;

const ACCOUNT_UPGRADE = { role: 'routeVip0Control', account: '919096009561', password: 'qwer1234', userId: 171749 };
const ACCOUNT_CONTROL = { role: 'premiumOutOfRange', account: '919109033842', password: 'qwer1234', userId: 171752 };

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

/** ensureVipLevel的充值/投注是异步生效的(有后端处理延迟)，不能只查一次就判定失败，
 * 每60秒轮询一次，最多等12分钟，到target或超时返回最后读到的等级(参照typeRoutingVerify3004.js
 * 的waitVipAtLeast同款模式) */
function waitVipAtLeast(account, target, maxMin) {
    let last = null;
    for (let i = 0; i <= maxMin; i++) {
        const info = getUserVipInfo(loginByPasswordRetry(account.account, account.password));
        last = info?.level ?? null;
        logger.info(`[VIP轮询] t=${i}min ${account.role} VIP=${last} 累计充值=${info?.recharges}`);
        if (last !== null && last >= target) return last;
        if (i < maxMin) sleep(60);
    }
    return last;
}

function checkRecordTable(adminToken, account, label) {
    const result = getDailyCheckInUserList(adminToken, account.userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${account.userId} 共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} checkInDate=${r.checkInDate} receiveMode=${r.receiveMode}`);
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
        logger.error('[WeeklyResetRouting] 必须 -e TENANT_ID=3004 运行(否则请求会路由到别的商户)');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    const old13 = getDailyCheckInInfoById(adminToken, OLD_VIP0_ACTIVITY_ID);
    logger.info(`[WeeklyResetRouting] 老类型100013: targetDetail=${old13?.targetDetail}, cycleCheckInDays=${old13?.cycleCheckInDays}`);

    group('T-RESET-01: VIP6+账号(新自然周首次操作)应正确路由到新类型100016，不再卡在老类型', () => {
        const tokenBefore = loginByPasswordRetry(ACCOUNT_UPGRADE.account, ACCOUNT_UPGRADE.password);
        const vipBefore = getUserVipInfo(tokenBefore);
        logger.info(`[T-RESET-01] 升级前VIP=${vipBefore?.level}, 累计充值=${vipBefore?.recharges}`);

        const upgradeResult = ensureVipLevel({
            userToken: tokenBefore,
            adminToken,
            userId: ACCOUNT_UPGRADE.userId,
            tenantId: TENANT_ID,
            targetVipLevel: NEW_TYPE_VIP_FLOOR,
            vipThresholdMap: {}
        });
        logger.info(`[T-RESET-01] ensureVipLevel结果(充值动作已发起): success=${upgradeResult?.success}, finalLevel(首次查,可能还没同步)=${upgradeResult?.finalLevel}, finalRecharges=${upgradeResult?.finalRecharges}`);

        const finalVip = waitVipAtLeast(ACCOUNT_UPGRADE, NEW_TYPE_VIP_FLOOR, 12);
        logger.info(`[T-RESET-01] 轮询后最终VIP=${finalVip}`);
        check(finalVip, { 'T-RESET-01 真实充值升级到VIP6应成功(轮询后)': (v) => v >= NEW_TYPE_VIP_FLOOR });

        const tokenAfter = loginByPasswordRetry(ACCOUNT_UPGRADE.account, ACCOUNT_UPGRADE.password);
        const newData = getWeeklyCheckInData(tokenAfter);
        logger.info(`[T-RESET-01] 新类型100016 GetData: ${msgOf(newData)}, todayIndex=${newData?.data?.todayIndex}`);
        check(newData, { 'T-RESET-01 VIP6+新一周首次查新类型100016应可见': (r) => r.success === true });

        const sign = weeklyCheckIn(tokenAfter);
        logger.info(`[T-RESET-01] 新类型WeeklyCheckIn: ${msgOf(sign)}`);
        check(sign, { 'T-RESET-01 VIP6+新一周首次免费签到新类型100016应成功': (r) => r.success === true });

        // 观察老类型100013是否还能继续签(预期不应该,已经被VIP切走)
        const oldSign = receiveDailyCheckInReward(tokenAfter, OLD_VIP0_ACTIVITY_ID, 0);
        logger.info(`[T-RESET-01] 老类型100013签到(观察,预期应失败因为已切新类型): ${msgOf(oldSign)}`);
        check(oldSign, { 'T-RESET-01 已升VIP6后老类型100013不应再能签到(应失败)': (r) => r.success === false });

        checkRecordTable(adminToken, ACCOUNT_UPGRADE, '记录表-routeVip0Control-升级后');
    });

    group('T-RESET-02: VIP未达标(对照)应继续维持老类型，新类型100016不可见', () => {
        const token = loginByPasswordRetry(ACCOUNT_CONTROL.account, ACCOUNT_CONTROL.password);
        const vip = getUserVipInfo(token);
        logger.info(`[T-RESET-02] 对照账号VIP=${vip?.level}, 累计充值=${vip?.recharges}(预期<6)`);
        check(vip, { 'T-RESET-02 对照账号VIP应仍低于新类型门槛6': (v) => v?.level < NEW_TYPE_VIP_FLOOR });

        const newData = getWeeklyCheckInData(token);
        logger.info(`[T-RESET-02] 新类型100016 GetData: ${msgOf(newData)}`);
        check(newData, { 'T-RESET-02 VIP未达标查新类型100016应失败': (r) => r.success === false });

        const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP0_ACTIVITY_ID);
        logger.info(`[T-RESET-02] 老类型100013当前配置rewardDetail(观察): ${JSON.stringify(oldCfg?.rewardDetail)?.slice(0, 400)}`);
        checkRecordTable(adminToken, ACCOUNT_CONTROL, '记录表-premiumOutOfRange-对照');
    });
}
