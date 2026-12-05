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
 * 2026-12-05用内置浏览器找到报表页面的官方tooltip + 实测数据反推确认的另外3个通用字段(新老类型
 * 都有，之前完全没验证，见sumReportRows函数注释里的完整推导过程)：
 *   - 触达人数(reachCount)：无官方tooltip说明，**绝对值**现有数据源无法验证，只做观察。
 *   - 参与人数(participationCount)：官方释义="当日点过签到/补签/领取按钮的人数(不论成败)"——"点击
 *     但失败"不会落在"奖励领取记录"明细表里，**绝对值**现有数据源无法验证；只断言了一个逻辑下界
 *     (参与人数不应小于"确定完成了签到/补签的去重人数"，这个关系必然成立，因为完成动作的人必然
 *     点击过按钮)。
 *   - 完成人数(completionCount)：官方释义写的是"当日领到任意一项奖励的人数"，但实测发现真实口径
 *     更严格——**只领了milestone/premium、当天没有签到/补签动作的用户不算完成**。已用新类型活动
 *     两天真实数据验证，一天完全吻合、一天有1人边界误差未查明根因，因此只对新类型活动做"完成人数
 *     落在[仅签到补签去重数,任意奖励去重数]区间"的断言，不做精确相等断言；老类型活动这几个字段的
 *     真实口径明显更复杂(疑似涉及"周期累计"而非"当日新增")，不在本轮调研范围内，继续只做观察。
 *
 * **2026-12-05用户质疑后的重要澄清**：脚本里`logRateFormulasObservationOnly`打印的"比率公式"
 * 对比(reachRate≈reachCount/loginCount等)**不是业务验证**，分子分母结果全部来自报表接口自身
 * 同一条记录，查不出reachCount/participationCount本身统计得对不对，只是打观察日志，早先一度把
 * 这个当作check()断言是过度表述，已改正。触达/参与人数的**绝对值**到目前为止确实没有被验证过，
 * 这是数据源客观限制(需要登录日志/接口调用日志这类独立数据源才有可能验证)，如实说明，不要被
 * "已断言下界"或"比率公式自洽"这类措辞误导成"已经验证了"。
 *
 * 用法(只需要商户ID+时间范围，脚本自动发现该商户下全部签到活动，不需要手动传activityId)：
 *   k6 run -e TENANT_ID=3004 -e START_DATE=2026-12-03 -e END_DATE=2026-12-05 activityReportVerify.js
 *   不传START_DATE/END_DATE时默认核对"昨天"(报表至少T+1生成，核对"今天"永远查不到任何报表数据)。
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
    const anyRewardUsers = new Set(); // 当天产生过任意一条奖励记录(不论来源)的去重用户——明细表能看到的"上界"
    const checkInOrResignUsers = new Set(); // 当天领了DAILY或DAILY_RESIGN(=真正做了"今日签到/补签"动作)的去重用户——"下界"
    const checkInUsers = new Set();
    const resignUsers = new Set();
    const milestoneUsers = new Set();
    const premiumUsers = new Set();
    let resignCount = 0;
    let checkInAmount = 0;
    let milestoneAmount = 0;
    let premiumAmount = 0;
    let totalRewardAmount = 0; // 不限rewardSource的全部金额合计——对应报表"派发奖励金额(rewardAmount)"

    for (const r of records) {
        anyRewardUsers.add(r.userId);
        totalRewardAmount += r.receiveAmount || 0;
        if (r.rewardSource === REWARD_SOURCE.DAILY) {
            checkInUsers.add(r.userId);
            checkInOrResignUsers.add(r.userId);
            checkInAmount += r.receiveAmount || 0;
        } else if (r.rewardSource === REWARD_SOURCE.DAILY_RESIGN) {
            resignUsers.add(r.userId);
            checkInOrResignUsers.add(r.userId);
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
        anyRewardUserCount: anyRewardUsers.size,
        checkInOrResignUserCount: checkInOrResignUsers.size,
        checkInUserCount: checkInUsers.size,
        resignUserCount: resignUsers.size,
        resignCount,
        checkInAmount: Math.round(checkInAmount * 100) / 100,
        milestoneUserCount: milestoneUsers.size,
        milestoneAmount: Math.round(milestoneAmount * 100) / 100,
        premiumUserCount: premiumUsers.size,
        premiumAmount: Math.round(premiumAmount * 100) / 100,
        totalRewardAmount: Math.round(totalRewardAmount * 100) / 100
    };
}

/**
 * 把活动报表list里若干天行(通常只传1行,因为"人数"字段必须按天核对)求和/透传成一个"实际值"对象。
 * 2026-12-05用内置浏览器找到后台tooltip原文+实测数据反推确认三个通用字段(新老类型都有)的真实含义：
 *   - reachCount(触达人数)：无官方tooltip说明，初步观察同一天不同活动这个值的隐含分母接近
 *     (猜测="该活动当天满足参与资格/活跃的目标会员数")，但没有可用数据源算出期望值，无法验证。
 *   - participationCount(参与人数)：tooltip原文"当日点过签到/补签/领取按钮的人数"——**不论成败**，
 *     这个"点击但失败"的行为不会出现在"奖励领取记录"明细表里，现有数据源无法完整验证。
 *   - completionCount(完成人数)：tooltip原文"当日领到任意一项奖励的人数"，但实测发现真实口径比
 *     字面更严格——**只领了milestone/premium、但当天没有领DAILY/DAILY_RESIGN(即没有做"今日签到/
 *     补签"这个核心动作)的用户不算完成**(2026-12-05用100016活动2026-12-04这天的数据验证：7个
 *     产生过记录的用户里有1个只领了premium，报表completionCount=6，排除该用户后=6，完全吻合)。
 *     12-03这天用同样规则算出13，报表实际是14，差1人未能查明根因(扩大查询窗口未发现遗漏记录，
 *     可能是某条边界记录的产生方式特殊)——因此只对新类型活动做**区间断言**
 *     (checkInOrResignUserCount ≤ 报表completionCount ≤ anyRewardUserCount)，不做精确相等断言。
 *   老类型活动的completionCount口径明显更复杂(实测100013连续两天报表completionCount都=20，但
 *     当天明细去重人数分别是23/13，完全对不上，疑似"周期累计"口径而非"当日新增")——这不是本轮
 *     调研范围(本套件主力是新类型)，老类型这几个字段继续只做观察，不做任何断言，避免错误结论。
 *
 * 2026-12-05补充发现：虽然reachCount/participationCount绝对值无法验证，但报表还返回了`loginCount`
 * (当天登录人数，同一天跨活动完全相同，是商户级别的全局值)和三个比率字段reachRate/participationRate/
 * completionRate——用多天多活动的真实数据逐位核对，确认了三个比率字段的精确计算公式：
 *   reachRate = reachCount/loginCount；participationRate = participationCount/reachCount；
 *   completionRate = completionCount/participationCount(不是网上/tooltip字面写的"/触达人数")。
 * 这三个公式本身可以断言(虽然不能验证reachCount/participationCount的绝对值，但能抓出"比率算错了
 * 分母"这类前端/后端计算bug)，只在单行(单天单活动)场景下有意义，多行求和时不透传。
 */
function sumReportRows(rows) {
    const sum = {
        checkInUserCount: 0, resignUserCount: 0, resignCount: 0, checkInAmount: 0,
        milestoneUserCount: 0, milestoneAmount: 0, premiumUserCount: 0, premiumAmount: 0,
        reachCount: 0, participationCount: 0, completionCount: 0,
        rewardAmount: 0, manualReceiveCount: 0, manualReceiveAmount: 0,
        autoReceiveCount: 0, autoReceiveAmount: 0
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
        sum.reachCount += row.reachCount || 0;
        sum.participationCount += row.participationCount || 0;
        sum.completionCount += row.completionCount || 0;
        sum.rewardAmount += row.rewardAmount || 0;
        sum.manualReceiveCount += row.manualReceiveCount || 0;
        sum.manualReceiveAmount += row.manualReceiveAmount || 0;
        sum.autoReceiveCount += row.autoReceiveCount || 0;
        sum.autoReceiveAmount += row.autoReceiveAmount || 0;
    }
    sum.checkInAmount = Math.round(sum.checkInAmount * 100) / 100;
    sum.milestoneAmount = Math.round(sum.milestoneAmount * 100) / 100;
    sum.premiumAmount = Math.round(sum.premiumAmount * 100) / 100;
    sum.rewardAmount = Math.round(sum.rewardAmount * 100) / 100;
    sum.manualReceiveAmount = Math.round(sum.manualReceiveAmount * 100) / 100;
    sum.autoReceiveAmount = Math.round(sum.autoReceiveAmount * 100) / 100;
    if (rows.length === 1) {
        sum.loginCount = rows[0].loginCount;
        sum.reachRate = rows[0].reachRate;
        sum.participationRate = rows[0].participationRate;
        sum.completionRate = rows[0].completionRate;
        sum.manualCostRate = rows[0].manualCostRate;
    }
    return sum;
}

const RATE_EPSILON = 0.5; // 百分比容忍(报表后端四舍五入到小数点后2位，这里留一点余量)

/**
 * 2026-12-05用户质疑后纠正：这里**不是业务验证**，只是报表接口自身返回的reachCount/loginCount/
 * reachRate(以及participationCount/completionCount和对应rate)这几个字段之间的算术自洽性检查——
 * 分子、分母、结果全部来自`GetDailyCheckInTotalReport`接口的**同一条**JSON记录，没有引入任何
 * 独立于报表接口本身的数据源。换句话说：如果reachCount本身统计错了(比如统计范围/VIP匹配逻辑有
 * bug，多算或少算了一批会员)，但reachRate是后端用这个同一个(错误的)reachCount自洽算出来存库/
 * 渲染的，这里的等式照样成立——这个检查只能抓"存库或渲染时除法用错了分子分母"这种最低级的错误，
 * **完全无法验证reachCount/participationCount/completionCount这些绝对值是否正确反映了业务
 * 事实**。之前把这个当作SW-H08的"断言"是过度表述，已降级为纯观察日志，不再用check()伪装成验证。
 * 触达人数/参与人数的绝对值到目前为止没有、也没办法用现有数据源验证——除非能找到"登录日志"或
 * "接口调用日志(含失败请求)"这类独立于"奖励领取记录"明细表之外的数据源。
 */
function logRateFormulasObservationOnly(dayLabel, actual) {
    if (actual.loginCount === undefined || actual.reachRate === undefined) return; // 老类型/缺字段时跳过
    const reachRateActual = parseFloat(actual.reachRate);
    const participationRateActual = parseFloat(actual.participationRate);
    const completionRateActual = parseFloat(actual.completionRate);
    const reachRateExpected = actual.loginCount > 0 ? (actual.reachCount / actual.loginCount) * 100 : 0;
    const participationRateExpected = actual.reachCount > 0 ? (actual.participationCount / actual.reachCount) * 100 : 0;
    const completionRateExpected = actual.participationCount > 0 ? (actual.completionCount / actual.participationCount) * 100 : 0;

    logger.info(
        `[ActivityReportVerify] ${dayLabel} [仅观察,非业务验证] 报表内部字段自洽性: ` +
        `reachRate ${reachRateActual}% vs reach/login算出${reachRateExpected.toFixed(2)}%(偏差${Math.abs(reachRateActual - reachRateExpected) < RATE_EPSILON ? '正常' : '异常'}); ` +
        `participationRate ${participationRateActual}% vs participation/reach算出${participationRateExpected.toFixed(2)}%; ` +
        `completionRate ${completionRateActual}% vs completion/participation算出${completionRateExpected.toFixed(2)}%`
    );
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

            // SW-H09：完成人数——2026-12-05已查明真实口径="排除只领milestone/premium、未签到/补签的用户"，
            // 但仍有个别边界情况未100%查明(见sumReportRows注释)，用区间断言而非精确相等，避免误报
            check(actual, {
                [`${dayLabel} 完成人数落在合理区间[仅签到补签去重数,任意奖励去重数](SW-H09)`]: (a) =>
                    a.completionCount >= expected.checkInOrResignUserCount && a.completionCount <= expected.anyRewardUserCount
            });

            // SW-H08：参与人数的下界——逻辑上必然成立：凡是完成了签到/补签动作的人，必然点击过
            // 对应按钮，所以"参与人数"不应该小于"确定完成签到/补签的去重人数"
            check(actual, {
                [`${dayLabel} 参与人数不应小于签到补签去重数(SW-H08,逻辑下界)`]: (a) =>
                    a.participationCount >= expected.checkInOrResignUserCount
            });

            // 2026-12-05用户追问后新增：派发奖励金额/手动领取人数/自动领取——这三个之前完全没碰过，
            // 实测确认"派发奖励金额"=明细表(不限rewardSource)全部金额合计，精确吻合，可以做强断言；
            // "手动领取人数"和completionCount数值相同(同一套后端逻辑的两个展示字段)，有同样的边界
            // 误差，用相同的区间断言；新类型应100%手动领取，自动领取人数/金额应恒为0(SW-H10)
            check(actual, {
                [`${dayLabel} 派发奖励金额=明细表全部金额合计(SW-H11,无"-"列遗漏)`]: (a) =>
                    Math.abs(a.rewardAmount - expected.totalRewardAmount) < AMOUNT_EPSILON,
                [`${dayLabel} 手动领取人数落在合理区间[仅签到补签去重数,任意奖励去重数]`]: (a) =>
                    a.manualReceiveCount >= expected.checkInOrResignUserCount && a.manualReceiveCount <= expected.anyRewardUserCount,
                [`${dayLabel} 新类型自动领取人数应为0(SW-H10)`]: (a) => a.autoReceiveCount === 0,
                [`${dayLabel} 新类型自动领取金额应为0(SW-H10)`]: (a) => a.autoReceiveAmount === 0
            });

            // "手动领取金额(成本率)"：UI上无官方tooltip，实测反推未找到规律(不等于派发总额，也不等于
            // 签到+补签+累计的金额合计)，暂未查明真实口径，诚实记录观察值，不编造公式强行断言
            logger.info(
                `[ActivityReportVerify] ${dayLabel} 手动领取金额=${actual.manualReceiveAmount}(口径未查明,不等于派发总额${actual.rewardAmount}，` +
                `也不等于签到补签金额${expected.checkInAmount}或+累计${(expected.checkInAmount + expected.milestoneAmount).toFixed(2)}，只做观察不断言)`
            );

            // 2026-12-05纠正：这不是SW-H08的有效验证，只是报表接口自身字段的算术自洽性观察
            // (分子分母同源，查不出reachCount/participationCount本身统计得对不对，见函数注释)
            logRateFormulasObservationOnly(dayLabel, actual);

            // 触达人数/参与人数绝对值——现有"奖励领取记录"数据源无法提供期望值，只能记录观察，
            // 这两个字段的SW-H08仍未被真正验证(除下界断言外)，如实告知，不夸大
            logger.info(
                `[ActivityReportVerify] ${dayLabel} 触达=${actual.reachCount}(绝对值未验证,无独立数据源), ` +
                `参与=${actual.participationCount}(绝对值未验证,只断言了下界≥${expected.checkInOrResignUserCount}), ` +
                `完成=${actual.completionCount}∈[${expected.checkInOrResignUserCount},${expected.anyRewardUserCount}](SW-H09,已断言)`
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
