/**
 * SW-G13：关闭一个已产生签到数据的"进行中"新类型活动 → 编辑配置 → 重新开启，本周已有的
 * 累计签到天数/各类奖励领取记录是否清零。用户指定在3002上测(2026-12-03)。
 *
 * 3002上已有进行中的新类型活动100020(VIP1-4，每天门槛VIP1奖励1；累计3/5/7档；充值加赠只能领最高档
 * 300/500/1000；补签condition=2只开了充值500，maxTimes=2)，直接用它，不另建(另建VIP范围会重叠被拦)。
 *
 * 流程：新注册→升VIP1(3002 VIP1=充值200+打码量100)→今天签到+补签day1/day2(凑累计3天)+领累计3天档+
 * 充到1000领加赠最高档→关闭前快照→关闭(state=0)→编辑(只改奖励金额)→重开(state=1)→重开后快照对比→
 * 尝试重复签到/领取(数据清零后还能再领=重复发奖，必须失败)→配置改回原值。
 * "是否清零"本身是待确认的行为(TESTCASES标注"待确认后执行")，只记录观察；"不能重复发奖"是硬断言。
 *
 * 运行：k6 run -e TENANT_ID=3002 g13CloseEditReopen3002.js
 */
import { check, sleep, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import {
    getWeeklyCheckInData,
    weeklyCheckIn,
    weeklyReSign,
    claimWeeklyReward,
    getDailyCheckInUserList,
    REWARD_SOURCE,
    DAY_STATUS
} from './freeWeeklySigninApi.js';
import { ensureVipLevel, getUserVipInfo } from './vipProgressHelper.js';
import { fishOldMembers, loginOrResetFished } from '../../../groupRechargeWithdrawReport/oldMemberFisher.js';

export const options = {
    scenarios: { g13: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '40m' } }
};

const TENANT_ID = '3002';
const ACTIVITY_ID = 100020;

function adminCall(adminToken, api, payload) {
    return tenantRequest(api, payload, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
}

function getDetail(adminToken) {
    return adminCall(adminToken, '/api/DailyCheckIn/GetDailyCheckInInfoById', { id: ACTIVITY_ID }).data;
}

function setState(adminToken, state, label) {
    const r = adminCall(adminToken, '/api/DailyCheckIn/UpdateDailyCheckInState', { id: ACTIVITY_ID, state });
    logger.info(`[G13] ${label} state=${state}: msgCode=${r.msgCode} msg=${r.msg}`);
    return r.msgCode === 0;
}

/** 编辑：GetDailyCheckInInfoById返回的完整对象原样回传+改动字段。真实接口是/api/DailyCheckIn/Edit(2026-12-03探测：/Update等都是404) */
function updateConfig(adminToken, detail, label) {
    // state不随编辑提交(开关只走UpdateDailyCheckInState)，避免编辑请求顺带改了开关状态
    const { activityStatus, state, ...payload } = detail;
    const r = adminCall(adminToken, '/api/DailyCheckIn/Edit', payload);
    logger.info(`[G13] ${label}: msgCode=${r.msgCode} msg=${r.msg}`);
    return r.msgCode === 0;
}

function login(acct) {
    return loginByPasswordRetry(acct.account, acct.password);
}

function snapshot(acct, label) {
    const r = getWeeklyCheckInData(login(acct));
    if (!r.success) {
        logger.warn(`[G13] ${label}快照: GetWeeklyCheckInData失败 msgCode=${r.msgCode} msg=${r.msg}`);
        return null;
    }
    const d = r.data;
    const snap = {
        signedDays: d.signedDays,
        days: (d.days || []).map((x) => `${x.dayIndex}:${x.status}`).join(','),
        milestones: JSON.stringify(d.milestones || []),
        premiumTiers: JSON.stringify(d.premiumTiers || []),
        todayRecharge: d.todayRecharge,
        remainTimes: d.resign?.remainTimes
    };
    logger.info(`[G13] ${label}快照: ${JSON.stringify(snap)}`);
    return snap;
}

function recordCount(adminToken, acct, label) {
    const list = getDailyCheckInUserList(adminToken, acct.userId)?.list || [];
    logger.info(`[G13] ${label}后台记录表${list.length}条: ${list.map((r) => `${r.orderNo}/${r.receiveAmount}`).join(' ')}`);
    return list;
}

/**
 * 先尝试新注册；3002前台注册要求滑块验证码(msgCode=143，2026-12-03实测)，注册不了就从会员列表
 * 捶一个VIP1-4(在100020展示目标内)、本周今天之前0签到且今天也还没签的老会员。
 */
function acquireCleanAccount(adminToken) {
    const reg = registerPhoneAccount(TENANT_ID);
    if (reg && reg.token) {
        const info = getFrontUserInfo(reg.token);
        return { role: 'g13CloseEditReopen', tenantId: TENANT_ID, account: reg.username, password: reg.password, userId: info?.userId, sourceActual: 'new', createdAt: new Date().toISOString() };
    }
    logger.warn('[G13] 新注册失败，改捶VIP1-4的干净老会员');
    const candidates = fishOldMembers(adminToken, new Set(), 10, { vipLevel: [1, 2, 3, 4] }, false);
    for (const f of candidates) {
        const { token } = loginOrResetFished(adminToken, f.account, f.userId, false);
        if (!token) {
            sleep(2);
            continue;
        }
        const cur = getWeeklyCheckInData(token);
        if (!cur.success) {
            sleep(1);
            continue;
        }
        const signed = (cur.data.days || []).filter((d) => d.dayIndex <= cur.data.todayIndex && d.status === DAY_STATUS.SIGNED).length;
        logger.info(`[G13] 候选${f.account} 本周到今天已签${signed}天 remainTimes=${cur.data.resign?.remainTimes}`);
        if (signed > 0 || cur.data.resign?.remainTimes !== 2) {
            sleep(1);
            continue;
        }
        return { role: 'g13CloseEditReopen', tenantId: TENANT_ID, account: f.account, password: 'qwer1234', userId: f.userId, sourceActual: 'old(clean-recheck)', createdAt: new Date().toISOString() };
    }
    return null;
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[G13] 必须 -e TENANT_ID=3002 运行');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    const original = getDetail(adminToken);
    if (!original || original.state !== 1) {
        logger.error(`[G13] 活动${ACTIVITY_ID}不存在或不是进行中(state=${original?.state})，终止`);
        return;
    }

    const acct = acquireCleanAccount(adminToken);
    if (!acct) {
        logger.error('[G13] 拿不到可用账号，终止');
        return;
    }
    console.log(`##ACCT##${JSON.stringify(acct)}`);

    ensureVipLevel({ userToken: login(acct), adminToken, userId: acct.userId, tenantId: TENANT_ID, targetVipLevel: 1, vipThresholdMap: {} });
    let vip = null;
    for (let i = 0; i <= 12; i++) {
        vip = getUserVipInfo(login(acct));
        logger.info(`[G13] VIP轮询 t=${i}min VIP=${vip?.level} 累计充值=${vip?.recharges}`);
        if (vip && vip.level >= 1) break;
        sleep(60);
    }
    if (!vip || vip.level < 1) {
        logger.error('[G13] 账号没升到VIP1，看不到100020，终止');
        return;
    }

    let before = null;
    group('G13-准备：签到+补签2天+领累计3天档+领加赠最高档', () => {
        const sign = weeklyCheckIn(login(acct));
        logger.info(`[G13] 今日签到: success=${sign.success} msg=${sign.msg}`);
        for (const day of [1, 2]) {
            hybridRecharge({ userToken: login(acct), adminToken, userId: acct.userId, amount: 500, frontendFirst: true, remark: `G13补签day${day}` });
            sleep(3);
            let rs = weeklyReSign(login(acct), day);
            if (!rs.success) {
                sleep(10);
                rs = weeklyReSign(login(acct), day);
            }
            logger.info(`[G13] 补签day${day}: success=${rs.success} msg=${rs.msg}`);
        }
        const m3 = claimWeeklyReward(login(acct), REWARD_SOURCE.MILESTONE, 3);
        logger.info(`[G13] 领累计3天档: success=${m3.success} msg=${m3.msg}`);
        const p = claimWeeklyReward(login(acct), REWARD_SOURCE.PREMIUM, 1000);
        logger.info(`[G13] 领加赠1000档(补签两次各充500): success=${p.success} msg=${p.msg}`);
        before = snapshot(acct, '关闭前');
        check(before, { 'G13 准备阶段累计签到天数应为3': (s) => s && s.signedDays === 3 });
    });
    const recordsBefore = recordCount(adminToken, acct, '关闭前');

    group('G13-关闭→编辑→重开', () => {
        check(setState(adminToken, 0, '关闭'), { 'G13 关闭活动成功': (ok) => ok });
        snapshot(acct, '关闭后(编辑前)');

        const edited = JSON.parse(JSON.stringify(original));
        edited.rewardDetail = edited.rewardDetail.map((d) => ({ ...d, rewardAmount: Number(d.rewardAmount) + 1 }));
        edited.weeklyConfig.milestoneRewards = edited.weeklyConfig.milestoneRewards.map((m) => ({ ...m, rewardAmount: Number(m.rewardAmount) + 1 }));
        const editOk = updateConfig(adminToken, edited, '编辑(每天/累计档奖励各+1)');
        const afterEdit = getDetail(adminToken);
        logger.info(`[G13] 编辑后回查: state=${afterEdit?.state} day1奖励=${afterEdit?.rewardDetail?.[0]?.rewardAmount} 累计3天档=${afterEdit?.weeklyConfig?.milestoneRewards?.[0]?.rewardAmount}`);
        check(afterEdit, { 'G13 编辑已生效(day1奖励变成原值+1)': (d) => editOk && Number(d?.rewardDetail?.[0]?.rewardAmount) === Number(original.rewardDetail[0].rewardAmount) + 1 });

        check(setState(adminToken, 1, '重开'), { 'G13 重新开启成功': (ok) => ok });
    });

    group('G13-重开后对比+重复领取必须失败', () => {
        const after = snapshot(acct, '重开后');
        if (before && after) {
            const same = ['signedDays', 'days', 'milestones', 'premiumTiers', 'remainTimes'].filter((k) => before[k] === after[k]);
            const changed = ['signedDays', 'days', 'milestones', 'premiumTiers', 'remainTimes'].filter((k) => before[k] !== after[k]);
            logger.info(`[G13] 观察结论: 保持不变=${JSON.stringify(same)} 发生变化(清零/重置)=${JSON.stringify(changed)}`);
        }
        const reSign = weeklyCheckIn(login(acct));
        const reM3 = claimWeeklyReward(login(acct), REWARD_SOURCE.MILESTONE, 3);
        const reP = claimWeeklyReward(login(acct), REWARD_SOURCE.PREMIUM, 1000);
        const reResign = weeklyReSign(login(acct), 1);
        logger.info(`[G13] 重开后重复操作: 今日签到=${reSign.success}(${reSign.msg}) 累计3天档=${reM3.success}(${reM3.msg}) 加赠1000=${reP.success}(${reP.msg}) 再补day1=${reResign.success}(${reResign.msg})`);
        check(reSign, { 'G13 重开后今天不能再签到一次(重复发奖)': (r) => r.success === false });
        check(reM3, { 'G13 重开后累计3天档不能再领一次(重复发奖)': (r) => r.success === false });
        check(reP, { 'G13 重开后当日加赠不能再领一次(重复发奖)': (r) => r.success === false });
        check(reResign, { 'G13 重开后已补签的day1不能再补一次(重复发奖)': (r) => r.success === false });
        const recordsAfter = recordCount(adminToken, acct, '重开后');
        check(recordsAfter, { [`G13 重开后后台记录条数不应增加(关闭前${recordsBefore.length}条)`]: (l) => l.length === recordsBefore.length });
    });

    group('G13-收尾：配置改回原值(进行中不能编辑，同样走关闭→编辑→重开)', () => {
        setState(adminToken, 0, '收尾-关闭');
        const restoreOk = updateConfig(adminToken, original, '改回原配置');
        setState(adminToken, 1, '收尾-重开');
        const restored = getDetail(adminToken);
        logger.info(`[G13] 改回后: state=${restored?.state} day1奖励=${restored?.rewardDetail?.[0]?.rewardAmount}`);
        if (!restoreOk || restored?.state !== 1) {
            logger.error('[G13] ⚠️ 配置没能完全恢复，需要人工检查100020');
        }
    });
}
