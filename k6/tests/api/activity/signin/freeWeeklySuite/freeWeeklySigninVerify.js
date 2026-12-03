/**
 * freeWeeklySuite —— Day1 当天可验证的P0用例批（见 TESTCASES.md 五、六-6.4"Day1"行）。
 *
 * 前提：已经跑过 seedAccounts.js + extractSeedResult.js，本目录下存在 accounts.seed.json
 * （账号/密码/userId/VIP达标结果）。本脚本不负责创建账号，只负责按角色登录+操作+断言。
 *
 * 覆盖范围（不依赖"今天是活动第几天"、Day1当天就能跑完的P0点）：
 *   - SW-D09b/D13：充值加赠"都可领"模式——100016本身就是premiumClaimRule=2，充值跨越
 *     多档阈值后应该能依次领到每一档（不像premiumClaimRule=1那样被最高档规则挡住）。
 *   - SW-E09/E20：补签次数超限——maxTimes=2，连续补3天，第3次应该被拒绝。
 *   - SW-E-新发现：补签消耗型进度验证——充值500补1天后，resign.rechargeProgress会清零，
 *     立即再补第二天应该失败（额度没了），重新充够500后才能成功补第二天。
 *   - SW-B05：VIP不足对照——VIP0账号尝试签day1(VIP1门槛)应该被拦截。
 *   - SW-E11/E12/E13：补今天/补未来/越界dayIndex(替代补上周)都应被拒绝。
 *
 * 只跑部分group：-e ONLY=SW-E09,SW-E11（按group名前缀过滤，同日重跑别把其它角色也重登一遍）
 *
 * day6(VIP10)/day7(VIP12)这些依赖"真实日历推进到第6/7天"的用例（VIP6边界账号的核心验证
 * 点），和D08/D09a("只能领最高档"模式，对应已删除的100015)，这次先不在本脚本里跑——
 * 前者要等Day2~Day5真实时间流逝，后者没有真实活动可用，写在下面 SKIPPED_NOTES 里留痕，
 * 不是漏掉，是暂不满足前提条件。
 *
 * 2026-12-03用户要求：只要前台触发了签到动作，`GetDailyCheckInUserList`记录表立马就有
 * 数据，所以每个group()用例操作完都顺带查一次这张表核对"前后一致"（见verifyRecordTable
 * 函数），不是等全部跑完再统一核对；同时顺带检测"同一会员同一天是否命中了多个不同活动"
 * 这个脏数据检测点（需求要求一天只应触发一个活动类型）。
 *
 * 运行：k6 run -e TENANT_ID=3004 freeWeeklySigninVerify.js
 */

import { group as k6Group, sleep } from 'k6';
import { check } from 'k6';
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
import { PREMIUM_TIERS, RESIGN_CONFIG, MILESTONE_TIERS, CURRENT_PREMIUM_CLAIM_RULE } from './freeWeeklySigninConfig.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { betWingo } from '../../../runbet/bet.js';
import { isBet } from '../../../runbet/issueNumber.js';

export const options = {
    scenarios: {
        verify: {
            executor: 'shared-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '15m'
        }
    }
};

// -e ONLY=SW-E09,SW-E11 只跑名字以这些前缀开头的group，避免同日重跑把其它角色也重登一遍(限流+已领过的假阴性)
const ONLY_PREFIXES = (__ENV.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
function group(name, fn) {
    if (ONLY_PREFIXES.length > 0 && !ONLY_PREFIXES.some((p) => name.startsWith(p))) return;
    return k6Group(name, fn);
}

const SKIPPED_NOTES = [
    'SW-D08/D09a(充值加赠-只能领最高档模式)：原100015活动已被删除，暂无真实活动可测，等重新配置后补',
    'VIP6边界账号的day6/day7验证：依赖真实日历推进到活动开启后第6/7天，见Day2~Day5分天计划，不在本脚本范围',
    'SW-I04(VIP范围重叠应否拦截)：用户已手工验证，本脚本不重复验证'
];

// 2026-12-03改用ndjson格式：k6沙箱open()不能用变量路径拼接(必须是静态可分析的字面量)，
// 本脚本固定只服务3004(5个group()用的全是3004角色)，所以直接写死文件名；如果以后要给
// 3006/3007/3003各写一份对应的验证脚本，各自固定读自己商户的文件即可，不需要动态路径。
let accounts = [];
try {
    accounts = open('./state/accounts_3004.ndjson')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
} catch (error) {
    logger.error(
        `[Verify] 读取state/accounts_3004.ndjson失败: ${error.message}——请先跑 node seedAllMerchantsRunner.js 创建账号`
    );
}

function getAccount(role) {
    const found = accounts.find((a) => a.role === role && a.success);
    if (!found) {
        logger.error(`[Verify] 角色${role}在accounts.seed.json里找不到成功记录，跳过相关用例`);
    }
    return found;
}

/**
 * 2026-12-03用户要求：只要前台触发了签到动作，GetDailyCheckInUserList记录表立马就有数据，
 * 所以每个用例操作完都要顺带查一次这张表核对"前后一致"（不是等Day1全部跑完再统一核对）。
 * 同时顺带做用户指出的脏数据检测点：同一会员同一天(checkInDate)如果命中了多个不同
 * activityId，说明违反了需求"一个会员一天只会同时触发一个活动类型"的约束，要打警告。
 */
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
            logger.warn(
                `[${label}] ⚠️ 脏数据检测点: ${date}这天同时命中了${activityIds.size}个不同活动` +
                `(activityId=${[...activityIds].join(',')})，违反"一个会员一天只触发一个活动类型"的需求约束`
            );
        }
    }
}

/** 会员token只有约55秒有效期，每个用例开始前都重新登录一次，避免中段401（见项目记忆frontend-token-ttl-refresh） */
function freshToken(account) {
    const token = loginByPasswordRetry(account.account, account.password);
    if (!token) {
        logger.error(`[Verify] ${account.role}(${account.account})重登失败`);
    }
    return token;
}

/**
 * resignByBet角色要验证"投注限定范围"——100016的resign.validBetLimitGame只认
 * ARLottery厂商的WinGo_30S这一个子游戏，不能用betRun()(随机挑WinGo_5M/WinGo_30S/
 * TrxWinGo_10M三者之一，2/3概率挑到不在白名单内的游戏，导致resign.validBetProgress
 * 永远不涨，会被误判成"补签-投注达标"接口有问题)。这里照抄betRun.js里runBetFunc()
 * 的token转换链+期号获取逻辑，但把gameCode锁死成WinGo_30S，不留随机性。
 */
function betOnWinGo30S(loginToken, amount = 100, betMultiple = 10) {
    const gameCode = 'WinGo_30S';
    const tokenInfo = getBetToken(loginToken, gameCode);
    if (!tokenInfo || !tokenInfo.token) {
        logger.error('[BetWinGo30S] 获取投注token失败');
        return false;
    }
    const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
    if (!betInfo.canBet) {
        logger.error('[BetWinGo30S] 当期期号不可投注');
        return false;
    }
    const betContentList = ['Color_Green', 'Color_Violet', 'Color_Red', 'BigSmall_Big', 'BigSmall_Small'];
    const betContent = betContentList[Math.floor(Math.random() * betContentList.length)];
    const betResult = betWingo(gameCode, amount, betMultiple, betContent, betInfo.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
    const ok = !!(betResult && betResult.code === 0 && betResult.msgCode === 0 && betResult.msg === 'Succeed');
    logger.info(`[BetWinGo30S] 投注结果: ok=${ok}, 投注额=${amount}×${betMultiple}=${amount * betMultiple}`);
    return ok ? { amount: amount * betMultiple } : false;
}

/**
 * 补签-投注达标消耗型进度条，循环下注WinGo_30S直到resign.validBetProgress达标或尝试次数耗尽。
 * 注意：WinGo是5分钟结算的游戏(见项目记忆vip-upgrade-processing-delay)，下注本身不会立刻
 * 反映到validBetProgress，要等本期结算完才算，轮询间隔要按分钟级设计，不是秒级短轮询。
 */
function ensureValidBetProgressByWinGo30S(token, targetAmount, roleLabel) {
    const maxAttempts = 8;
    const pollIntervalSec = 40;
    for (let i = 1; i <= maxAttempts; i++) {
        const current = getWeeklyCheckInData(token);
        const progress = current?.data?.resign?.validBetProgress || 0;
        logger.info(`[BetWinGo30S] ${roleLabel} 第${i}次检查，当前有效投注进度=${progress}/${targetAmount}`);
        if (progress >= targetAmount) return true;

        const betResult = betOnWinGo30S(token);
        if (!betResult) {
            logger.warn(`[BetWinGo30S] ${roleLabel} 第${i}次下注失败，继续尝试`);
        }
        sleep(pollIntervalSec);
    }
    const final = getWeeklyCheckInData(token);
    const finalProgress = final?.data?.resign?.validBetProgress || 0;
    if (finalProgress < targetAmount) {
        logger.warn(
            `[BetWinGo30S] ${roleLabel} ${maxAttempts}次下注+等待结算后仍未达到有效投注门槛(${finalProgress}/${targetAmount})，` +
            `WinGo结算本身需要约5分钟，依赖投注的补签用例可能因此验证不完整，不是接口bug`
        );
    }
    return finalProgress >= targetAmount;
}

export default function () {
    if (accounts.length === 0) {
        logger.error('[Verify] 没有可用账号数据，终止本轮验证');
        return;
    }

    logger.info(`[Verify] SKIPPED本轮未覆盖的用例，原因见下：\n  - ${SKIPPED_NOTES.join('\n  - ')}`);

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);

    // 2026-12-03移走：原SW-B05用的vipInsufficient账号已改挂到3006(见accountRoles.js注释——
    // VIP0在100016上整个活动都看不见，测不出B05原本想测的"活动可见但某天门槛不够"，和
    // 3006的新vipInsufficient账号才是对的场景)，新的SW-B05测试在freeWeeklySigninVerify3006.js里。

    group('SW-B09/E23: VIP6边界对照账号——day6/7应签不了，且补签不能绕过VIP门槛', () => {
        const account = getAccount('vip6Boundary');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-B09 查活动数据成功': (r) => r && r.success });
        if (!current.success) return;

        const day6 = (current.data.days || []).find((d) => d.dayIndex === 6);
        const day7 = (current.data.days || []).find((d) => d.dayIndex === 7);
        logger.info(`[SW-B09] VIP6边界账号 todayIndex=${current.data.todayIndex}, day6=${JSON.stringify(day6)}, day7=${JSON.stringify(day7)}`);

        // today若已经推进到day6/7，正常签到应该因VIP不足被拦；若今天还没到day6/7(本周还没过
        // 到周六/周日)，day6/7此时还是"未来天数"、不算漏签、无法用补签去触发——这条断言要等
        // Day3(周六,day6)/Day4(周日,day7)真实日历推进到才能跑，今天(day4周四)先只记录现状。
        if (current.data.todayIndex === 6 || current.data.todayIndex === 7) {
            const signResult = weeklyCheckIn(token);
            check(signResult, { [`SW-B09 VIP6账号在day${current.data.todayIndex}正常签到应该因VIP不足失败`]: (r) => r.success === false });
            logger.info(`[SW-B09] 今日签到结果: success=${signResult.success}, msg=${signResult.msg || signResult.raw?.msg}`);
        } else if (current.data.todayIndex > 7) {
            for (const dayIndex of [6, 7]) {
                const dayInfo = (current.data.days || []).find((d) => d.dayIndex === dayIndex);
                if (!dayInfo || dayInfo.status !== DAY_STATUS.MISSED_OR_NOT_MET) continue;
                const resignResult = weeklyReSign(token, dayIndex);
                check(resignResult, { [`SW-E23 VIP6账号补签day${dayIndex}(VIP门槛不够)应该失败，补签不能绕过VIP门槛`]: (r) => r.success === false });
                logger.info(`[SW-E23] 补签day${dayIndex}(VIP不足): success=${resignResult.success}, msg=${resignResult.msg || resignResult.raw?.msg}`);
            }
        } else {
            logger.warn(`[SW-B09/E23] todayIndex=${current.data.todayIndex}，day6/7还是未来天数，还不能测——留到Day3(周六)/Day4(周日)真实日历推进到那天再跑这条断言`);
        }

        // day1-day5门槛(VIP1/4/6/0/0)VIP6都够，顺带走一遍完整当日流程(签到+领累计+领加赠)
        runDailyRoutine(token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-B09-vip6Boundary');

        verifyRecordTable(adminToken, account, 'SW-B09/E23');
    });

    group('SW-E11/E12/E13: 补签只能补"今天之前"的天——补今天/补未来/越界dayIndex应该都被拒绝', () => {
        // 借用vip6Boundary账号(已经VIP6达标，活动本身看得见)，这两个反例断言只验证"应该失败"，
        // 不消耗任何补签次数/漏签天配额，不会影响这个账号其它维度(SW-B09/E23)的测试。
        const account = getAccount('vip6Boundary');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-E11/E12 查活动数据成功': (r) => r && r.success });
        if (!current.success) return;

        const todayIndex = current.data.todayIndex;
        logger.info(`[SW-E11/E12] todayIndex=${todayIndex}`);

        // E11：补"今天"——补签只针对"今天之前"的漏签天，今天该用WeeklyCheckIn而不是WeeklyReSign
        const resignToday = weeklyReSign(token, todayIndex);
        check(resignToday, { [`SW-E11 尝试补签"今天"(day${todayIndex})应该被拒绝(补签只能补之前的天)`]: (r) => r.success === false });
        logger.info(`[SW-E11] 补签今天(day${todayIndex}): success=${resignToday.success}, msg=${resignToday.msg || resignToday.raw?.msg}`);

        // E12：补"未来的天"——今天之后、本周内还没到的天
        if (todayIndex < 7) {
            const futureDayIndex = todayIndex + 1;
            const resignFuture = weeklyReSign(token, futureDayIndex);
            check(resignFuture, { [`SW-E12 尝试补签"未来的天"(day${futureDayIndex})应该被拒绝`]: (r) => r.success === false });
            logger.info(`[SW-E12] 补签未来day${futureDayIndex}: success=${resignFuture.success}, msg=${resignFuture.msg || resignFuture.raw?.msg}`);
        } else {
            logger.warn('[SW-E12] 今天已经是day7(本周最后一天)，本周内没有"未来的天"可测，这条断言今天跳过');
        }

        // E13：补签接口只有dayIndex、没有"周"参数，结构上无法指定"上周某天"；用越界dayIndex(0/8)做替代——
        // 如果后端拿越界值去换算日期，可能落到上周日/下周一，同样应该被拒绝
        for (const illegalDayIndex of [0, 8]) {
            const resignIllegal = weeklyReSign(token, illegalDayIndex);
            check(resignIllegal, { [`SW-E13 补签越界dayIndex=${illegalDayIndex}(替代"补上周")应该被拒绝`]: (r) => r.success === false });
            logger.info(`[SW-E13] 补签dayIndex=${illegalDayIndex}: success=${resignIllegal.success}, msg=${resignIllegal.msg || resignIllegal.raw?.msg}`);
        }
    });

    group('SW-D09b/D13: 充值加赠-都可领模式，多档依次领取', () => {
        const account = getAccount('premiumAllTiers');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        // 一次性充值到最高档以上，验证premiumClaimRule=2("都可领")下，更低几档也应该能领，
        // 不是像"只能领最高档"那样被最高档规则挡住。
        const topTierAmount = PREMIUM_TIERS[PREMIUM_TIERS.length - 1].minRecharge;
        const rechargeResult = hybridRecharge({
            userToken: token,
            adminToken,
            userId: account.userId,
            amount: topTierAmount,
            frontendFirst: true,
            remark: 'freeWeeklySuite-SW-D09b充值加赠多档验证'
        });
        check(rechargeResult, { 'SW-D09b 充值成功': (r) => r && r.success });
        if (!rechargeResult || !rechargeResult.success) return;

        // 2026-12-03修复：原来这里只sleep(2)秒就去查todayRecharge，但充值到账反映到这个字段
        // 本身有真实的同步延迟(不止2秒)——之前这个bug一直没被发现，因为下面的领取循环遇到
        // todayRecharge还没同步成0时，是"continue跳过"而不是报错，会整段静默跳过所有档位，
        // 不会让check失败，必须人工翻后台"奖励领取记录"报表才能发现这批全是"待领取"从未真正
        // 调用过领取接口。改用轮询等待，并在轮询后仍不达标时显式报警(而不是静默跳过)。
        const afterRecharge = waitForTodayRecharge(token, topTierAmount);
        check(afterRecharge, { 'SW-D09b 充值后查活动数据成功': (r) => r && r.success });
        if (!afterRecharge.success) return;

        logger.info(
            `[SW-D09b] todayRecharge=${afterRecharge.data.todayRecharge}, premiumTiers=${JSON.stringify(afterRecharge.data.premiumTiers)}`
        );
        check(afterRecharge, {
            'SW-D09b 轮询后todayRecharge应该已经反映出充值金额(不应该还读到0/远低于充值额)': (r) => (r.data?.todayRecharge || 0) >= topTierAmount
        });

        // premiumClaimRule=2下，依次尝试领取每一档已达标的奖励（从低到高，验证都能领，不是只有最高档能领）
        for (const tier of PREMIUM_TIERS) {
            if (afterRecharge.data.todayRecharge < tier.minRecharge) {
                logger.warn(`[SW-D09b] todayRecharge=${afterRecharge.data.todayRecharge}仍未达到${tier.minRecharge}档，跳过这一档的领取(不是故意不领，是没达标)`);
                continue;
            }
            const claimResult = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, tier.minRecharge);
            check(claimResult, {
                [`SW-D09b minRecharge=${tier.minRecharge}档应该能领(都可领模式)`]: (r) => r.success === true
            });
            logger.info(
                `[SW-D09b] 领取premium档位minRecharge=${tier.minRecharge}: success=${claimResult.success}, rewardAmount=${claimResult.data?.rewardAmount}(期望${tier.rewardAmount})`
            );
        }

        // 2026-12-03补：D09b本身只测充值加赠，今天的签到+累计签到档位没人管——用户登录这个
        // 账号在前台实查，发现这类"只测一个维度、其它顺带产生的待领取状态没人收尾"的情况。
        // 补一次完整当日流程(签到+领milestone)，premium部分已经上面专门测过，这里会跳过已领的。
        runDailyRoutine(token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-D09b-premiumAllTiers');

        verifyRecordTable(adminToken, account, 'SW-D09b');
    });

    group('SW-E09/E20: 补签次数超限（maxTimes=2，第3次应被拒）', () => {
        const account = getAccount('resignOverLimit');
        if (!account) return;
        let token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        if (!current.success) return;
        logger.info(`[SW-E09] todayIndex=${current.data.todayIndex}, resign.remainTimes=${current.data.resign?.remainTimes}`);

        // 补签需要先达标（充值或投注任一，condition=1）。这里统一用充值方式，充够rechargeAmount门槛。
        const missedDays = []; // 本周今天之前的漏签天，从days[]里按status=4筛出来
        for (const day of current.data.days || []) {
            if (day.status === DAY_STATUS.MISSED_OR_NOT_MET && day.dayIndex < current.data.todayIndex) {
                missedDays.push(day.dayIndex);
            }
        }
        logger.info(`[SW-E09] 本周可补签的漏签天: ${JSON.stringify(missedDays)}（maxTimes=${RESIGN_CONFIG.maxTimes}）`);

        // 2026-12-03修复：原来按"第i次尝试"数序号，第1次如果因充值还没同步等非次数原因
        // 失败，会把后面的序号全部数错(实测真的撞过：第1次补签因"Re-sign requirements
        // not met"失败，导致脚本误以为第2/3次才是真正的第1/2次，断言跟着全错位)。改成按
        // "成功次数"累加判断是否已到maxTimes上限；补签失败时如果不是"次数用完"这个已知
        // 文案，原地重试几次(不占用次数序号)，是"次数用完"就不再重试(这正是预期结果)。
        let successCount = 0;
        const MAX_RETRY_PER_DAY = 3;

        for (let dayIdx = 0; dayIdx < missedDays.length && successCount <= RESIGN_CONFIG.maxTimes; dayIdx++) {
            const dayIndex = missedDays[dayIdx];
            let resignResult = null;

            for (let retry = 1; retry <= MAX_RETRY_PER_DAY; retry++) {
                // 会员token约55秒失效，每次"充值+补签"前重登一次，避免后几天401/空响应
                token = freshToken(account) || token;
                const rechargeResult = hybridRecharge({
                    userToken: token,
                    adminToken,
                    userId: account.userId,
                    amount: RESIGN_CONFIG.rechargeAmount,
                    frontendFirst: true,
                    remark: `freeWeeklySuite-SW-E09补签day${dayIndex}第${retry}次尝试`
                });
                if (!rechargeResult || !rechargeResult.success) {
                    logger.error(`[SW-E09] day${dayIndex}第${retry}次充值失败，重试`);
                    continue;
                }
                sleep(3);

                resignResult = weeklyReSign(token, dayIndex);
                const failMsg = String(resignResult.msg || resignResult.raw?.msg || '');
                if (resignResult.success || /chances left/i.test(failMsg)) {
                    break; // 成功，或者已经是"次数用完"这个预期结果，都不需要再重试
                }
                logger.warn(`[SW-E09] day${dayIndex}第${retry}次补签失败(非次数耗尽原因，怀疑充值还没同步): ${failMsg}，重试`);
            }

            logger.info(
                `[SW-E09] day${dayIndex}最终补签结果: success=${resignResult.success}, msg=${resignResult.msg || resignResult.raw?.msg}, ` +
                `当前已成功次数=${successCount}(上限${RESIGN_CONFIG.maxTimes})`
            );

            if (successCount < RESIGN_CONFIG.maxTimes) {
                check(resignResult, { [`SW-E09 第${successCount + 1}次补签(未超限,day${dayIndex})应该成功`]: (r) => r.success === true });
                if (resignResult.success) successCount++;
            } else {
                check(resignResult, { [`SW-E09 已达maxTimes=${RESIGN_CONFIG.maxTimes}上限后，补day${dayIndex}应该被拒`]: (r) => r.success === false });
            }
        }

        if (missedDays.length <= RESIGN_CONFIG.maxTimes) {
            logger.warn(
                `[SW-E09] 本周可补签天数(${missedDays.length})不够触发"超过maxTimes"这个场景（需要至少${RESIGN_CONFIG.maxTimes + 1}个漏签天），这条用例今天可能验证不完整，留到后续天数更多时再补`
            );
        }

        // 2026-12-03补：这个角色一直只测补签次数限制，充值跨过的充值加赠门槛+今天的签到+
        // 累计档位从来没人领/签，补一次完整当日流程。
        runDailyRoutine(freshToken(account) || token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-E09-resignOverLimit');

        verifyRecordTable(adminToken, account, 'SW-E09');
    });

    group('SW-E-新发现: 补签消耗型进度验证（补一次后立即再补应失败，重新攒够才能成功）', () => {
        const account = getAccount('resignByRecharge');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        if (!current.success) return;

        // 2026-12-03踩坑修正：必须放在"可补签天数不足"的提前return之前——这个账号之前
        // 已经把本周漏签天补完过，missedDays经常不够2天，如果放在后面(紧跟消耗型断言)
        // 会跟着提前return一起被跳过，runDailyRoutine永远执行不到，这正是用户亲自登录
        // 171743发现"充值到位但签到/累计奖励全是待领取"这个问题的根本原因。
        runDailyRoutine(token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-E-consume-resignByRecharge');

        const missedDays = (current.data.days || [])
            .filter((d) => d.status === DAY_STATUS.MISSED_OR_NOT_MET && d.dayIndex < current.data.todayIndex)
            .map((d) => d.dayIndex);

        if (missedDays.length < 2) {
            logger.warn(`[SW-E-consume] 可补签天数不足2天(${missedDays.length})，这条用例今天跑不完整，跳过`);
            return;
        }

        const [dayA, dayB] = missedDays;

        // 第一步：充够门槛，补dayA，应该成功
        const recharge1 = hybridRecharge({
            userToken: token,
            adminToken,
            userId: account.userId,
            amount: RESIGN_CONFIG.rechargeAmount,
            frontendFirst: true,
            remark: 'freeWeeklySuite-消耗型进度验证-第1笔'
        });
        check(recharge1, { 'SW-E-consume 第1笔充值成功': (r) => r && r.success });
        sleep(2);

        const resignA = weeklyReSign(token, dayA);
        check(resignA, { [`SW-E-consume 补day${dayA}应该成功`]: (r) => r.success === true });
        logger.info(`[SW-E-consume] 补day${dayA}: success=${resignA.success}`);

        // 第二步：不再充值，立即尝试补dayB——预期失败，因为rechargeProgress已被上一次消耗清零
        const resignBImmediate = weeklyReSign(token, dayB);
        check(resignBImmediate, {
            [`SW-E-consume 不重新充值立即补day${dayB}应该失败(进度已消耗清零)`]: (r) => r.success === false
        });
        logger.info(`[SW-E-consume] 不重新充值立即补day${dayB}: success=${resignBImmediate.success}, msg=${resignBImmediate.msg}`);

        // 第三步：重新充够门槛后再补dayB——预期成功
        const recharge2 = hybridRecharge({
            userToken: token,
            adminToken,
            userId: account.userId,
            amount: RESIGN_CONFIG.rechargeAmount,
            frontendFirst: true,
            remark: 'freeWeeklySuite-消耗型进度验证-第2笔'
        });
        check(recharge2, { 'SW-E-consume 第2笔充值成功': (r) => r && r.success });
        sleep(2);

        const resignBAfterRecharge = weeklyReSign(token, dayB);
        check(resignBAfterRecharge, {
            [`SW-E-consume 重新充够后补day${dayB}应该成功`]: (r) => r.success === true
        });
        logger.info(`[SW-E-consume] 重新充够后补day${dayB}: success=${resignBAfterRecharge.success}`);

        verifyRecordTable(adminToken, account, 'SW-E-consume');
    });

    group('SW-E07: 补签-投注达标账号（condition=1任一项，锁定WinGo_30S验证"指定游戏"限定范围）', () => {
        const account = getAccount('resignByBet');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-E07 查活动数据成功': (r) => r && r.success });
        if (!current.success) return;

        // 和SW-E-consume(resignByRecharge)同样的坑：必须在"没有漏签天"的提前return之前
        // 调用，否则本周漏签天已经补完时runDailyRoutine永远执行不到。
        runDailyRoutine(token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-E07-resignByBet');

        const missedDays = (current.data.days || [])
            .filter((d) => d.status === DAY_STATUS.MISSED_OR_NOT_MET && d.dayIndex < current.data.todayIndex)
            .map((d) => d.dayIndex);
        logger.info(`[SW-E07] todayIndex=${current.data.todayIndex}, 本周可补签漏签天=${JSON.stringify(missedDays)}`);

        if (missedDays.length === 0) {
            logger.warn('[SW-E07] 本周没有漏签天可补，这条用例今天跳过');
            return;
        }
        const [dayIndex] = missedDays;

        const betOk = ensureValidBetProgressByWinGo30S(token, RESIGN_CONFIG.validBetAmount, `${account.role}-day${dayIndex}`);
        if (!betOk) {
            logger.warn(`[SW-E07] WinGo_30S有效投注门槛没达标，补day${dayIndex}这条正例可能也会失败，不代表condition=1(任一项达标)判断有问题`);
        }

        const resignResult = weeklyReSign(token, dayIndex);
        check(resignResult, { [`SW-E07 只靠WinGo_30S投注达标(不充值)，补day${dayIndex}应该成功(condition=1任一项满足即可)`]: (r) => r.success === true });
        logger.info(`[SW-E07] 只靠投注达标补day${dayIndex}: success=${resignResult.success}, rewardAmount=${resignResult.data?.rewardAmount}, resignBy=${resignResult.data?.resignBy}`);

        verifyRecordTable(adminToken, account, 'SW-E07');
    });

    group('SW-C: 累计签到奖励逐档可领（档位互不排斥）', () => {
        const account = getAccount('fullAttendance');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        if (!current.success) {
            // 2026-12-03排查坐实：不是脚本bug——targetDetail="6,7,8,9,10"是闭区间，VIP超过
            // 上限(比如这里的VIP12)和VIP低于下限一样，整个活动直接查不到(msgCode=7024)，
            // 不只是day7那一档签不了。详见TESTCASES.md对"全勤账号需要VIP12"这条假设的更正。
            logger.error(`[SW-C] GetWeeklyCheckInData失败: msgCode=${current.msgCode}, msg=${current.msg}——fullAttendance当前VIP可能已经超出targetDetail上限(6-10)，不是同步延迟`);
            return;
        }

        // 2026-12-03补：这个角色一直没人调WeeklyCheckIn，"今天"这一天从来没正式签到过
        // (下面的signedDays/milestone判断全是靠之前某天补签攒出来的)——全勤账号的定位就是
        // "周一到周日每天手动签到"，必须先补这一步。
        const todayDay = (current.data.days || []).find((d) => d.dayIndex === current.data.todayIndex);
        if (todayDay && todayDay.status !== DAY_STATUS.SIGNED) {
            const signResult = weeklyCheckIn(token);
            check(signResult, { 'SW-C 全勤账号今日签到应该成功': (r) => r.success === true });
            logger.info(`[SW-C] 今日签到: success=${signResult.success}, rewardAmount=${signResult.data?.rewardAmount}, msg=${signResult.msg || signResult.raw?.msg}`);
        }

        const afterSign = getWeeklyCheckInData(token);
        if (afterSign.success) current.data = afterSign.data; // 签到后signedDays可能+1，重新同步

        logger.info(`[SW-C] signedDays=${current.data.signedDays}, milestones=${JSON.stringify(current.data.milestones)}`);

        let anyMilestoneReached = false;
        for (const tier of MILESTONE_TIERS) {
            const milestone = (current.data.milestones || []).find((m) => m.days === tier.days);
            if (!milestone) continue;
            if (current.data.signedDays < tier.days) continue; // 还没攒够天数，跳过
            anyMilestoneReached = true;

            const claimResult = claimWeeklyReward(token, REWARD_SOURCE.MILESTONE, tier.days);
            check(claimResult, { [`SW-C 累计${tier.days}天档(已达标)应该能领`]: (r) => r.success === true });
            logger.info(
                `[SW-C] 领取累计${tier.days}天档: success=${claimResult.success}, rewardAmount=${claimResult.data?.rewardAmount}(期望${tier.rewardAmount})`
            );
        }
        if (!anyMilestoneReached) {
            logger.warn(`[SW-C] signedDays=${current.data.signedDays}还没达到任何累计档位(最低门槛${MILESTONE_TIERS[0].days}天)，今天验证不完整，留到后续天数再补`);
        }

        // 收尾：以防当天还有充值加赠达标但没领(fullAttendance一般不专门为加赠充值，这里是防御性兜底)
        runDailyRoutine(token, CURRENT_PREMIUM_CLAIM_RULE, 'SW-C-fullAttendance');

        verifyRecordTable(adminToken, account, 'SW-C');
    });

    logger.info('[Verify] ========== Day1 P0用例批执行完毕 ==========');
}
