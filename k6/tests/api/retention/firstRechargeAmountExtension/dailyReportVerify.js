/**
 * 首充分析扩展(STORY #2377) —— 独立验证脚本
 *
 * 跟 day1Seed.js / dayNRecharge.js 完全解耦：不依赖 state 文件、不依赖任何造数流程
 * 上下文，只需要传入商户号+日期范围即可对任意历史日期单独反复核验（用户原话"需要单独
 * 出来，执行脚本是每天需要执行的，验证脚本，只需要传入商户号和日期"；以及后续纠正
 * "我都说了要传入时间范围，又不是每次都固定查询今天"）。
 *
 * 首充分析留存报表是准实时更新的(约隔半小时即可见数据，不是T+1)——用户已确认，
 * 所以这个脚本也支持"今天充值了，隔半小时就再跑一次看报表"这种同一天反复核验的场景，
 * 不需要等到次日。
 *
 * 支持 START_DATE/END_DATE 闭区间（跟本项目 activityReportVerify.js / channelFunnelVerify.test.js /
 * agentTeamReport.test.js 等既有验证脚本的日期范围参数命名保持一致）：
 *   - 都不传 —— 默认只查"今天"一天。
 *   - 只传 START_DATE —— 查 [START_DATE, 今天] 这个区间。
 *   - 只传 END_DATE —— 查 [今天, END_DATE] 这个区间（若 END_DATE 早于今天会自动交换顺序）。
 *   - 两个都传 —— 查 [START_DATE, END_DATE] 闭区间（含首尾）。
 * 查询范围跨多天时，下面(a)~(d)四样东西按天循环、逐天分隔打印，互不混杂（用户原话
 * "如果查询多天的情况下，后面的报表部分就要用多天进行分隔打印出来"）。
 *
 * 每天都打印五样东西（全部复用 common.js 现成函数，不重复实现查询/打印逻辑）：
 *   (a) 首充分析留存报表原始JSON —— GetUserRptFirstRechargeRetentionPageList
 *   (b) 【报表①】当日注册未首充 —— 会员ID | 注册日期时间（含总计）
 *   (c) 【报表②】当日无复充 —— 会员ID | 首充日期 | 首充金额 | 注册日期时间（含总计）
 *   (d) 【报表③】次日无复充 —— 会员ID | 首充日期 | 首充金额 | 注册日期时间（含总计）
 *   (e) 【独立核验】报表接口核心字段 vs 脚本独立统计(订单表+逐用户重算)的逐项对比
 * (b)(c)(d) 是给人工核对用的清单(用户原话"这样我就可以手动下载excel表和打印出的表
 * 进行人工验证")，脚本本身不对(b)(c)(d)做PASS/FAIL断言；(e)才是真正的独立数据源
 * 交叉验证，用来证明报表新增的"当日首充/复充人数、金额、两个留存率 + 次日复充/
 * 无复充人数、金额、两个留存率"这11个核心字段算对了，不是简单地把报表JSON原样
 * 打印展示——(d)(e)里的"次日"维度是2026-12-31用户反馈"这个验证的次日无复充没有
 * 验证吧"后补充的，此前脚本只验证了"当日"维度。
 *
 * 上面(a)~(d)每天还会额外打一条 ##REPORT## 结构化 marker(reportMarker.js)，内容
 * 跟 console.log 完全一致，供 scriptHub Web 面板"报表结果"按钮美观展示——用户原话
 * "混在日志一起看着真的很难受"，不是本脚本新增的查询逻辑，纯粹是上报渠道的补充。
 *
 * 使用方法：
 *   k6p -e TENANT_ID=3004 dailyReportVerify.js                                                 # 默认查"今天"
 *   k6p -e TENANT_ID=3004 -e START_DATE=2026-12-25 -e END_DATE=2026-12-30 dailyReportVerify.js  # 查一段范围，按天分隔打印
 *   k6p -e TENANT_ID=3004 -e START_DATE=2026-12-29 -e END_DATE=2026-12-29 dailyReportVerify.js  # 只查某一天
 *
 * 参数：
 *   TENANT_ID   租户ID（必需）
 *   START_DATE  范围起始日期，格式 YYYY-MM-DD（可选，不传则默认"今天"）
 *   END_DATE    范围结束日期，格式 YYYY-MM-DD（可选，不传则默认"今天"）
 */

import { tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { ENV_CONFIG } from '../../../../config/envconfig.js';
import { dateStartTs, dateEndTs } from '../../../../libs/common/time.js';
import { reportResult } from '../../../../libs/reportMarker.js';
import {
    TAG,
    getTzOffsetMs,
    getDayRange,
    formatTs,
    fetchFirstRechargeReport,
    computeDayRegisterNoFirst,
    computeDayNoRepay,
    computeNextDayRepay,
    printRegisterNoFirstTable,
    printNoRepayTable,
    printNextDayNoRepayTable,
    printReportCrossCheck
} from './common.js';

const tenantId = __ENV.TENANT_ID || String(ENV_CONFIG.TENANTID);

/** 枚举[startDate, endDate]闭区间内的全部日期字符串，与项目内其余验证脚本(activityReportVerify.js等)同款实现。 */
function enumerateDates(startDate, endDate) {
    const dates = [];
    const cur = new Date(`${startDate}T00:00:00Z`);
    const fin = new Date(`${endDate}T00:00:00Z`);
    for (let guard = 0; guard < 400 && cur <= fin; guard++) {
        const y = cur.getUTCFullYear();
        const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
        const d = String(cur.getUTCDate()).padStart(2, '0');
        dates.push(`${y}-${m}-${d}`);
        cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return dates;
}

/** 粗略估算查询天数(仅用于预估teardownTimeout量级，不要求精确，不涉及任何时区换算)。 */
function estimateDayCount(startStr, endStr) {
    if (startStr && endStr) {
        const a = new Date(`${startStr}T00:00:00Z`).getTime();
        const b = new Date(`${endStr}T00:00:00Z`).getTime();
        if (!Number.isNaN(a) && !Number.isNaN(b)) return Math.round(Math.abs(b - a) / 86400000) + 1;
    }
    if (startStr || endStr) return 7; // 只给了一端(另一端要等setup里算出"今天"才知道跨度)，保守按一周估
    return 1;
}

// 每天的两张人工核对表都要逐用户查首充时间/注册时间，经验耗时约2分钟/天，这里按5分钟/天预留余量，封顶3小时。
const teardownTimeoutMin = Math.max(10, Math.min(180, estimateDayCount(__ENV.START_DATE, __ENV.END_DATE) * 5));

export const options = {
    vus: 1,
    iterations: 1,
    setupTimeout: '2m',
    teardownTimeout: `${teardownTimeoutMin}m`
};

export function setup() {
    console.log(`[${TAG}] ========== 独立验证：首充分析扩展日报表 ==========`);
    console.log(`[${TAG}] 租户: ${tenantId}`);

    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${TAG}] 租户 ${tenantId} 管理员登录失败`);
    console.log(`[${TAG}] 管理员登录成功`);

    const todayDateStr = getDayRange(0, tenantId).dateStr;
    let startDate = __ENV.START_DATE || todayDateStr;
    let endDate = __ENV.END_DATE || todayDateStr;
    if (startDate > endDate) {
        console.log(`[${TAG}] 警告: START_DATE(${startDate}) 晚于 END_DATE(${endDate})，已自动交换顺序`);
        [startDate, endDate] = [endDate, startDate];
    }

    const dateList = enumerateDates(startDate, endDate);
    console.log(`[${TAG}] 查询日期范围: ${startDate} ~ ${endDate}，共 ${dateList.length} 天`);

    return { token: adminToken, dateList };
}

export default function () {
    // 纯查询脚本，不需要任何VU级别的动作，真正的查询全部放在teardown里——
    // 跟day1Seed.js同样的理由：handleSummary()不能发HTTP请求，查后台数据必须放teardown。
}

export function teardown(data) {
    const adminToken = data.token;
    const dateList = data.dateList;
    const tzOffsetMs = getTzOffsetMs(tenantId);

    console.log(`[${TAG}] ========== 开始逐天查询（共 ${dateList.length} 天，商户 ${tenantId}） ==========`);

    for (let i = 0; i < dateList.length; i++) {
        const dateStr = dateList[i];
        // dateStartTs/dateEndTs 直接接受绝对日期字符串，这正是本脚本"只传商户号+日期范围"
        // 的关键——getDayRange(daysAgo, tenantId) 只支持"相对今天的偏移天数"，不够用。
        const dRange = {
            startTime: dateStartTs(dateStr, tzOffsetMs),
            endTime: dateEndTs(dateStr, tzOffsetMs),
            dateStr
        };

        console.log(`\n${'█'.repeat(78)}`);
        console.log(`[${TAG}] ██  第 ${i + 1}/${dateList.length} 天 —— 日期: ${dateStr}（商户 ${tenantId}） ██`);
        console.log(`${'█'.repeat(78)}`);

        console.log(`\n【首充分析留存报表】原始数据（GetUserRptFirstRechargeRetentionPageList，日期=${dateStr}）：`);
        const report = fetchFirstRechargeReport(adminToken, dateStr, true);
        console.log(report ? JSON.stringify(report, null, 2) : '(未查到该日期的记录——可能当天还没有首充数据，或者报表还没更新出来)');

        const registerNoFirstRows = computeDayRegisterNoFirst(adminToken, dRange, true);
        printRegisterNoFirstTable(registerNoFirstRows, tzOffsetMs);

        const dayStats = computeDayNoRepay(adminToken, dRange, true);
        printNoRepayTable(dayStats.noRepayRows, tzOffsetMs);

        // 次日维度(nextDayRecharge系列，等价于报表的isretention2)——2026-12-31用户
        // 反馈"这个验证的次日无复充没有验证吧"后补充，复用 dayStats 里已经算出的
        // D日首充用户群体(firstPayers)，不重新查一遍。
        const nextDayStats = computeNextDayRepay(adminToken, dRange, dayStats, true);
        printNextDayNoRepayTable(nextDayStats.nextDayNoRepayRows, tzOffsetMs, nextDayStats.nextDayDataAvailable);

        // 核心：不是把报表JSON原样打印就算验证完了——这里用独立于该报表接口的数据源
        // （全站Payed订单+逐用户GetUserDetail.firstRechargeTime重新算）跟报表的
        // "当日首充人数/金额、当日复充人数/金额、两个留存率 + 次日复充人数/金额、
        // 两个留存率、次日无复充人数"逐项比对，才是真正的验证。
        const crossCheckRows = printReportCrossCheck(report, dayStats, nextDayStats);

        // 次日(D+1自然日)尚未真正结束时，不展示"总计:X人"这种看似确定的表格——那是
        // nextDayDataAvailable=false 时的假阳性(次日没发生≠无复充)，2026-12-31用户反馈
        // 后已在 computeNextDayRepay 里修复；这里改用 kind='text' 的提示性section。
        const nextDayNoRepaySection = nextDayStats.nextDayDataAvailable
            ? {
                heading: '【报表③】次日无复充',
                kind: 'table',
                columns: ['会员ID', '首充日期', '首充金额', '注册日期时间'],
                rows: nextDayStats.nextDayNoRepayRows.map((r) => [
                    r.userId,
                    formatTs(r.firstRechargeTime, tzOffsetMs),
                    r.firstRechargeAmount,
                    formatTs(r.registerTime, tzOffsetMs),
                ]),
                totalLabel: '总计',
                totalValue: `${nextDayStats.nextDayNoRepayRows.length} 人`,
            }
            : {
                heading: '【报表③】次日无复充',
                kind: 'text',
                text: '次日尚未结束，数据暂不可核验（跳过，不是"0人无复充"）',
            };

        // 把本天的留存报表原始JSON + 两张人工核对表 + 独立核验对比表再打一条
        // ##REPORT## 结构化 marker——内容跟上面的 console.log 完全一样，只是
        // 多一份结构化数据，供 scriptHub Web 面板"报表结果"按钮美观展示，
        // 不需要跟上面滚动的原始日志流混在一起看（用户原话"混在日志一起看着
        // 真的很难受"）。按天各打一条，前端天然按天分块。
        reportResult({
            title: `${dateStr}（商户 ${tenantId}）`,
            sections: [
                {
                    heading: '首充分析留存报表原始数据',
                    kind: 'json',
                    json: report || { note: '未查到该日期的记录——可能当天还没有首充数据，或者报表还没更新出来' },
                },
                {
                    heading: '【报表①】当日注册未首充',
                    kind: 'table',
                    columns: ['会员ID', '注册日期时间'],
                    rows: registerNoFirstRows.map((r) => [r.userId, formatTs(r.registerTime, tzOffsetMs)]),
                    totalLabel: '总计',
                    totalValue: `${registerNoFirstRows.length} 人`,
                },
                {
                    heading: '【报表②】当日无复充',
                    kind: 'table',
                    columns: ['会员ID', '首充日期', '首充金额', '注册日期时间'],
                    rows: dayStats.noRepayRows.map((r) => [
                        r.userId,
                        formatTs(r.firstRechargeTime, tzOffsetMs),
                        r.firstRechargeAmount,
                        formatTs(r.registerTime, tzOffsetMs),
                    ]),
                    totalLabel: '总计',
                    totalValue: `${dayStats.noRepayRows.length} 人`,
                },
                nextDayNoRepaySection,
                {
                    heading: '【独立核验】报表接口字段 vs 脚本独立统计',
                    kind: 'table',
                    columns: ['字段', '报表值', '独立统计值', '核验结果'],
                    rows: crossCheckRows,
                },
            ],
        });
    }

    console.log(`\n[${TAG}] ========== 全部 ${dateList.length} 天查询结束 ==========`);
}

export function handleSummary() {
    return {
        stdout:
            `\n[${TAG}] 验证脚本执行完毕（商户 ${tenantId}）。\n` +
            '上面按天分隔打印的留存报表原始JSON + 两张人工核对表 + 独立核验对比表，可直接拿去跟后台导出的Excel做人工交叉核验。\n'
    };
}
