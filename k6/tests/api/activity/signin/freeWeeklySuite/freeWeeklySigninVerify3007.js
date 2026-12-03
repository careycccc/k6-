/**
 * freeWeeklySuite —— 3007商户(activityId=100018)缺口覆盖验证脚本。
 *
 * 100018覆盖的缺口维度（见 TESTCASES.md 六-6.3）：
 *   - resign.condition=3(免费补签，不需要任何充值/投注条件) —— E03
 *   - resign.maxTimes=1 —— 配合E03验证"次数用完即拒绝"，和E21(=7超范围应拒绝)的区别是：
 *     E21验证的是"保存时的范围校验"（已在createFreeWeekly3007.js创建阶段实测验证过，不重复）；
 *     本脚本验证的是"运行时次数用完后的拒绝"，两者是不同层面的校验，都要覆盖。
 *
 *   - SW-E24：maxTimes=1时同一时刻并发补签day1+day2(http.batch)，只应成功1个（账号role=resignRace）
 *
 * 前提：已跑过 `k6 run -e TENANT_ID=3007 seedAccounts.js`，state/accounts_3007.ndjson
 * 里存在 role=resignFreeNoCondition 的 success:true 记录。
 *
 * 今天(活动开启当天，周四)自动把周一~周三算作漏签(Q12已确认)，maxTimes=1意味着今天只能
 * 补签成功1次，第2次起无论哪天都应该被拒绝——这正是本脚本要验证的核心点。
 *
 * 运行：k6 run -e TENANT_ID=3007 freeWeeklySigninVerify3007.js   （只跑部分：-e ONLY=SW-E24）
 */

import { sleep, check } from 'k6';
import { group as k6Group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import {
    getWeeklyCheckInData,
    weeklyReSign,
    weeklyReSignConcurrent,
    getDailyCheckInUserList,
    runDailyRoutine,
    DAY_STATUS
} from './freeWeeklySigninApi.js';
import { getGapActivityConfig, getVipThresholdMapForTenant } from './freeWeeklySigninConfig.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { ensureVipLevel } from './vipProgressHelper.js';

export const options = {
    scenarios: {
        verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' }
    }
};

const TENANT_ID = '3007';

// -e ONLY=SW-E24 只跑名字以这些前缀开头的group，避免同日重跑别的group出现"次数已用完"假阴性
const ONLY_PREFIXES = (__ENV.ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
function group(name, fn) {
    if (ONLY_PREFIXES.length > 0 && !ONLY_PREFIXES.some((p) => name.startsWith(p))) return;
    return k6Group(name, fn);
}
const CFG = getGapActivityConfig(TENANT_ID);

let accounts = [];
try {
    accounts = open('./state/accounts_3007.ndjson')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
} catch (error) {
    logger.error(`[Verify3007] 读取state/accounts_3007.ndjson失败: ${error.message}——请先跑 k6 run -e TENANT_ID=3007 seedAccounts.js`);
}

function getAccount(role) {
    const found = accounts.find((a) => a.role === role && a.success);
    if (!found) {
        logger.error(`[Verify3007] 角色${role}在accounts_3007.ndjson里找不到成功记录，跳过相关用例`);
    }
    return found;
}

function freshToken(account) {
    const token = loginByPasswordRetry(account.account, account.password);
    if (!token) {
        logger.error(`[Verify3007] ${account.role}(${account.account})重登失败`);
    }
    return token;
}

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

export default function () {
    if (accounts.length === 0) {
        logger.error('[Verify3007] 没有可用账号数据，终止本轮验证');
        return;
    }

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error('[Verify3007] 集团后台登录失败，终止');
        return;
    }

    group('SW-E03: 补签-免费模式（100018 resign.condition=3），配合maxTimes=1验证次数用完即拒绝', () => {
        const account = getAccount('resignFreeNoCondition');
        if (!account) return;

        // seed阶段记录finalVipLevel=5(非新注册账号，无同步延迟顾虑)，这里仍重新核对一次保持一致性
        ensureVipLevel({
            userToken: loginByPasswordRetry(account.account, account.password),
            adminToken,
            userId: account.userId,
            tenantId: TENANT_ID,
            targetVipLevel: account.targetVipLevel,
            vipThresholdMap: getVipThresholdMapForTenant(TENANT_ID)
        });

        const token = freshToken(account);
        if (!token) return;

        const current = getWeeklyCheckInData(token);
        check(current, { 'SW-E03 查活动数据成功': (r) => r && r.success });
        if (!current.success) return;

        // 2026-12-03踩坑修正：这里必须在"本周没有漏签天可补"的提前return之前就调用——
        // E03只测补签通道，今天的正常签到+milestone/premium不依赖"本周还有没有漏签天"，
        // 放在后面(紧跟maxTimes断言)实测发现一旦missedDays为空就提前return，
        // runDailyRoutine永远执行不到，账号照样留下"今天没签、累计奖励没领"的半成品状态。
        runDailyRoutine(token, CFG.PREMIUM_CLAIM_RULE, 'SW-E03-resignFreeNoCondition');

        const resignCfg = CFG.RESIGN_CONFIG; // maxTimes=1, condition=3(免费)
        const missedDays = (current.data.days || [])
            .filter((d) => d.status === DAY_STATUS.MISSED_OR_NOT_MET && d.dayIndex < current.data.todayIndex)
            .map((d) => d.dayIndex);
        logger.info(
            `[SW-E03] todayIndex=${current.data.todayIndex}, 本周可补签漏签天=${JSON.stringify(missedDays)}, ` +
            `resign.remainTimes=${current.data.resign?.remainTimes}(配置maxTimes=${resignCfg.maxTimes})`
        );

        if (missedDays.length === 0) {
            logger.warn('[SW-E03] 本周没有漏签天可补，本用例今天跳过');
            return;
        }

        // 第1次补签：免费条件，不需要充值/投注，应该直接成功
        const [day1] = missedDays;
        const resign1 = weeklyReSign(token, day1);
        check(resign1, { [`SW-E03 免费补签day${day1}(不满足任何充值/投注条件)应该直接成功`]: (r) => r.success === true });
        logger.info(`[SW-E03] 第1次补签 day${day1}: success=${resign1.success}, rewardAmount=${resign1.data?.rewardAmount}, msg=${resign1.msg || resign1.raw?.msg}`);

        // 第2次补签：maxTimes=1已用完，哪怕还有漏签天、哪怕条件仍然是免费，这次也应该被拒绝——
        // 核心验证点是"次数耗尽"而不是"条件不满足"（condition=3本身永远满足，排除了条件维度的干扰）
        if (missedDays.length >= 2) {
            const day2 = missedDays[1];
            const resign2 = weeklyReSign(token, day2);
            check(resign2, { [`SW-E03 maxTimes=1已用完，第2次补签day${day2}应该被拒绝(次数耗尽，不是条件问题)`]: (r) => r.success === false });
            logger.info(`[SW-E03] 第2次补签 day${day2}(应被次数上限拒绝): success=${resign2.success}, msg=${resign2.msg || resign2.raw?.msg}`);
        } else {
            logger.warn('[SW-E03] 本周漏签天不足2天，"次数用完后第2次应被拒绝"这个验证点今天跑不完整，留到后续天数更多时再补');
        }

        verifyRecordTable(adminToken, account, 'SW-E03');
    });

    group('SW-E24: 并发补签竞态（maxTimes=1，同时补day1+day2，只应成功1个）', () => {
        const account = getAccount('resignRace');
        if (!account) return;
        const token = freshToken(account);
        if (!token) return;

        const before = getWeeklyCheckInData(token);
        check(before, { 'SW-E24 查活动数据成功': (r) => r && r.success });
        if (!before.success) return;
        const missed = (before.data.days || [])
            .filter((d) => d.status === DAY_STATUS.MISSED_OR_NOT_MET && d.dayIndex < before.data.todayIndex)
            .map((d) => d.dayIndex);
        const remainBefore = before.data.resign?.remainTimes;
        logger.info(`[SW-E24] 并发前: todayIndex=${before.data.todayIndex}, 漏签天=${JSON.stringify(missed)}, remainTimes=${remainBefore}`);
        if (!missed.includes(1) || !missed.includes(2) || remainBefore !== 1) {
            logger.warn('[SW-E24] 前提不满足(需要day1/day2都漏签且remainTimes=1)，这个账号已经被用过，需要换新账号，本用例跳过');
            return;
        }

        const results = weeklyReSignConcurrent(token, [1, 2]);
        for (const r of results) {
            logger.info(`[SW-E24] 并发补签day${r.dayIndex}: success=${r.success}, msgCode=${r.msgCode}, msg=${r.msg}`);
        }
        const successCount = results.filter((r) => r.success).length;
        check(successCount, { [`SW-E24 并发补签day1+day2只应成功1个(实际成功${successCount}个)`]: (n) => n === 1 });

        sleep(2);
        const after = getWeeklyCheckInData(freshToken(account) || token);
        if (after.success) {
            const resignedNow = (after.data.days || []).filter((d) => [1, 2].includes(d.dayIndex) && d.status === DAY_STATUS.SIGNED).length;
            logger.info(`[SW-E24] 并发后: remainTimes=${after.data.resign?.remainTimes}, day1/day2里已签${resignedNow}天`);
            check(after, {
                'SW-E24 并发后remainTimes应为0(不能被扣成负数)': (r) => r.data.resign?.remainTimes === 0,
                'SW-E24 并发后day1/day2里只应有1天变成已签': () => resignedNow === 1
            });
        }
        verifyRecordTable(adminToken, account, 'SW-E24');
    });

    logger.info('[Verify3007] ========== 3007商户(100018)缺口覆盖用例批执行完毕 ==========');
}
