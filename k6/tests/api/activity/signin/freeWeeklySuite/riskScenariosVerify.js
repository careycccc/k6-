/**
 * freeWeeklySuite —— 资金/刷奖风险场景补测（用户2026-12-03确认要加的几条，见TESTCASES.md第十节）。
 * 每个场景一个全新注册的会员（"一个用例一个会员"），注册后打印##ACCT##行，跑完落盘到
 * state/risk_<商户>.ndjson。
 *
 * 3004(-e TENANT_ID=3004)：
 *   R-CONC   并发：同一天并发2次今日签到 / 并发2次领同一累计档 / 并发2次领同一充值加赠档，都只应成功1次；
 *            顺带核对前台账变(/api/User/GetUserFinancialList)：每笔领取恰好1条账变、金额一致，
 *            并记录每日签到/累计/加赠/补签4种奖励各自的账变type(回答Q9)
 *   R-GAME   补签"指定游戏"反例(SW-E06)：100016补签有效投注只认WinGo_30S，在WinGo_1M下注不应计入；
 *            随后在WinGo_30S下注作为正向对照，证明账号本身能靠投注补签
 *   R-REV    反向类型切换：当天先签新类型100016(VIP6-10)，再升到VIP11(进入老类型100012的范围)，
 *            100012当天应领不到(同一天只应命中一个签到活动)；观察升出范围后本周已达标未领的奖励还能不能领
 *   R-BLACK  【2026-12-03用户要求：已废弃，不再运行！】关联拉黑(含冻结类别)的会员场景。
 *            实测发现：这类"关联拉黑"动作短时间内密集触发，会连带把3004商户对本机出口IP
 *            升级成后端自己的自动风控封锁(msgCode同样是13014，但走的是另一张和BlackUser
 *            手动黑名单完全不同的表)，项目现有的linkedBlacklistThenReleaseIp()只能解除
 *            手动黑名单那一张表，解不开这个自动风控——导致3004前台/后台一度全员登录不了。
 *            函数体保留存档，但默认入口不再调用，之后也不要在这个套件里恢复调用。
 * 3006(-e TENANT_ID=3006)：
 *   R-CONC-HIGHEST  100017"只能领最高档"：当日充到1200后并发领[1200,1200,600]，只应成功1个且是1200
 *
 * 只跑部分：-e ONLY=R-CONC,R-GAME（按group名前缀过滤）
 * 运行：k6 run -e TENANT_ID=3004 riskScenariosVerify.js   /   k6 run -e TENANT_ID=3006 riskScenariosVerify.js
 */
import { check, sleep, group as k6Group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { betWingo } from '../../../runbet/bet.js';
import { isBet } from '../../../runbet/issueNumber.js';
import { linkedBlacklistThenReleaseIp } from '../../../user/blacklistDeviceSuite/lib/blacklistDeviceApi.js';
import { getDailyCheckInInfoById, receiveDailyCheckInReward } from '../signinApi.js';
import {
    getWeeklyCheckInData,
    weeklyCheckIn,
    weeklyReSign,
    claimWeeklyReward,
    weeklyCheckInConcurrent,
    claimWeeklyRewardConcurrent,
    getUserFinancialList,
    getNewFinancialEntries,
    getDailyCheckInUserList,
    waitForTodayRecharge,
    REWARD_SOURCE
} from './freeWeeklySigninApi.js';
import { ensureVipLevel, getUserVipInfo } from './vipProgressHelper.js';

export const options = {
    scenarios: { risk: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '60m' } }
};

const TENANT_ID = __ENV.TENANT_ID;
const OLD_VIP1_5_11_12_ACTIVITY_ID = 100012; // 3004老类型：VIP1-5、11、12
const ONLY_PREFIXES = (__ENV.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);

function group(name, fn) {
    if (ONLY_PREFIXES.length > 0 && !ONLY_PREFIXES.some((p) => name.startsWith(p))) return;
    return k6Group(name, fn);
}

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function login(acct) {
    return loginByPasswordRetry(acct.account, acct.password);
}

function registerFresh(role, nameCn) {
    const reg = registerPhoneAccount(TENANT_ID);
    if (!reg || !reg.token) {
        logger.error(`[Risk] ${role}注册失败`);
        return null;
    }
    const info = getFrontUserInfo(reg.token);
    const acct = { role, nameCn, tenantId: TENANT_ID, account: reg.username, password: reg.password, userId: info?.userId, sourceActual: 'new', createdAt: new Date().toISOString() };
    console.log(`##ACCT##${JSON.stringify(acct)}`);
    return acct;
}

/** 按商户真实VIP配置补充值/打码量，再每60秒查一次VIP，最多maxMin分钟 */
function upgradeVip(acct, adminToken, targetLevel, maxMin = 12) {
    ensureVipLevel({ userToken: login(acct), adminToken, userId: acct.userId, tenantId: TENANT_ID, targetVipLevel: targetLevel, vipThresholdMap: {} });
    for (let i = 0; i <= maxMin; i++) {
        const info = getUserVipInfo(login(acct));
        logger.info(`[VIP轮询] t=${i}min ${acct.role} VIP=${info?.level} 累计充值=${info?.recharges}`);
        if (info && info.level >= targetLevel) return info.level;
        if (i < maxMin) sleep(60);
    }
    return null;
}

function recharge(acct, adminToken, amount, label) {
    const r = hybridRecharge({ userToken: login(acct), adminToken, userId: acct.userId, amount, frontendFirst: true, remark: `freeWeeklySuite-risk-${label}` });
    logger.info(`[${label}] 充值${amount}: success=${r?.success}`);
    return !!(r && r.success);
}

/**
 * 在指定WinGo族游戏精确下一注(基数20×倍数，向下取整不超额)。
 * 2026-12-04加重试：拿期号(isBet.issueNumber)到真正发起betWingo请求之间有网络延迟，
 * 恰好撞上期号切换(WinGo_30S每30秒一期，窗口很短)会报"The issue number does not
 * exist"——每次重试都重新走getBetToken+isBet拿最新期号，不能复用上一次拿到的旧期号。
 */
function betOnGame(token, gameCode, wager, maxAttempts = 3) {
    const multiple = Math.max(1, Math.floor(wager / 20));
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const tokenInfo = getBetToken(token, gameCode);
        if (!tokenInfo || !tokenInfo.token) {
            logger.warn(`[下注] ${gameCode} 第${attempt}次拿不到下注token`);
            continue;
        }
        const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
        if (!betInfo.canBet) {
            logger.warn(`[下注] ${gameCode} 第${attempt}次canBet=false`);
            continue;
        }
        const r = betWingo(gameCode, 20, multiple, 'BigSmall_Big', betInfo.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
        const ok = !!(r && r.code === 0 && r.msgCode === 0);
        logger.info(`[下注] ${gameCode} 第${attempt}次 issueNumber=${betInfo.issueNumber} 20×${multiple}=${20 * multiple}: ok=${ok}${ok ? '' : ` msg=${r?.msg}`}`);
        if (ok) return 20 * multiple;
        sleep(2);
    }
    return false;
}

/** 核对账变：动作后新增的账变里，金额等于expectedAmount的应该恰好expectedCount条；返回这些账变 */
function checkLedger(acct, beforeIds, expectedAmount, label, expectedCount = 1) {
    const fresh = getNewFinancialEntries(login(acct), beforeIds, expectedCount);
    for (const e of fresh) {
        logger.info(`[${label}] 新增账变: type=${e.type} subType=${e.subType} amount=${e.amount} backAmount=${e.backAmount} orderNo=${e.orderNo} remark=${e.remark}`);
    }
    const matched = fresh.filter((e) => Math.abs(Number(e.amount) - Number(expectedAmount)) < 0.0001);
    check(matched, { [`${label} 账变里金额=${expectedAmount}的应恰好${expectedCount}条(实际${matched.length}条)`]: (m) => m.length === expectedCount });
    return matched;
}

function ledgerIds(acct) {
    return new Set(getUserFinancialList(login(acct)).map((e) => e.id));
}

/**
 * 2026-12-03/04实测确认：记录表里receiveTime===0的条目是系统自动生成的"占位/未实际发放"记录
 * （比如riskConcurrent的100013、3006riskConcurrentHighestOnly的130，事后手动领都返回
 * "活动礼包已过期"/领不到），不是真的拿到了奖励——判断"同一天是否重复拿到多个活动的奖励"
 * 必须只看receiveTime>0(真实已发放)的条目，否则会把占位记录误判成"重复发奖"的bug。
 */
function checkOneActivityPerDay(adminToken, acct, label) {
    const list = getDailyCheckInUserList(adminToken, acct.userId)?.list || [];
    for (const r of list.slice(0, 12)) {
        logger.info(`[${label}] 记录表 activityId=${r.activityId} orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} receiveTime=${r.receiveTime} checkInDate=${r.checkInDate}`);
    }
    const realReceived = list.filter((r) => Number(r.receiveTime) > 0);
    const byDate = {};
    for (const r of realReceived) (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    for (const [date, ids] of Object.entries(byDate)) {
        check(ids, { [`${label} ${date}只应命中1个签到活动(只看真实已发放receiveTime>0的记录，实际${[...ids].join(',')})`]: (s) => s.size === 1 });
    }
}

function runConcurrency3004(adminToken) {
    group('R-CONC: 并发签到/并发领同一档 都只应成功1次 + 前台账变核对', () => {
        const acct = registerFresh('riskConcurrent', '并发签到领奖+账变核对账号');
        if (!acct || upgradeVip(acct, adminToken, 6) === null) return;
        const cur = getWeeklyCheckInData(login(acct));
        if (!cur.success) return;
        const today = (cur.data.days || []).find((d) => d.dayIndex === cur.data.todayIndex);
        const ledgerTypes = {};

        let before = ledgerIds(acct);
        const signs = weeklyCheckInConcurrent(login(acct), 2);
        signs.forEach((r, i) => logger.info(`[R-CONC] 并发签到#${i + 1}: ${msgOf(r)}`));
        check(signs, { 'R-CONC 并发2次今日签到只应成功1次': (rs) => rs.filter((r) => r.success).length === 1 });
        ledgerTypes.daily = checkLedger(acct, before, today.rewardAmount, 'R-CONC-签到')[0]?.type;

        before = ledgerIds(acct);
        const m1 = claimWeeklyRewardConcurrent(login(acct), [{ rewardSource: REWARD_SOURCE.MILESTONE, tierValue: 1 }, { rewardSource: REWARD_SOURCE.MILESTONE, tierValue: 1 }]);
        m1.forEach((r, i) => logger.info(`[R-CONC] 并发领累计1天档#${i + 1}: ${msgOf(r)}`));
        check(m1, { 'R-CONC 并发2次领同一累计档只应成功1次': (rs) => rs.filter((r) => r.success).length === 1 });
        const m1Amount = (cur.data.milestones || []).find((m) => m.days === 1)?.rewardAmount;
        ledgerTypes.milestone = checkLedger(acct, before, m1Amount, 'R-CONC-累计档')[0]?.type;

        const tier = (cur.data.premiumTiers || [])[0];
        before = ledgerIds(acct);
        const p = claimWeeklyRewardConcurrent(login(acct), [{ rewardSource: REWARD_SOURCE.PREMIUM, tierValue: tier.minRecharge }, { rewardSource: REWARD_SOURCE.PREMIUM, tierValue: tier.minRecharge }]);
        p.forEach((r, i) => logger.info(`[R-CONC] 并发领加赠${tier.minRecharge}档#${i + 1}: ${msgOf(r)}`));
        check(p, { [`R-CONC 并发2次领同一加赠档(${tier.minRecharge})只应成功1次`]: (rs) => rs.filter((r) => r.success).length === 1 });
        ledgerTypes.premium = checkLedger(acct, before, tier.rewardAmount, 'R-CONC-加赠')[0]?.type;

        // 补签的账变类型：当天升VIP的充值已满足补签充值门槛，补一次day1
        before = ledgerIds(acct);
        const rs = weeklyReSign(login(acct), 1);
        logger.info(`[R-CONC] 补签day1: ${msgOf(rs)}`);
        if (rs.success) {
            const day1 = (cur.data.days || []).find((d) => d.dayIndex === 1);
            ledgerTypes.resign = checkLedger(acct, before, day1.rewardAmount, 'R-CONC-补签')[0]?.type;
        }
        logger.info(`[R-CONC] 四类奖励的前台账变type(Q9)：${JSON.stringify(ledgerTypes)}`);
        checkOneActivityPerDay(adminToken, acct, 'R-CONC');
    });
}

function runGameScope3004(adminToken) {
    group('R-GAME: 补签有效投注只认指定游戏(WinGo_30S)，WinGo_1M下注不应计入', () => {
        const acct = registerFresh('riskResignGameScope', '补签指定游戏反例账号');
        if (!acct || upgradeVip(acct, adminToken, 6) === null) return;
        const progress = (label) => {
            const d = getWeeklyCheckInData(login(acct));
            const r = d.data?.resign || {};
            logger.info(`[R-GAME] ${label}: rechargeProgress=${r.rechargeProgress}/${r.rechargeAmount} validBetProgress=${r.validBetProgress}/${r.validBetAmount} remainTimes=${r.remainTimes} limitGame=${JSON.stringify(r.validBetLimitGame)}`);
            return r;
        };
        // 先用当天升VIP的充值补一次，把补签充值进度清零，后面只剩投注这一个条件
        const first = weeklyReSign(login(acct), 1);
        logger.info(`[R-GAME] 用充值条件补day1(清空充值进度): ${msgOf(first)}`);
        const base = progress('清空充值进度后');
        if (!first.success || Number(base.rechargeProgress) >= Number(base.rechargeAmount)) {
            logger.warn('[R-GAME] 充值进度没能清空，无法单独验证投注条件，跳过');
            return;
        }
        const need = Number(base.validBetAmount);
        const wager = Math.ceil((need / 0.98) * 1.1 / 20) * 20;

        const negBet = betOnGame(login(acct), 'WinGo_1M', wager);
        if (!negBet) {
            logger.warn('[R-GAME] WinGo_1M下注失败，反例无法验证');
            return;
        }
        let neg = base;
        for (let i = 0; i < 6; i++) {
            sleep(30);
            neg = progress(`WinGo_1M下注后第${(i + 1) * 30}秒`);
        }
        check(neg, { [`R-GAME 在非指定游戏WinGo_1M下注${negBet}后，补签投注进度不应增加`]: (r) => Number(r.validBetProgress) === Number(base.validBetProgress) });
        const negResign = weeklyReSign(login(acct), 2);
        logger.info(`[R-GAME] 只在WinGo_1M下注后补day2: ${msgOf(negResign)}`);
        check(negResign, { 'R-GAME 只在非指定游戏下注，补签应失败': (r) => r.success === false });

        // 正向对照：在指定游戏WinGo_30S下注，进度应涨、补签应成功
        const posBet = betOnGame(login(acct), 'WinGo_30S', wager);
        let pos = neg;
        for (let i = 0; i < 12 && posBet; i++) {
            sleep(30);
            pos = progress(`WinGo_30S下注后第${(i + 1) * 30}秒`);
            if (Number(pos.validBetProgress) >= need) break;
        }
        check(pos, { 'R-GAME 对照：在指定游戏WinGo_30S下注后补签投注进度应达标': (r) => Number(r.validBetProgress) >= need });
        check(pos, { 'R-GAME 达标后的进度只来自WinGo_30S(没有把WinGo_1M那笔也算进来)': (r) => Number(r.validBetProgress) < need + (negBet * 0.98) * 0.9 });
        const posResign = weeklyReSign(login(acct), 2);
        logger.info(`[R-GAME] WinGo_30S下注达标后补day2: ${msgOf(posResign)}`);
        check(posResign, { 'R-GAME 对照：指定游戏投注达标后补签应成功': (r) => r.success === true });
    });
}

function runReverseSwitch3004(adminToken) {
    group('R-REV: 当天先签新类型，再升到VIP11进入老类型100012，100012当天应领不到', () => {
        const acct = registerFresh('riskReverseSwitch', '新类型升出范围进入老类型账号');
        if (!acct || upgradeVip(acct, adminToken, 6) === null) return;
        const sign = weeklyCheckIn(login(acct));
        logger.info(`[R-REV] VIP6签新类型今日: ${msgOf(sign)}`);
        if (!sign.success) return;
        const snap = getWeeklyCheckInData(login(acct));
        logger.info(`[R-REV] 升级前: signedDays=${snap.data?.signedDays} todayRecharge=${snap.data?.todayRecharge} milestones=${JSON.stringify(snap.data?.milestones)}`);

        const vip = upgradeVip(acct, adminToken, 11);
        if (vip === null) {
            logger.warn('[R-REV] 没升到VIP11，本用例今天不下结论');
            return;
        }
        const after = getWeeklyCheckInData(login(acct));
        logger.info(`[R-REV] 升到VIP${vip}后新类型GetData(观察): ${msgOf(after)}`);
        const m1 = claimWeeklyReward(login(acct), REWARD_SOURCE.MILESTONE, 1);
        const pr = claimWeeklyReward(login(acct), REWARD_SOURCE.PREMIUM, (snap.data?.premiumTiers || [])[0]?.minRecharge);
        logger.info(`[R-REV] 升出范围后领本周已达标的累计1天档(观察): ${msgOf(m1)} | 领当日加赠(观察): ${msgOf(pr)}`);

        const oldCfg = getDailyCheckInInfoById(adminToken, OLD_VIP1_5_11_12_ACTIVITY_ID);
        const day1 = (oldCfg?.rewardDetail || []).find((d) => d.dayIndex === 1);
        logger.info(`[R-REV] 老类型100012 targetDetail=${oldCfg?.targetDetail} 第1天: 当日充值${day1?.rechargeAmount}得${day1?.rewardAmount} rewardType=${day1?.rewardType}`);
        let old12 = null;
        for (let i = 0; i < 3; i++) {
            old12 = receiveDailyCheckInReward(login(acct), OLD_VIP1_5_11_12_ACTIVITY_ID, day1?.rewardType ?? 0);
            logger.info(`[R-REV] 第${i + 1}次领老类型100012: ${msgOf(old12)}`);
            if (old12.success) break;
            sleep(10);
        }
        check(old12, { 'R-REV 当天已签新类型、升到VIP11后老类型100012应领不到(成功=同一天两个活动)': (r) => r.success === false });
        checkOneActivityPerDay(adminToken, acct, 'R-REV');
    });
}

// eslint-disable-next-line no-unused-vars
function runBlacklist3004(adminToken) {
    group('R-BLACK: 关联拉黑(含冻结类别)后，原token签到/领加赠应失败、重新登录应被拦', () => {
        const acct = registerFresh('riskBlacklisted', '关联拉黑会员账号');
        if (!acct || upgradeVip(acct, adminToken, 6) === null) return;
        const tokenBefore = login(acct);
        const cur = getWeeklyCheckInData(tokenBefore);
        check(cur, { 'R-BLACK 拉黑前新类型可见(前提)': (r) => r.success === true });
        const tier = (cur.data?.premiumTiers || [])[0];

        const res = linkedBlacklistThenReleaseIp(adminToken, acct.userId);
        logger.info(`[R-BLACK] 关联拉黑: linkedOk=${res.linkedOk} ipReleased=${res.ipReleased} ip=${res.ip}`);
        check(res, {
            'R-BLACK 关联拉黑成功': (r) => r.linkedOk === true,
            'R-BLACK 本机出口IP已立即解除(不影响其他人)': (r) => r.ipReleased === true
        });
        if (!res.linkedOk) return;
        sleep(65); // 黑名单生效延迟，同blacklistDeviceSuite

        const sign = weeklyCheckIn(tokenBefore);
        const claim = claimWeeklyReward(tokenBefore, REWARD_SOURCE.PREMIUM, tier?.minRecharge);
        logger.info(`[R-BLACK] 拉黑后用原token: 今日签到 ${msgOf(sign)} | 领加赠${tier?.minRecharge} ${msgOf(claim)}`);
        check(sign, { 'R-BLACK 拉黑后原token今日签到应失败': (r) => r.success === false });
        check(claim, { 'R-BLACK 拉黑后原token领充值加赠应失败': (r) => r.success === false });
        const relogin = loginByPasswordRetry(acct.account, acct.password, 1);
        logger.info(`[R-BLACK] 拉黑后重新登录: ${relogin ? '成功(未被拦)' : '失败(被拦)'}`);
        check(relogin, { 'R-BLACK 拉黑后重新登录应被拦': (t) => !t });
        checkOneActivityPerDay(adminToken, acct, 'R-BLACK');
    });
}

function runHighestOnlyConcurrency3006(adminToken) {
    group('R-CONC-HIGHEST: 只能领最高档模式下并发领[1200,1200,600]，只应成功1个且是1200', () => {
        const acct = registerFresh('riskConcurrentHighestOnly', '只能领最高档并发账号');
        if (!acct || upgradeVip(acct, adminToken, 1) === null) return;
        const top = 1200;
        if (!recharge(acct, adminToken, top, 'R-CONC-HIGHEST')) return;
        const cur = waitForTodayRecharge(login(acct), top, 12, 5);
        if (!cur?.success || (cur.data?.todayRecharge || 0) < top) {
            logger.warn('[R-CONC-HIGHEST] 当日充值没到1200，跳过');
            return;
        }
        const tiers = cur.data.premiumTiers || [];
        const topTier = tiers.find((t) => t.minRecharge === top);
        const midTier = tiers.find((t) => t.minRecharge === 600);
        const before = ledgerIds(acct);
        const rs = claimWeeklyRewardConcurrent(login(acct), [
            { rewardSource: REWARD_SOURCE.PREMIUM, tierValue: top },
            { rewardSource: REWARD_SOURCE.PREMIUM, tierValue: top },
            { rewardSource: REWARD_SOURCE.PREMIUM, tierValue: 600 }
        ]);
        rs.forEach((r) => logger.info(`[R-CONC-HIGHEST] 并发领${r.tierValue}档: ${msgOf(r)}`));
        const ok = rs.filter((r) => r.success);
        check(ok, {
            'R-CONC-HIGHEST 并发领[1200,1200,600]只应成功1个': (o) => o.length === 1,
            'R-CONC-HIGHEST 成功的那个应是最高已达档1200': (o) => o.length === 1 && o[0].tierValue === top
        });
        checkLedger(acct, before, topTier?.rewardAmount, 'R-CONC-HIGHEST-1200档');
        const fresh = getNewFinancialEntries(login(acct), before, 1);
        check(fresh, { 'R-CONC-HIGHEST 不应出现600档的账变': (f) => !f.some((e) => Math.abs(Number(e.amount) - Number(midTier?.rewardAmount)) < 0.0001) });
        checkOneActivityPerDay(adminToken, acct, 'R-CONC-HIGHEST');
    });
}

export default function () {
    if (TENANT_ID !== '3004' && TENANT_ID !== '3006') {
        logger.error('[Risk] 只支持 -e TENANT_ID=3004 或 3006');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    if (TENANT_ID === '3004') {
        runConcurrency3004(adminToken);
        runGameScope3004(adminToken);
        runReverseSwitch3004(adminToken);
        // runBlacklist3004(adminToken); // 2026-12-03已废弃：见上方函数定义处注释，容易触发3004 IP自动风控，不要恢复
    } else {
        runHighestOnlyConcurrency3006(adminToken);
    }
}
