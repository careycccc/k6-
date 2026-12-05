/**
 * freeWeeklySuite —— 2026-12-05(周六)复测12-04遗留的3个独立待办中的前两个：
 *   1. 171776(开发称已修复后复测账号)的7024今天是否恢复正常(还是继续卡住)。
 *   2. 171770(T-ROUTE-03补签bug账号)/171775(全路径探测第2次)这两个VIP6账号，今天实际
 *      归属哪个活动(查记录表activityId)，以及对照账号171769(VIP0,一直没升级)是否依然
 *      维持老活动100013，没被误路由到新活动。
 *
 * (第3个待办——171751的STAGE=tomorrow——复用已有的vipDowngradeCrossDayProbe.js，不在本脚本内)
 *
 * 用法：k6 run -e TENANT_ID=3004 dec05RecheckYesterdayAccounts.js
 */

import { check, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { getWeeklyCheckInData, weeklyCheckIn, getDailyCheckInUserList } from './freeWeeklySigninApi.js';
import { getUserVipInfo } from './vipProgressHelper.js';

export const options = {
    scenarios: { recheck: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' } }
};

const TENANT_ID = '3004';

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

// init阶段读取两个state文件(k6限制，open()不能放进函数体内)
let sameDayAccounts = [];
try {
    sameDayAccounts = open('./state/sameDayBugFullProbe.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
} catch (error) {
    // 文件应该存在，读不到就是真的有问题
}
let typeRoutingRetestAccounts = [];
try {
    typeRoutingRetestAccounts = open('./state/typeRouting_3004_retest.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
} catch (error) {
    // 同上
}

function checkRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表: userId=${userId} 共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} receiveAmount=${r.receiveAmount} checkInDate=${r.checkInDate}`);
    }
    const todayRecords = list.filter((r) => r.checkInDate === '2026-12-05');
    const todayActivityIds = [...new Set(todayRecords.map((r) => r.activityId))];
    logger.info(`[${label}] 今天(2026-12-05)命中的活动: ${JSON.stringify(todayActivityIds)}`);
    return { list, todayActivityIds };
}

function recheckAccount(acct, label, expectNewTypeVisible) {
    const token = loginByPasswordRetry(acct.account, acct.password);
    if (!token) {
        logger.error(`[${label}] 登录失败`);
        return;
    }
    const vip = getUserVipInfo(token);
    logger.info(`[${label}] userId=${acct.userId} 当前VIP=${vip?.level} 累计充值=${vip?.recharges}`);

    const data = getWeeklyCheckInData(token);
    logger.info(`[${label}] 查新类型100016 GetWeeklyCheckInData: ${msgOf(data)}, todayIndex=${data.data?.todayIndex}`);
    check(data, { [`${label} 新类型100016今天查询是否恢复正常=${expectNewTypeVisible}`]: (r) => r.success === expectNewTypeVisible });

    checkRecordTable(adminToken, acct.userId, label);
}

let adminToken = null;

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[Dec05Recheck] 必须 -e TENANT_ID=3004 运行');
        return;
    }
    adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    group('待办1：171776(开发称已修复后复测)今天7024是否恢复正常', () => {
        const acct = sameDayAccounts.find((a) => a.userId === 171776);
        if (!acct) {
            logger.error('[Dec05Recheck] 找不到171776账号信息');
            return;
        }
        recheckAccount(acct, '171776复测', true);
    });

    group('待办2a：171770(T-ROUTE-03补签bug账号)今天归属哪个活动', () => {
        const acct = typeRoutingRetestAccounts.find((a) => a.userId === 171770);
        if (!acct) {
            logger.error('[Dec05Recheck] 找不到171770账号信息');
            return;
        }
        recheckAccount(acct, '171770归属', true);
    });

    group('待办2b：171775(全路径探测第2次)今天归属哪个活动', () => {
        const acct = sameDayAccounts.find((a) => a.userId === 171775);
        if (!acct) {
            logger.error('[Dec05Recheck] 找不到171775账号信息');
            return;
        }
        recheckAccount(acct, '171775归属', true);
    });

    group('待办2c(对照)：171769(VIP0对照，一直没升级)今天应该依然维持老活动100013', () => {
        const acct = typeRoutingRetestAccounts.find((a) => a.userId === 171769);
        if (!acct) {
            logger.error('[Dec05Recheck] 找不到171769账号信息');
            return;
        }
        recheckAccount(acct, '171769对照', false);
    });
}
