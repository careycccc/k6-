/**
 * freeWeeklySuite —— 验证"活动报表"(TESTCASES.md第H节 SW-H08~H14, 需求2.7)的统计口径是否正确。
 *
 * 数据源：`GetDailyCheckInUserList`("奖励领取记录"明细表，实时) —— 不传userId查该商户下指定日期
 * 范围的全部会员明细，本地按`rewardSource`/`receiveMode`聚合算出"期望值"，和
 * `GetDailyCheckInTotalReport`("活动报表"接口，T+1批处理生成)返回的统计行逐项核对。
 *
 * **活动清单来自"活动报表"反查，不是"活动列表"的进行中过滤**(2026-12-05用户指出并实测确认的
 * 关键修正)：旧实现用`getDailyCheckInList`按`activityStatus===1&&state===1`过滤"进行中"活动，
 * 会漏掉"日期范围内曾产生数据、但现在已关闭/过期"的历史活动——实测3004商户的活动36(vip5-7每日
 * 签到)就是这种情况。现在反过来：先一次性拉取"不限activityId"的活动报表全量数据(`fetchAllReportRows`，
 * 注意要完整翻页，3004商户`totalCount=1208`远超过`pageSize=500`，固定取第1页会漏掉59%的数据，
 * 这也是2026-12-05修正的另一个分页bug)，从日期范围内的行反查出真正涉及的活动ID/名称/类型，
 * 这才是需要核对的真实范围。"进行中"活动列表仅用于对比提示哪些是历史/已关闭活动。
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
 * 2026-12-05用内置浏览器找到报表页面的官方tooltip + 实测数据反推确认的另外几个通用字段(新老类型
 * 都有，之前完全没验证)：
 *   - 触达人数(reachCount)：无官方tooltip说明，**绝对值**现有数据源无法验证，只做观察。
 *   - 参与人数(participationCount)：官方释义="当日点过签到/补签/领取按钮的人数(不论成败)"——"点击
 *     但失败"不会落在"奖励领取记录"明细表里，**绝对值**现有数据源无法验证；只断言了一个逻辑下界
 *     (参与人数不应小于"确定完成了签到/补签的去重人数"，这个关系必然成立)。
 *   - **完成人数(completionCount)/手动领取人数金额(manualReceiveCount/manualReceiveAmount)/派发
 *     奖励金额(rewardAmount)——最终找到精确口径，已升级为精确断言**：一开始用"rewardSource排除法"
 *     猜completionCount(排除只领milestone/premium的用户)，大体吻合但总有1人边界误差解释不了；
 *     后来用户追问"奖励领取记录表的领取状态(待领取/系统发放/手动领取/已作废)不是也能用吗"才想起
 *     明细记录自带`receiveMode`字段——用内置浏览器hook真实请求payload确认UI筛选"已作废"时传的是
 *     `receiveMode:3`，反推出0=待领取/2=手动领取/3=已作废。**真正的口径：completionCount =
 *     manualReceiveCount = receiveMode=2(手动领取成功)的去重人数；manualReceiveAmount =
 *     receiveMode=2的金额合计；rewardAmount = 不限receiveMode的全部金额合计**——跟rewardSource
 *     完全无关，比之前的"排除规则"简单直接得多，两天数据全部精确吻合，不再需要区间断言。
 *     老类型活动这组字段口径明显更复杂(实测100013连续两天报表completionCount都=20，但当天明细
 *     去重人数分别是23/13，完全对不上，疑似"周期累计"而非"当日新增")——不在本轮调研范围，继续
 *     只对新类型做这些断言。
 *   - **额外发现：`GetDailyCheckInUserList`的活动筛选字段是`activityName`，不是`activityId`**
 *     (之前"activityId无效"的结论没错，但一直没意识到真正的参数名是activityName——同一次hook
 *     真实payload时才发现UI传的是activityName且筛选对服务端真正生效)。本模块仍不用这个参数做
 *     "按活动查询"(继续用"查全部后本地按activityId分组"，不依赖"活动名称不重复"这个假设)，但
 *     已把activityName/receiveMode加进`getDailyCheckInUserList`的opts，供需要精确查询的场景使用。
 *
 * **2026-12-05用户质疑后的重要澄清**：脚本里`logRateFormulasObservationOnly`打印的"比率公式"
 * 对比(reachRate≈reachCount/loginCount等)**不是业务验证**，分子分母结果全部来自报表接口自身
 * 同一条记录，查不出reachCount/participationCount本身统计得对不对，只是打观察日志，早先一度把
 * 这个当作check()断言是过度表述，已改正。触达/参与人数的**绝对值**到目前为止确实没有被验证过，
 * 这是数据源客观限制(需要登录日志/接口调用日志这类独立数据源才有可能验证)，如实说明。
 *
 * **2026-12-05用户要求补充的交叉验证**："奖励领取记录"是实时的，"活动报表"是T+1批处理生成的，
 * 两个数据源对同一个activityId返回的activityName/activityType应该完全一致(这两个字段不随T+1
 * 延迟变化)——新增`verifyActivityNameTypeConsistency`断言核对，防止两个表的数据有不一致。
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
 * 分页拉取"不限activityId"的活动报表全量数据(该商户全部活动的全部历史逐日行)。
 * 2026-12-05发现并修正的分页bug：之前这里固定传pageSize=500、只取第1页，想当然地认为500条
 * 肯定够用——实测3004商户`totalCount=1208, totalPage=3`，固定500只拿到了约41%的数据！
 * 如果商户历史活动多/运行时间长，旧实现会系统性漏掉后面的页，导致"从报表反查活动清单"
 * (discoverActivitiesFromReport)和"最新报表日期"(latestReportDate)都可能不准确。
 * 整个脚本只在主入口调用一次本函数，后续子逻辑(活动清单发现/各活动逐日核对/SW-H13)全部
 * 复用这份数据本地过滤，不再对这个"不限activityId"接口重复发起网络请求。
 * @returns {object[]} 全部report行(list)
 */
function fetchAllReportRows(adminToken) {
    let pageNo = 1;
    const pageSize = 500;
    let all = [];
    let totalCount = 0;
    for (let guard = 0; guard < 50; guard++) {
        const result = getDailyCheckInTotalReport(adminToken, { pageNo, pageSize });
        if (!result || !Array.isArray(result.list)) break;
        totalCount = result.totalCount || totalCount;
        all = all.concat(result.list);
        if (!result.totalPage || pageNo >= result.totalPage) break;
        pageNo++;
    }
    logger.info(`[ActivityReportVerify] 活动报表(不限activityId)共拉取${all.length}/${totalCount}行`);
    return all;
}

// 明细表"领取状态"字段的真实取值(2026-12-05用内置浏览器hook真实请求payload确认：UI筛选
// "已作废"时payload带的是receiveMode:3，由此反推确认0/2/3的含义；"系统发放"对应的数值未实测，
// 新类型活动的autoReceiveCount/autoReceiveAmount恒为0，用不上这个值，暂不定义)
const RECEIVE_MODE = { PENDING: 0, MANUAL_RECEIVED: 2, FORFEITED: 3 };

/**
 * 从明细记录本地聚合出"期望的报表统计值"。
 * 2026-12-05重大修正：之前完成人数(completionCount)/手动领取人数金额(manualReceiveCount/
 * manualReceiveAmount)都是靠"排除只领milestone/premium的用户"这种rewardSource规则去猜，
 * 猜对了大部分但总有边界case对不上(12-03那天完成人数13 vs 报表14，manualReceiveAmount
 * 完全反推不出公式)。真正的答案简单得多：明细记录自带`receiveMode`字段，用内置浏览器hook
 * 真实请求+实测验证后确认——**manualReceiveCount/manualReceiveAmount/completionCount
 * 这三个报表字段，统一都是"receiveMode=2(手动领取成功)"这个子集的去重人数/金额合计**，
 * 跟rewardSource(签到/补签/累计/加赠)完全无关。用这个字段重新统计后两天数据全部精确吻合，
 * 不再需要之前的区间断言/排除规则猜测。
 */
function computeExpected(records) {
    const anyRewardUsers = new Set(); // 当天产生过任意一条奖励记录(不论状态)的去重用户——对应"派发奖励金额(rewardAmount)"，含待领取/已作废
    const checkInOrResignUsers = new Set(); // 当天领了DAILY或DAILY_RESIGN(=真正做了"今日签到/补签"动作)的去重用户——仅用于"参与人数"逻辑下界参考，不再是completionCount的判定依据
    const manualReceivedUsers = new Set(); // receiveMode=2(手动领取成功)的去重用户——精确对应completionCount/manualReceiveCount
    const checkInUsers = new Set();
    const resignUsers = new Set();
    const milestoneUsers = new Set();
    const premiumUsers = new Set();
    let resignCount = 0;
    let checkInAmount = 0;
    let milestoneAmount = 0;
    let premiumAmount = 0;
    let totalRewardAmount = 0; // 不限rewardSource/不限receiveMode的全部金额合计——对应报表"派发奖励金额(rewardAmount)"
    let manualReceivedAmount = 0; // receiveMode=2的金额合计——精确对应manualReceiveAmount

    for (const r of records) {
        anyRewardUsers.add(r.userId);
        totalRewardAmount += r.receiveAmount || 0;
        if (r.receiveMode === RECEIVE_MODE.MANUAL_RECEIVED) {
            manualReceivedUsers.add(r.userId);
            manualReceivedAmount += r.receiveAmount || 0;
        }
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
        manualReceivedUserCount: manualReceivedUsers.size,
        manualReceivedAmount: Math.round(manualReceivedAmount * 100) / 100,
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

/**
 * 2026-12-05用户要求补充的交叉验证："奖励领取记录"是实时的，"活动报表"是T+1批处理生成的，
 * 两个数据源对**同一个activityId**的活动名称/活动类型这两个描述性字段(不随时间推移变化，
 * 不存在"T+1导致暂时不一致"的合理理由，除非活动名称/类型本身被后台编辑修改过)理应完全一致，
 * 之前完全没有做过这个检查——只是分别从两个接口各自读了activityName/activityType，从未互相
 * 核对过，万一两个表在某些历史场景下出现过不一致(比如活动改名后，某个表的缓存没更新)，之前的
 * 脚本是发现不了的。
 */
function verifyActivityNameTypeConsistency(label, activity, records, reportRows) {
    const recordActivityNames = new Set(records.map((r) => r.activityName).filter(Boolean));
    const recordActivityTypes = new Set(records.map((r) => r.activityType).filter((t) => t !== undefined && t !== null));
    const reportActivityNames = new Set(reportRows.map((r) => r.activityName).filter(Boolean));
    const reportActivityTypes = new Set(reportRows.map((r) => r.activityType).filter((t) => t !== undefined && t !== null));

    if (recordActivityNames.size === 0 && reportActivityNames.size === 0) return; // 两边都没有数据，无从比较

    const nameConsistent = recordActivityNames.size === 0 || reportActivityNames.size === 0 ||
        (recordActivityNames.size === 1 && reportActivityNames.size === 1 && [...recordActivityNames][0] === [...reportActivityNames][0]);
    const typeConsistent = recordActivityTypes.size === 0 || reportActivityTypes.size === 0 ||
        (recordActivityTypes.size === 1 && reportActivityTypes.size === 1 && [...recordActivityTypes][0] === [...reportActivityTypes][0]);

    // 一致是绝大多数场景(正常态)，不打印任何东西；只有真的不一致(数据异常信号)才输出check()失败+详细对比，避免正常跑批时刷屏
    if (!nameConsistent) {
        check(null, {
            [`${label} 奖励领取记录与活动报表的activityName一致(实时表 vs T+1报表)`]: () => false
        });
        logger.error(
            `[ActivityReportVerify] ${label} activityName不一致! 奖励领取记录=${JSON.stringify([...recordActivityNames])}, ` +
            `活动报表=${JSON.stringify([...reportActivityNames])} (activity.id=${activity.id})`
        );
    }
    if (!typeConsistent) {
        check(null, {
            [`${label} 奖励领取记录与活动报表的activityType一致(实时表 vs T+1报表)`]: () => false
        });
        logger.error(
            `[ActivityReportVerify] ${label} activityType不一致! 奖励领取记录=${JSON.stringify([...recordActivityTypes])}, ` +
            `活动报表=${JSON.stringify([...reportActivityTypes])} (activity.id=${activity.id})`
        );
    }
}

function verifyActivity(activity, recordsByActivity, allReportRows, effectiveEndDate) {
    const isNewType = activity.activityType === 3;
    const label = `${activity.activityName}(id=${activity.id}, ${isNewType ? '新类型' : '老类型'})`;

    group(`活动报表核对: ${label}`, () => {
        const records = recordsByActivity.get(activity.id) || [];
        const recordsByDate = groupRecordsByDate(records);
        logger.info(`[ActivityReportVerify] ${label} [${START_DATE},${END_DATE}]范围内共${records.length}条明细记录`);

        // 不再对每个活动单独发请求——直接从主入口一次性拉好的全量报表行里本地按activityId过滤，
        // 既避免重复网络请求，也避免"不限activityId"和"限定activityId"两次查询之间潜在的数据不一致
        const reportRows = allReportRows.filter((row) => row.activityId === activity.id);
        const rowsByDate = new Map(reportRows.map((row) => [row.statisticDate, row]));

        verifyActivityNameTypeConsistency(label, activity, records, reportRows);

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

            // SW-H09：完成人数——2026-12-05找到真正口径：receiveMode=2(手动领取成功)的去重人数，
            // 不再是之前"排除只领milestone/premium"的猜测规则，两天数据全部精确吻合，升级为精确断言
            check(actual, {
                [`${dayLabel} 完成人数=手动领取(receiveMode=2)去重人数(SW-H09)`]: (a) =>
                    a.completionCount === expected.manualReceivedUserCount
            });

            // SW-H08：参与人数的下界——逻辑上必然成立：凡是完成了签到/补签动作的人，必然点击过
            // 对应按钮，所以"参与人数"不应该小于"确定完成签到/补签的去重人数"
            check(actual, {
                [`${dayLabel} 参与人数不应小于签到补签去重数(SW-H08,逻辑下界)`]: (a) =>
                    a.participationCount >= expected.checkInOrResignUserCount
            });

            // 2026-12-05：派发奖励金额/手动领取人数金额/自动领取——"手动领取人数/金额"同样找到了
            // receiveMode=2这个精确口径，从"区间断言/口径未查明"全部升级为精确断言
            check(actual, {
                [`${dayLabel} 派发奖励金额=明细表全部金额合计(不限状态)(SW-H11,无"-"列遗漏)`]: (a) =>
                    Math.abs(a.rewardAmount - expected.totalRewardAmount) < AMOUNT_EPSILON,
                [`${dayLabel} 手动领取人数=receiveMode=2去重人数`]: (a) => a.manualReceiveCount === expected.manualReceivedUserCount,
                [`${dayLabel} 手动领取金额=receiveMode=2金额合计`]: (a) =>
                    Math.abs(a.manualReceiveAmount - expected.manualReceivedAmount) < AMOUNT_EPSILON,
                [`${dayLabel} 新类型自动领取人数应为0(SW-H10)`]: (a) => a.autoReceiveCount === 0,
                [`${dayLabel} 新类型自动领取金额应为0(SW-H10)`]: (a) => a.autoReceiveAmount === 0
            });

            // 2026-12-05纠正：这不是SW-H08的有效验证，只是报表接口自身字段的算术自洽性观察
            // (分子分母同源，查不出reachCount/participationCount本身统计得对不对，见函数注释)
            logRateFormulasObservationOnly(dayLabel, actual);

            // 触达人数/参与人数绝对值——现有"奖励领取记录"数据源无法提供期望值，只能记录观察，
            // 这两个字段的SW-H08仍未被真正验证(除下界断言外)，如实告知，不夸大
            logger.info(
                `[ActivityReportVerify] ${dayLabel} 触达=${actual.reachCount}(绝对值未验证,无独立数据源), ` +
                `参与=${actual.participationCount}(绝对值未验证,只断言了下界≥${expected.checkInOrResignUserCount}), ` +
                `完成=${actual.completionCount}=receiveMode2去重人数${expected.manualReceivedUserCount}(SW-H09,精确断言)`
            );
        }
        if (skippedDates.length > 0) {
            logger.warn(`[ActivityReportVerify] ${label} 日期${skippedDates.join(',')}超出该商户报表数据覆盖范围(最新到${effectiveEndDate || '无数据'})，跳过核对(非业务bug,是该商户报表批处理延迟)`);
        }
    });
}

/** SW-H13：合计行同时存在新老类型活动时，不应该把不同类型的数据混合相加 */
function verifyTotalRowNotMixed(rowsInRange, activities) {
    group('SW-H13: 合计行不应混算新老类型', () => {
        if (rowsInRange.length === 0) {
            logger.warn('[ActivityReportVerify] SW-H13: 日期范围内查不到任何报表行，跳过');
            return;
        }
        const bySelfSum = sumReportRows(rowsInRange);
        logger.info(`[ActivityReportVerify] SW-H13: [${START_DATE},${END_DATE}]范围内不限activityId共${rowsInRange.length}行，本地按日期范围汇总=${JSON.stringify(bySelfSum)}`);
        check(rowsInRange, {
            'SW-H13: 新老类型各自的checkInUserCount/premiumUserCount不应该互相污染(老类型行里这些字段仍应为0)': () =>
                rowsInRange.every((row) => {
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

    // 一次性拉取"不限activityId"的活动报表全量数据(带完整分页)，后续全部子逻辑都复用这份数据，
    // 不再对这个接口重复发起网络请求
    const allReportRows = fetchAllReportRows(adminToken);
    const rowsInRange = allReportRows.filter((row) => row.statisticDate >= START_DATE && row.statisticDate <= END_DATE);

    // 2026-12-05用户指出的关键修正：不能用"活动列表"接口的activityStatus/state过滤来决定
    // 核对哪些活动——那样会漏掉"日期范围内曾产生过数据、但现在已关闭/过期"的历史活动(实测确认
    // 3004商户的活动36就是这种情况：2026-12-01~12-04范围的报表里有数据，但它早已不在"进行中"
    // 列表里)。正确做法反过来：先看报表在这个日期范围内实际出现过哪些活动，这才是真正需要核对
    // 的范围，不依赖活动当前是否仍"进行中"。
    const activitiesMap = new Map();
    for (const row of rowsInRange) {
        if (!activitiesMap.has(row.activityId)) {
            activitiesMap.set(row.activityId, { id: row.activityId, activityName: row.activityName, activityType: row.activityType });
        }
    }
    const activities = [...activitiesMap.values()];
    logger.info(`[ActivityReportVerify] [${START_DATE},${END_DATE}]范围内活动报表实际涉及${activities.length}个活动: ${activities.map((a) => `${a.id}(${a.activityName})`).join(', ')}`);

    // 仅做交叉参考：对比"当前进行中的活动列表"，提示哪些是已关闭/历史活动(仅靠报表反查才发现)
    const inProgressResult = getDailyCheckInList(adminToken);
    const inProgressIds = new Set((inProgressResult?.list || []).filter((a) => a.activityStatus === 1 && a.state === 1).map((a) => a.id));
    const historicalActivities = activities.filter((a) => !inProgressIds.has(a.id));
    if (historicalActivities.length > 0) {
        logger.info(`[ActivityReportVerify] 其中${historicalActivities.length}个不在"进行中"活动列表里(已关闭/历史活动，仅靠报表反查发现，若用旧逻辑按"进行中"过滤会漏掉): ${historicalActivities.map((a) => `${a.id}(${a.activityName})`).join(', ')}`);
    }

    const recordsByActivity = fetchAllRecordsGroupedByActivity(adminToken);

    const latestReportDate = allReportRows.map((r) => r.statisticDate).filter(Boolean).reduce((max, d) => (!max || d > max ? d : max), null);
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
        verifyActivity(activity, recordsByActivity, allReportRows, effectiveEndDate);
    }

    verifyTotalRowNotMixed(rowsInRange, activities);
}
