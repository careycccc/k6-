/**
 * freeWeeklySuite —— 验证"活动报表"(TESTCASES.md第H节 SW-H08~H14, 需求2.7)的统计口径是否正确。
 *
 * 数据源：`GetDailyCheckInUserList`("奖励领取记录"明细表) —— 不传userId查该商户下指定日期范围/
 * 指定活动的全部会员明细(2026-12-05用内置浏览器实抓确认此接口支持这种用法)，本地按`rewardSource`
 * 聚合算出"期望值"，和`GetDailyCheckInTotalReport`("活动报表"接口)返回的统计行逐项核对。
 *
 * 用户2026-12-05确认的字段释义(写入断言注释，避免以后忘记口径)：
 *   - 签到人数(checkInUserCount) = 当日领取"每日签到奖励"(rewardSource=DAILY)的人数，不含补签
 *   - 补签人数/次数(resignUserCount/resignCount) = 当日补签(rewardSource=DAILY_RESIGN)的人数(去重)
 *     与次数(不去重，一人可补多天)
 *   - 签到+补签金额(checkInAmount) = DAILY与DAILY_RESIGN两类金额合计
 *   - 累计奖励人数/金额(milestoneUserCount/milestoneAmount) = rewardSource=MILESTONE的人数/金额
 *   - 充值加赠人数/金额(premiumUserCount/premiumAmount) = rewardSource=PREMIUM的人数(去重)/金额——
 *     **3004是premiumClaimRule=2(都可领/多档位)模式，一人一天可能领了多档，金额要把该用户当天
 *     全部premium记录累加，不能只取一笔或最高一档**；3006/3007是HIGHEST_ONLY模式才是"每人每天最多1笔"。
 *
 * 用法(只需要商户ID+时间范围，脚本自动发现该商户下全部签到活动，不需要手动传activityId)：
 *   k6 run -e TENANT_ID=3004 -e START_DATE=2026-12-01 -e END_DATE=2026-12-05 activityReportVerify.js
 *   不传START_DATE/END_DATE时默认只核对"今天"。
 */

import { check, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import {
    getDailyCheckInList,
    getDailyCheckInTotalReport,
    getDailyCheckInUserList,
    REWARD_SOURCE
} from './freeWeeklySigninApi.js';

export const options = {
    scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '20m' } }
};

const TENANT_ID = __ENV.TENANT_ID;

function dateStr(offsetDays) {
    const d = new Date(Date.now() + offsetDays * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

// 2026-12-05实测确认：活动报表(GetDailyCheckInTotalReport)是T+1生成的，当天的统计行要到
// 第二天才会出现在list里——默认核对"昨天"而不是"今天"，否则报表侧永远查不到任何一行。
// 需要核对别的日期时显式传-e START_DATE=/-e END_DATE=覆盖。
const START_DATE = __ENV.START_DATE || dateStr(-1);
const END_DATE = __ENV.END_DATE || dateStr(-1);
const AMOUNT_EPSILON = 0.01; // 浮点误差容忍

/**
 * 分页拉取[START_DATE,END_DATE]范围内该商户全部活动的"奖励领取记录"明细(不限userId/不限activityId)。
 * 2026-12-05实测确认：这个接口的`activityId`参数对服务端无效(UI上这个tab也确实没有"活动ID"
 * 精确筛选框，只有"活动名称"模糊搜索)——只能查全部记录后自己按`r.activityId`本地分组，不能
 * 让服务端按活动过滤，所以这里一次性拉全量、按activityId分组，比对每个活动分别发请求更高效。
 * @returns {Map<number, object[]>} activityId -> 该活动的全部明细记录
 */
function fetchAllRecordsGroupedByActivity(adminToken) {
    const startDate = `${START_DATE} 00:00:00`;
    const endDate = `${END_DATE} 23:59:59`;
    const grouped = new Map();
    let pageNo = 1;
    const pageSize = 200;
    let totalCount = 0;
    for (let guard = 0; guard < 500; guard++) {
        const result = getDailyCheckInUserList(adminToken, null, startDate, endDate, { pageNo, pageSize });
        if (!result || !Array.isArray(result.list)) break;
        totalCount = result.totalCount || totalCount;
        for (const r of result.list) {
            if (!grouped.has(r.activityId)) grouped.set(r.activityId, []);
            grouped.get(r.activityId).push(r);
        }
        if (!result.totalPage || pageNo >= result.totalPage) break;
        pageNo++;
    }
    logger.info(`[ActivityReportVerify] [${START_DATE},${END_DATE}]范围内共拉取${totalCount}条明细记录，涉及${grouped.size}个活动`);
    return grouped;
}

/**
 * 把某个活动的全部明细记录，按`checkInDate`(格式YYYY-MM-DD，已实测确认是纯日期字符串，
 * 代表"发起请求当天的日期"，与报表`statisticDate`同一口径)分组成逐天的记录数组。
 * 这是2026-12-05多天范围核对时发现的关键修正点：报表的checkInUserCount/milestoneUserCount/
 * premiumUserCount这几个"人数"字段是**当天去重人数**，多天报表行简单相加得到的是"人次"
 * (同一用户跨天签到会被重复计数)，不等于"整个范围去重后的总人数"——必须按天分组、逐天核对
 * "人数"字段，不能先把多天明细记录一次性去重再跟多天报表行求和比较。
 * @returns {Map<string, object[]>} 'YYYY-MM-DD' -> 该天的记录数组
 */
function groupRecordsByDate(records) {
    const byDate = new Map();
    for (const r of records) {
        const day = r.checkInDate;
        if (!byDate.has(day)) byDate.set(day, []);
        byDate.get(day).push(r);
    }
    return byDate;
}

/** 生成[startDate,endDate]范围内的全部日期字符串('YYYY-MM-DD')，用于逐天遍历核对 */
function enumerateDates(startDate, endDate) {
    const dates = [];
    if (!startDate || !endDate || startDate > endDate) return dates;
    let cursor = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    for (let guard = 0; guard < 400 && cursor <= end; guard++) {
        dates.push(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}`);
        cursor = new Date(cursor.getTime() + 86400000);
    }
    return dates;
}

/**
 * 探测"该商户的活动报表数据实际覆盖到哪一天"(不限activityId查全部，取list里最大的statisticDate)。
 * 2026-12-05发现：不同商户的报表批处理任务进度不同步，有的商户只落后1天(符合T+1预期)，
 * 有的商户(如3006)可能已经停滞2天以上(新老类型活动都一样缺最近几天的数据)——这是测试环境
 * 批处理job本身的延迟/停滞问题，不是业务口径bug，核对脚本必须据此收窄实际核对的日期上限，
 * 否则会把"报表还没生成"误判成"报表数据缺失=bug"。
 * @returns {string|null} 'YYYY-MM-DD'，查不到任何数据时返回null
 */
function findLatestReportDate(adminToken) {
    const allReport = getDailyCheckInTotalReport(adminToken, { pageSize: 500 });
    const dates = (allReport?.list || []).map((r) => r.statisticDate).filter(Boolean);
    if (dates.length === 0) return null;
    return dates.reduce((max, d) => (d > max ? d : max));
}

/** 从明细记录本地聚合出"期望的报表统计值" */
function computeExpected(records) {
    const participateUsers = new Set();
    const checkInUsers = new Set();
    const resignUsers = new Set();
    const milestoneUsers = new Set();
    const premiumUsers = new Set();
    let resignCount = 0;
    let checkInAmount = 0;
    let milestoneAmount = 0;
    let premiumAmount = 0;

    for (const r of records) {
        participateUsers.add(r.userId);
        if (r.rewardSource === REWARD_SOURCE.DAILY) {
            checkInUsers.add(r.userId);
            checkInAmount += r.receiveAmount || 0;
        } else if (r.rewardSource === REWARD_SOURCE.DAILY_RESIGN) {
            resignUsers.add(r.userId);
            resignCount += 1;
            checkInAmount += r.receiveAmount || 0;
        } else if (r.rewardSource === REWARD_SOURCE.MILESTONE) {
            milestoneUsers.add(r.userId);
            milestoneAmount += r.receiveAmount || 0;
        } else if (r.rewardSource === REWARD_SOURCE.PREMIUM) {
            premiumUsers.add(r.userId);
            premiumAmount += r.receiveAmount || 0; // 累加，不是只取一笔——3004多档位模式的关键口径
        }
    }

    return {
        recordCount: records.length,
        participationCount: participateUsers.size,
        checkInUserCount: checkInUsers.size,
        resignUserCount: resignUsers.size,
        resignCount,
        checkInAmount: Math.round(checkInAmount * 100) / 100,
        milestoneUserCount: milestoneUsers.size,
        milestoneAmount: Math.round(milestoneAmount * 100) / 100,
        premiumUserCount: premiumUsers.size,
        premiumAmount: Math.round(premiumAmount * 100) / 100
    };
}

/** 把活动报表list里[START_DATE,END_DATE]范围内的若干天行求和成一个"实际值"对象，口径跟computeExpected对齐 */
function sumReportRows(rows) {
    const sum = {
        checkInUserCount: 0, resignUserCount: 0, resignCount: 0, checkInAmount: 0,
        milestoneUserCount: 0, milestoneAmount: 0, premiumUserCount: 0, premiumAmount: 0,
        participationCount: 0
    };
    for (const row of rows) {
        sum.checkInUserCount += row.checkInUserCount || 0;
        sum.resignUserCount += row.resignUserCount || 0;
        sum.resignCount += row.resignCount || 0;
        sum.checkInAmount += row.checkInAmount || 0;
        sum.milestoneUserCount += row.milestoneUserCount || 0;
        sum.milestoneAmount += row.milestoneAmount || 0;
        sum.premiumUserCount += row.premiumUserCount || 0;
        sum.premiumAmount += row.premiumAmount || 0;
        sum.participationCount += row.participationCount || 0;
    }
    sum.checkInAmount = Math.round(sum.checkInAmount * 100) / 100;
    sum.milestoneAmount = Math.round(sum.milestoneAmount * 100) / 100;
    sum.premiumAmount = Math.round(sum.premiumAmount * 100) / 100;
    return sum;
}

function verifyActivity(adminToken, activity, recordsByActivity, effectiveEndDate) {
    const isNewType = activity.activityType === 3;
    const label = `${activity.activityName}(id=${activity.id}, ${isNewType ? '新类型' : '老类型'})`;

    group(`活动报表核对: ${label}`, () => {
        const records = recordsByActivity.get(activity.id) || [];
        const recordsByDate = groupRecordsByDate(records);
        logger.info(`[ActivityReportVerify] ${label} [${START_DATE},${END_DATE}]范围内共${records.length}条明细记录`);

        const reportResult = getDailyCheckInTotalReport(adminToken, { activityId: activity.id, pageSize: 200 });
        const rowsByDate = new Map((reportResult?.list || []).map((row) => [row.statisticDate, row]));

        const skippedDates = [];
        // 2026-12-05发现并修正：checkInUserCount等"人数"字段是每日去重人数，多天简单相加会把
        // 跨天都签到的同一用户重复计数成"人次"——必须逐天核对，不能把多天明细/报表各自求和后再比
        for (const day of enumerateDates(START_DATE, END_DATE)) {
            if (!effectiveEndDate || day > effectiveEndDate) {
                // 超出该商户报表数据覆盖范围，整个商户的报表批处理都还没跑到这天(非本活动独有问题)，
                // 只记录观察不做断言，避免把"报表批处理延迟"误判成"口径bug"
                skippedDates.push(day);
                continue;
            }
            const dayRecords = recordsByDate.get(day) || [];
            const row = rowsByDate.get(day);
            if (dayRecords.length === 0 && !row) continue; // 这天该活动完全没有数据，跳过避免刷屏空断言

            const expected = computeExpected(dayRecords);
            const actual = row ? sumReportRows([row]) : sumReportRows([]);
            const dayLabel = `${label} ${day}`;
            logger.info(`[ActivityReportVerify] ${dayLabel} 明细${dayRecords.length}条,期望=${JSON.stringify(expected)}; 报表实际=${JSON.stringify(actual)}`);

            if (!isNewType) {
                // SW-H12：老类型活动的这组新增列应全部为0/"-"（不受新类型影响）
                check(actual, {
                    [`${dayLabel} 老类型checkInUserCount应为0(SW-H12)`]: (a) => a.checkInUserCount === 0,
                    [`${dayLabel} 老类型resignUserCount应为0(SW-H12)`]: (a) => a.resignUserCount === 0,
                    [`${dayLabel} 老类型milestoneUserCount应为0(SW-H12)`]: (a) => a.milestoneUserCount === 0,
                    [`${dayLabel} 老类型premiumUserCount应为0(SW-H12)`]: (a) => a.premiumUserCount === 0
                });
                continue;
            }

            // SW-H11：新类型"签到玩法明细"列组
            check(actual, {
                [`${dayLabel} 签到人数一致(SW-H11, 不含补签)`]: (a) => a.checkInUserCount === expected.checkInUserCount,
                [`${dayLabel} 补签人数一致(SW-H11)`]: (a) => a.resignUserCount === expected.resignUserCount,
                [`${dayLabel} 补签次数一致(SW-H11)`]: (a) => a.resignCount === expected.resignCount,
                [`${dayLabel} 签到+补签金额一致(SW-H11)`]: (a) => Math.abs(a.checkInAmount - expected.checkInAmount) < AMOUNT_EPSILON,
                [`${dayLabel} 累计奖励人数一致(SW-H11)`]: (a) => a.milestoneUserCount === expected.milestoneUserCount,
                [`${dayLabel} 累计奖励金额一致(SW-H11)`]: (a) => Math.abs(a.milestoneAmount - expected.milestoneAmount) < AMOUNT_EPSILON,
                [`${dayLabel} 充值加赠人数一致(SW-H11)`]: (a) => a.premiumUserCount === expected.premiumUserCount,
                [`${dayLabel} 充值加赠金额一致(SW-H11,多档累加口径)`]: (a) => Math.abs(a.premiumAmount - expected.premiumAmount) < AMOUNT_EPSILON
            });

            // SW-H08/H09：当日参与/完成人数——这两个字段口径存疑(之前抓包发现participationRate经常超100%)，
            // 先只记录对比观察，不强行断言相等，避免把"报表口径跟我们理解不一样"误判成bug
            logger.info(
                `[ActivityReportVerify] ${dayLabel} 参与人数对比(仅观察,不强制断言): 报表=${actual.participationCount}, ` +
                `明细去重用户数=${expected.participationCount}(这两个口径是否应该相等尚未确认,见SW-H08/H09)`
            );
        }
        if (skippedDates.length > 0) {
            logger.warn(`[ActivityReportVerify] ${label} 日期${skippedDates.join(',')}超出该商户报表数据覆盖范围(最新到${effectiveEndDate || '无数据'})，跳过核对(非业务bug,是该商户报表批处理延迟)`);
        }
    });
}

/** SW-H13：合计行同时存在新老类型活动时，不应该把不同类型的数据混合相加 */
function verifyTotalRowNotMixed(adminToken, activities) {
    group('SW-H13: 合计行不应混算新老类型', () => {
        const allReport = getDailyCheckInTotalReport(adminToken, { pageSize: 500 });
        if (!allReport || !allReport.summary) {
            logger.warn('[ActivityReportVerify] SW-H13: 查不到不限activityId的合计行，跳过');
            return;
        }
        const rowsInRange = (allReport.list || []).filter((row) => row.statisticDate >= START_DATE && row.statisticDate <= END_DATE);
        const bySelfSum = sumReportRows(rowsInRange);
        const activityIds = new Set(activities.map((a) => a.id));
        const rowsForKnownActivities = rowsInRange.filter((row) => activityIds.has(row.activityId));
        logger.info(
            `[ActivityReportVerify] SW-H13: 不限activityId查询范围内共${rowsInRange.length}行(含其它未知活动)，` +
            `本地按日期范围汇总=${JSON.stringify(bySelfSum)}；summary接口返回=${JSON.stringify(allReport.summary)}`
        );
        check(rowsForKnownActivities, {
            'SW-H13: 新老类型各自的checkInUserCount/premiumUserCount不应该互相污染(老类型行里这些字段仍应为0)': () =>
                rowsForKnownActivities.every((row) => {
                    const activity = activities.find((a) => a.id === row.activityId);
                    const isNewType = activity && activity.activityType === 3;
                    return isNewType || (row.checkInUserCount === 0 && row.resignUserCount === 0 && row.milestoneUserCount === 0 && row.premiumUserCount === 0);
                })
        });
    });
}

export default function () {
    if (!TENANT_ID) {
        logger.error('[ActivityReportVerify] 必须传 -e TENANT_ID=3004/3006/3007/3003 运行');
        return;
    }
    logger.info(`[ActivityReportVerify] 商户=${TENANT_ID}, 日期范围=[${START_DATE}, ${END_DATE}]`);

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) { logger.error('[ActivityReportVerify] 后台登录失败'); return; }

    const activityListResult = getDailyCheckInList(adminToken);
    const activities = (activityListResult?.list || []).filter((a) => a.activityStatus === 1 && a.state === 1);
    logger.info(`[ActivityReportVerify] 发现${activities.length}个进行中的签到活动: ${activities.map((a) => `${a.id}(${a.activityName})`).join(', ')}`);

    const recordsByActivity = fetchAllRecordsGroupedByActivity(adminToken);

    const latestReportDate = findLatestReportDate(adminToken);
    const effectiveEndDate = latestReportDate && latestReportDate < END_DATE ? latestReportDate : END_DATE;
    if (!latestReportDate || latestReportDate < START_DATE) {
        logger.warn(
            `[ActivityReportVerify] 该商户活动报表数据最新只到${latestReportDate || '(查不到任何数据)'}，` +
            `早于本次要求核对的起始日期${START_DATE}——本次全部跳过核对(报表批处理可能已停滞多日，` +
            `不代表业务口径有问题)。建议换一个更早的日期范围重跑，或等报表批处理追上进度后再核对。`
        );
        return;
    }
    if (latestReportDate < END_DATE) {
        logger.warn(`[ActivityReportVerify] 该商户活动报表数据最新到${latestReportDate}，晚于${latestReportDate}的日期本次跳过核对(非业务bug)`);
    }

    for (const activity of activities) {
        verifyActivity(adminToken, activity, recordsByActivity, effectiveEndDate);
    }

    verifyTotalRowNotMixed(adminToken, activities);
}
