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
 * 两张人工核对表 + 留存报表原始JSON + 独立核验对比表改由独立验证脚本
 * dailyReportVerify.js 核验（跟 day1Seed.js 同样的改法，不依赖本次复充流程）；
 * 本脚本 teardown() 只打印从 Day1(首充那天) 到今天的调用命令提示，一次跑完
 * 可以顺带看到期间每一天的留存率变化（isretention2/3/...）。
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
    getDayRange,
    getFirstRechargeTime,
    emitAccountRecord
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
    },
    // teardown()现在只打印调用提示，本身很轻量；setupTimeout同理。调大是为了
    // 统一预留余量，不是因为已观察到超时。
    setupTimeout: '10m',
    teardownTimeout: '2m'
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

export function teardown() {
    const baseRange = getDayRange(daysAgo, tenantId);
    const todayRange = getDayRange(0, tenantId);

    console.log(`[${TAG}] ========== DayN 复充完成（首充基准日: ${baseRange.dateStr}，今天: ${todayRange.dateStr}） ==========`);
    console.log(`[${TAG}] 两张人工核对表 + 留存报表原始JSON 改由独立验证脚本核验（从首充日到今天整段区间，可一次看到期间每天的留存率变化）：`);
    console.log(`[${TAG}]   k6p -e TENANT_ID=${tenantId} -e START_DATE=${baseRange.dateStr} -e END_DATE=${todayRange.dateStr} k6/tests/api/retention/firstRechargeAmountExtension/dailyReportVerify.js`);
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
        '真正的核验依据是上方 teardown 阶段打印的调用命令——复制执行 dailyReportVerify.js',
        '即可核验留存报表原始JSON + 两张人工核对表 + 独立核验对比表。',
        ''
    ];
    return { stdout: lines.join('\n') };
}
