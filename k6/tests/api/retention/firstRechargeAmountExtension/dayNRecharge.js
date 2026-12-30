/**
 * 首充分析扩展(STORY #2377) —— DayN 复充脚本
 *
 * 读取 Day1 落盘的账号名单(state/accounts_<TENANT_ID>.ndjson)，按参与率筛选
 * 部分账号执行复充(级联：PARTICIPATION_RATE参与第1笔 → 50%再充第2笔 → 20%再充第3笔)，
 * 直接调 hybridRecharge 充值——不走 retentionService.js/batchRecharge 那套
 * "50%概率挂单不审核"的设计(会制造判定噪音，不符合本次验证目标)。
 *
 * 状态文件里不保存 userToken（Day1与DayN间隔≥1天，旧token早已过期），复充前
 * 统一用 loginOrResetFished 重新登录（账号密码固定是标准密码，详见 day1Seed.js
 * 注册时不传password走eventIdentityRegister默认值'qwer1234'，与此一致）。
 *
 * teardown() 核心交付物：打印 Day1 那天的首充分析留存报表原始JSON
 * (GetUserRptFirstRechargeRetentionPageList)，供人工核对新增的"充值金额+
 * 金额留存率"两个字段——脚本不自己解析判断对错，只负责查全量数据+原样打印。
 * 附带打印"今天"的当日注册未首充/当日无复充两张表(DayN当天通常不产生新注册/
 * 新首充，预期多为空表，仅为与Day1逻辑保持一致，便于与其他并行测试的噪音核对)。
 *
 * 使用方法：
 *   k6p -e TENANT_ID=3004 -e DAYS_AGO=1 dayNRecharge.js   # 次日复充(Day1是1天前)
 *   k6p -e TENANT_ID=3004 -e DAYS_AGO=2 dayNRecharge.js   # 第3天复充(Day1是2天前)
 *
 * 参数：
 *   TENANT_ID             租户ID（必需）
 *   DAYS_AGO              Day1(首充那天)距今天数（默认1=次日复充）
 *   PARTICIPATION_RATE    参与复充概率（默认0.8=80%）
 */

import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { ENV_CONFIG } from '../../../../config/envconfig.js';
import { loginOrResetFished } from '../../groupRechargeWithdrawReport/oldMemberFisher.js';
import { hybridRecharge } from '../../recharge/rechargeService.js';
import {
    TAG,
    getTzOffsetMs,
    getDayRange,
    getFirstRechargeTime,
    fetchFirstRechargeReport,
    emitAccountRecord,
    computeDayRegisterNoFirst,
    computeDayNoRepay,
    printRegisterNoFirstTable,
    printNoRepayTable
} from './common.js';

const rechargeSuccessCounter = new Counter('dn_recharge_success');
const rechargeFailedCounter = new Counter('dn_recharge_failed');

const tenantId = __ENV.TENANT_ID || String(ENV_CONFIG.TENANTID);
const daysAgo = __ENV.DAYS_AGO ? parseInt(__ENV.DAYS_AGO) : 1;
const participationRate = __ENV.PARTICIPATION_RATE ? parseFloat(__ENV.PARTICIPATION_RATE) : 0.8;

// init阶段(模块顶层)读取Day1落盘的账号名单；k6沙箱限制 open() 不能在 default() 函数体内调用
const stateFileRaw = open(`./state/accounts_${tenantId}.ndjson`);
const allAccounts = stateFileRaw.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));

export const options = {
    scenarios: {
        dayN: {
            executor: 'per-vu-iterations',
            vus: Math.max(allAccounts.length, 1),
            iterations: 1,
            maxDuration: '120m'
        }
    }
};

let _stats = {
    tenantId,
    daysAgo,
    total: allAccounts.length,
    participating: 0,
    skipped: 0,
    rechargeSuccess: 0,
    rechargeFailed: 0,
    singleRecharge: 0,
    doubleRecharge: 0,
    tripleRecharge: 0,
    totalAmount: 0
};

export function setup() {
    console.log(`[${TAG}] ========== DayN 复充：首充分析扩展 ==========`);
    console.log(`[${TAG}] 租户: ${tenantId}，状态文件共 ${allAccounts.length} 个账号，参与率 ${(participationRate * 100).toFixed(0)}%`);

    if (allAccounts.length === 0) {
        throw new Error(`[${TAG}] state/accounts_${tenantId}.ndjson 为空或不存在，请先跑 day1Seed.js + day1SeedRunner.js`);
    }

    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${TAG}] 租户 ${tenantId} 管理员登录失败`);
    console.log(`[${TAG}] 管理员登录成功`);

    return { token: adminToken };
}

export default function (data) {
    if (__ITER === 0) {
        sleep((__VU - 1) * 3);
    }

    const idx = __VU - 1;
    const oldRecord = allAccounts[idx];
    if (!oldRecord) return;

    const adminToken = data.token;
    const todayRange = getDayRange(0, tenantId);
    const logTag = `VU${__VU}-${oldRecord.account}`;

    if (Math.random() >= participationRate) {
        console.log(`[${TAG}] [${logTag}] 本次不参与复充`);
        _stats.skipped++;
        return;
    }
    _stats.participating++;

    const loginResult = loginOrResetFished(adminToken, oldRecord.account, oldRecord.userId, true);
    const userToken = loginResult && loginResult.token;
    if (!userToken) {
        console.error(`[${TAG}] [${logTag}] 登录失败，跳过`);
        _stats.rechargeFailed++;
        rechargeFailedCounter.add(1);
        return;
    }

    const newLogs = [];
    const amount1 = 2000 + Math.floor(Math.random() * 3001);
    const result1 = hybridRecharge({ userToken, adminToken, userId: oldRecord.userId, amount: amount1, forceTenant: true });
    if (!result1.success) {
        console.error(`[${TAG}] [${logTag}] 第1笔复充失败`);
        _stats.rechargeFailed++;
        rechargeFailedCounter.add(1);
        return;
    }
    console.log(`[${TAG}] [${logTag}] 第1笔复充成功，金额: ${result1.amount}`);
    _stats.rechargeSuccess++;
    _stats.totalAmount += result1.amount;
    rechargeSuccessCounter.add(1);
    newLogs.push({ date: todayRange.dateStr, action: 'recharge', amount: result1.amount, success: true });

    let rechargeCount = 1;
    if (Math.random() < 0.5) {
        sleep(3);
        const amount2 = 2000 + Math.floor(Math.random() * 3001);
        const result2 = hybridRecharge({ userToken, adminToken, userId: oldRecord.userId, amount: amount2, forceTenant: true });
        if (result2.success) {
            console.log(`[${TAG}] [${logTag}] 第2笔复充成功，金额: ${result2.amount}`);
            _stats.totalAmount += result2.amount;
            newLogs.push({ date: todayRange.dateStr, action: 'recharge', amount: result2.amount, success: true });
            rechargeCount++;

            if (Math.random() < 0.2) {
                sleep(3);
                const amount3 = 2000 + Math.floor(Math.random() * 3001);
                const result3 = hybridRecharge({ userToken, adminToken, userId: oldRecord.userId, amount: amount3, forceTenant: true });
                if (result3.success) {
                    console.log(`[${TAG}] [${logTag}] 第3笔复充成功，金额: ${result3.amount}`);
                    _stats.totalAmount += result3.amount;
                    newLogs.push({ date: todayRange.dateStr, action: 'recharge', amount: result3.amount, success: true });
                    rechargeCount++;
                }
            }
        }
    }

    if (rechargeCount === 1) _stats.singleRecharge++;
    else if (rechargeCount === 2) _stats.doubleRecharge++;
    else _stats.tripleRecharge++;

    sleep(2);
    const frt = getFirstRechargeTime(adminToken, oldRecord.userId);
    if (frt === 0) {
        console.error(`[${TAG}] [${logTag}] 核验异常：复充成功但 firstRechargeTime 仍为0`);
    }

    emitAccountRecord({ ...oldRecord, dailyLog: [...(oldRecord.dailyLog || []), ...newLogs] });
}

export function teardown(data) {
    const adminToken = data.token;
    const tzOffsetMs = getTzOffsetMs(tenantId);
    const baseRange = getDayRange(daysAgo, tenantId);
    const todayRange = getDayRange(0, tenantId);

    console.log(`[${TAG}] ========== teardown：DayN 验证（首充基准日: ${baseRange.dateStr}，今天: ${todayRange.dateStr}） ==========`);

    const report = fetchFirstRechargeReport(adminToken, baseRange.dateStr, true);
    console.log(`\n【首充分析留存报表 原始返回】查询日期=${baseRange.dateStr}`);
    console.log(report ? JSON.stringify(report, null, 2) : '(未查到该日期的记录，请确认 Day1 当天确实有首充发生)');
    console.log('以上为后台接口 GetUserRptFirstRechargeRetentionPageList 原始返回，请对照后台页面人工核对"充值金额"/"金额留存率"字段。\n');

    console.log(`[${TAG}] 附：今天(${todayRange.dateStr})的"当日注册未首充"/"当日无复充"扫描（本脚本通常不产生新注册/新首充，预期多为空表）`);
    const registerNoFirstRows = computeDayRegisterNoFirst(adminToken, todayRange, true);
    printRegisterNoFirstTable(registerNoFirstRows, tzOffsetMs);
    const noRepayRows = computeDayNoRepay(adminToken, todayRange, true);
    printNoRepayTable(noRepayRows, tzOffsetMs);

    console.log(`[${TAG}] ========== teardown 完成 ==========`);
}

export function handleSummary() {
    const lines = [
        '',
        '┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓',
        '┃              📊 DayN 复充报表（首充分析扩展）                 ┃',
        '┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┳━━━━━━━━━━━━━━━━━━━━━━━━━━━┫',
        `┃ 租户ID                           ┃ ${String(_stats.tenantId).padEnd(25)} ┃`,
        `┃ DAYS_AGO(Day1距今天数)           ┃ ${String(_stats.daysAgo).padEnd(25)} ┃`,
        `┃ 状态文件账号总数                 ┃ ${String(_stats.total).padEnd(25)} ┃`,
        `┃ 参与复充(${(participationRate * 100).toFixed(0)}%)                    ┃ ${String(_stats.participating).padEnd(25)} ┃`,
        `┃ 跳过                             ┃ ${String(_stats.skipped).padEnd(25)} ┃`,
        `┃ 复充成功                         ┃ ${String(_stats.rechargeSuccess).padEnd(25)} ┃`,
        `┃ 复充失败                         ┃ ${String(_stats.rechargeFailed).padEnd(25)} ┃`,
        `┃ 单笔复充用户                     ┃ ${String(_stats.singleRecharge).padEnd(25)} ┃`,
        `┃ 双笔复充用户                     ┃ ${String(_stats.doubleRecharge).padEnd(25)} ┃`,
        `┃ 三笔复充用户                     ┃ ${String(_stats.tripleRecharge).padEnd(25)} ┃`,
        `┃ 总充值金额                       ┃ ${String(_stats.totalAmount.toFixed(2)).padEnd(25)} ┃`,
        '┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┻━━━━━━━━━━━━━━━━━━━━━━━━━━━┛',
        '',
        '注：k6多VU并行场景下上表数字可能不完全准确(每VU独立JS上下文)，仅供粗略参考，',
        '真正的核验依据是上方 teardown 阶段打印的留存报表原始JSON + 两张人工核对表。',
        ''
    ];
    return { stdout: lines.join('\n') };
}
