/**
 * 首充分析扩展(STORY #2377) —— Day1 造数脚本
 *
 * 人群构成（用户明确要求，详见 common.js 头注释）：
 *   - NEW_REG_COUNT(默认40) 个全新注册会员：模拟"注册日=首充日"
 *   - VIP0_COUNT(默认40) 个VIP0老会员：模拟"注册日≠首充日"（不事前剔除已充值的）
 *
 * 充值节奏（两条分支分别设计，目的是让"当日无复充"表有正反例可供人工核对）：
 *   - 新注册：10%完全不充值(→当日注册未首充表会有样本) → 90%充第1次 → 其中50%只充1笔
 *     (→进"当日无复充"表) → 另外50%再充第2笔(不进该表) → 其中20%再充第3笔
 *   - VIP0老会员：不做"跳过首充"分支(用户原话"进行后续的充值，复充")，100%充第1笔，
 *     其余级联比例跟新注册一致(50%只充1笔 / 50%再充第2笔，其中20%再充第3笔)
 *
 * 每个人充值完成后独立核验 GetUserDetail.firstRechargeTime，打上 judgedAs 标记
 * (firstCharge/repeatCharge/failed/skipped)，详见 common.js 的 emitAccountRecord 注释。
 *
 * 报表核验已独立成 dailyReportVerify.js（用户要求"验证脚本只需要传入商户号和
 * 日期"，不依赖本脚本的 state/造数流程，可对任意历史日期单独反复核验），本脚本
 * teardown() 不再内嵌打印两张人工核对表，仅给出该脚本的调用提示。
 *
 * 使用方法：
 *   k6p -e TENANT_ID=3004 day1Seed.js
 *   k6p -e TENANT_ID=3004 -e NEW_REG_COUNT=40 -e VIP0_COUNT=40 day1Seed.js
 *
 * 参数：
 *   TENANT_ID      租户ID（必需）
 *   NEW_REG_COUNT  全新注册会员数量（默认40）
 *   VIP0_COUNT     VIP0老会员数量（默认40）
 *   PACKAGE_TYPE   埋点包类型（可选，不传则用租户专属配置）
 *   INVITE_CODE    邀请码（可选，覆盖配置文件）
 *   COUNTRY_CODE   手机号区号（默认91）
 */

import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../../config/envconfig.js';
import { getEventConfig } from '../../../../config/eventRegisterConfig.js';
import { eventIdentityRegister } from '../../login/register.test.js';
import { generateRandomPhone } from '../../../utils/accountGeneratorFaker.js';
import { hybridRecharge } from '../../recharge/rechargeService.js';
import {
    TAG,
    getDayRange,
    getFirstRechargeTime,
    fetchVip0OldMembers,
    emitAccountRecord
} from './common.js';

const regSuccessCounter = new Counter('d1_reg_success');
const vip0RechargeCounter = new Counter('d1_vip0_recharge_success');
const judgedFirstChargeCounter = new Counter('d1_judged_first_charge');
const judgedRepeatChargeCounter = new Counter('d1_judged_repeat_charge');

const tenantId = __ENV.TENANT_ID || String(ENV_CONFIG.TENANTID);
const newRegCount = __ENV.NEW_REG_COUNT ? parseInt(__ENV.NEW_REG_COUNT) : 40;
const vip0Count = __ENV.VIP0_COUNT ? parseInt(__ENV.VIP0_COUNT) : 40;
const packageType = __ENV.PACKAGE_TYPE || '';

const scenarioConfig = getEventConfig(tenantId, packageType);
const finalInviteCode = __ENV.INVITE_CODE || scenarioConfig.inviteCode;

export const options = {
    scenarios: {
        day1: {
            executor: 'per-vu-iterations',
            vus: newRegCount + vip0Count,
            iterations: 1,
            maxDuration: '120m'
        }
    },
    // setup()里fetchVip0OldMembers对每个VIP0老会员逐个做"标准密码登录失败→
    // 后台重置密码→再登录"(约10-15秒/人)，40人规模下整体耗时可达6-10分钟，
    // 远超k6默认60秒的setupTimeout（会直接导致setup超时、整个run失败退出）。
    // teardown()里两张人工核对表要逐个核验firstRechargeTime，80人规模下
    // 也有逼近默认60秒teardownTimeout的风险，一并调大。
    setupTimeout: '20m',
    teardownTimeout: '10m'
};

let _stats = {
    tenantId,
    newRegCount,
    vip0Count,
    regSuccess: 0,
    vip0RechargeSuccess: 0,
    judgedFirstCharge: 0,
    judgedRepeatCharge: 0,
    judgedFailed: 0,
    skipped: 0
};

export function setup() {
    console.log(`[${TAG}] ========== Day1 造数：首充分析扩展 ==========`);
    console.log(`[${TAG}] 租户: ${tenantId}，全新注册: ${newRegCount} 人，VIP0老会员: ${vip0Count} 人`);
    console.log(`[${TAG}] 包类型: ${scenarioConfig.desc}，邀请码: ${finalInviteCode || '(无)'}`);

    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${TAG}] 租户 ${tenantId} 管理员登录失败`);
    console.log(`[${TAG}] 管理员登录成功`);

    // Day1首次筛选VIP0老会员：excludeAccounts传空数组，因为此时新注册的40人还不存在
    const vip0Members = fetchVip0OldMembers(adminToken, [], vip0Count, true);
    if (vip0Members.length < vip0Count) {
        console.warn(`[${TAG}] VIP0老会员只筛到 ${vip0Members.length}/${vip0Count} 个，实际造数人数会相应减少`);
    }

    const envConfig = getEnvByTenantId(tenantId);
    return { token: adminToken, envConfig, vip0Members, tenantId };
}

/** 50%充第2笔(其中20%再充第3笔)；返回本次(不含首笔)实际新增的充值笔数 */
function cascadeExtraRecharge(userToken, adminToken, userId, logTag) {
    if (Math.random() >= 0.5) return [];
    sleep(3);
    const amount2 = 2000 + Math.floor(Math.random() * 3001);
    const result2 = hybridRecharge({ userToken, adminToken, userId, amount: amount2, forceTenant: true });
    if (!result2.success) {
        console.error(`[${TAG}] [${logTag}] 第2笔充值失败`);
        return [];
    }
    console.log(`[${TAG}] [${logTag}] 第2笔充值成功，金额: ${result2.amount}`);
    const extra = [{ action: 'recharge', amount: result2.amount, success: true }];

    if (Math.random() >= 0.2) return extra;
    sleep(3);
    const amount3 = 2000 + Math.floor(Math.random() * 3001);
    const result3 = hybridRecharge({ userToken, adminToken, userId, amount: amount3, forceTenant: true });
    if (!result3.success) {
        console.error(`[${TAG}] [${logTag}] 第3笔充值失败`);
        return extra;
    }
    console.log(`[${TAG}] [${logTag}] 第3笔充值成功，金额: ${result3.amount}`);
    extra.push({ action: 'recharge', amount: result3.amount, success: true });
    return extra;
}

/** 充值完成后独立核验 firstRechargeTime，判定 judgedAs 并累加统计 */
function judgeAfterRecharge(adminToken, userId, dRange, logTag) {
    sleep(2);
    const frt = getFirstRechargeTime(adminToken, userId);
    if (frt === 0) {
        console.error(`[${TAG}] [${logTag}] 核验 firstRechargeTime 仍为0，判定 failed`);
        _stats.judgedFailed++;
        return 'failed';
    }
    if (frt >= dRange.startTime && frt <= dRange.endTime) {
        judgedFirstChargeCounter.add(1);
        _stats.judgedFirstCharge++;
        return 'firstCharge';
    }
    console.log(`[${TAG}] [${logTag}] firstRechargeTime=${frt} 早于今天范围，判定 repeatCharge（老复充用户）`);
    judgedRepeatChargeCounter.add(1);
    _stats.judgedRepeatCharge++;
    return 'repeatCharge';
}

export default function (data) {
    if (__ITER === 0) {
        sleep((__VU - 1) * 5);
    }

    const dRange = getDayRange(0, tenantId);
    const isNewReg = __VU <= newRegCount;

    if (isNewReg) {
        runNewRegFlow(data, dRange);
    } else {
        runVip0Flow(data, dRange);
    }
}

function runNewRegFlow(data, dRange) {
    const logTag = `VU${__VU}-newReg`;
    const countryCode = __ENV.COUNTRY_CODE || '91';
    const userName = generateRandomPhone(countryCode);
    const tiktokDomain = scenarioConfig.registerDomain || data.envConfig.BASE_DESK_URL;

    console.log(`[${TAG}] [${logTag}] 注册账号: ${userName}`);
    const registerResult = eventIdentityRegister(userName, data, {
        pixelId: scenarioConfig.pixelId,
        eventConfigId: scenarioConfig.id,
        packageName: scenarioConfig.packageName,
        inviteCode: finalInviteCode,
        registerUrl: tiktokDomain,
        customFrontUrl: tiktokDomain
    });

    if (!registerResult || registerResult.code !== 0) {
        console.error(`[${TAG}] [${logTag}] 注册失败: ${userName}`);
        return;
    }
    regSuccessCounter.add(1);
    _stats.regSuccess++;

    const userToken = registerResult.data.token;
    const userId = registerResult.data.userId;
    const adminToken = data.token;
    const registerTime = Date.now();

    const baseRecord = { userId, account: userName, role: 'newReg', tenantId, seedDate: dRange.dateStr, registerTime };

    // 10% 完全不充值 —— 制造"当日注册未首充"表的样本
    if (Math.random() >= 0.9) {
        console.log(`[${TAG}] [${logTag}] 跳过充值（10%概率，制造当日注册未首充样本）`);
        _stats.skipped++;
        emitAccountRecord({ ...baseRecord, dailyLog: [{ date: dRange.dateStr, action: 'skipped', success: false }] });
        return;
    }

    const amount1 = 2000 + Math.floor(Math.random() * 3001);
    const result1 = hybridRecharge({ userToken, adminToken, userId, amount: amount1, forceTenant: true });
    if (!result1.success) {
        console.error(`[${TAG}] [${logTag}] 第1笔充值失败`);
        emitAccountRecord({ ...baseRecord, dailyLog: [{ date: dRange.dateStr, action: 'firstCharge', success: false, judgedAs: 'failed' }] });
        _stats.judgedFailed++;
        return;
    }
    console.log(`[${TAG}] [${logTag}] 第1笔充值成功，金额: ${result1.amount}`);

    const extraLogs = cascadeExtraRecharge(userToken, adminToken, userId, logTag);
    const judgedAs = judgeAfterRecharge(adminToken, userId, dRange, logTag);

    emitAccountRecord({
        ...baseRecord,
        dailyLog: [{ date: dRange.dateStr, action: 'firstCharge', amount: result1.amount, success: true, judgedAs }, ...extraLogs.map(l => ({ date: dRange.dateStr, ...l }))]
    });
}

function runVip0Flow(data, dRange) {
    const idx = __VU - newRegCount - 1;
    const member = data.vip0Members[idx];
    if (!member) {
        console.warn(`[VU${__VU}] 没有分配到VIP0老会员(筛选数量不足)，本VU跳过`);
        return;
    }
    const logTag = `VU${__VU}-vip0(${member.account})`;
    const { userId, account, registerTime, userToken } = member;
    const adminToken = data.token;

    const baseRecord = { userId, account, role: 'vip0Old', tenantId, seedDate: dRange.dateStr, registerTime };

    console.log(`[${TAG}] [${logTag}] VIP0老会员首笔充值`);
    const amount1 = 2000 + Math.floor(Math.random() * 3001);
    const result1 = hybridRecharge({ userToken, adminToken, userId, amount: amount1, forceTenant: true });
    if (!result1.success) {
        console.error(`[${TAG}] [${logTag}] 第1笔充值失败`);
        emitAccountRecord({ ...baseRecord, dailyLog: [{ date: dRange.dateStr, action: 'firstCharge', success: false, judgedAs: 'failed' }] });
        _stats.judgedFailed++;
        return;
    }
    console.log(`[${TAG}] [${logTag}] 第1笔充值成功，金额: ${result1.amount}`);
    vip0RechargeCounter.add(1);
    _stats.vip0RechargeSuccess++;

    const extraLogs = cascadeExtraRecharge(userToken, adminToken, userId, logTag);
    const judgedAs = judgeAfterRecharge(adminToken, userId, dRange, logTag);

    emitAccountRecord({
        ...baseRecord,
        dailyLog: [{ date: dRange.dateStr, action: 'firstCharge', amount: result1.amount, success: true, judgedAs }, ...extraLogs.map(l => ({ date: dRange.dateStr, ...l }))]
    });
}

export function teardown() {
    const dRange = getDayRange(0, tenantId);
    console.log(`[${TAG}] ========== Day1 造数完成（${dRange.dateStr}） ==========`);
    console.log(`[${TAG}] 两张人工核对表 + 留存报表原始JSON 改由独立验证脚本核验（支持任意时间范围，不依赖本次造数流程）：`);
    console.log(`[${TAG}]   k6p -e TENANT_ID=${tenantId} -e START_DATE=${dRange.dateStr} -e END_DATE=${dRange.dateStr} k6/tests/api/retention/firstRechargeAmountExtension/dailyReportVerify.js`);
}

export function handleSummary() {
    const lines = [
        '',
        '┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓',
        '┃              📊 Day1 造数报表（首充分析扩展）                 ┃',
        '┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┳━━━━━━━━━━━━━━━━━━━━━━━━━━━┫',
        `┃ 租户ID                           ┃ ${String(_stats.tenantId).padEnd(25)} ┃`,
        `┃ 计划全新注册                     ┃ ${String(_stats.newRegCount).padEnd(25)} ┃`,
        `┃ 计划VIP0老会员                   ┃ ${String(_stats.vip0Count).padEnd(25)} ┃`,
        `┃ 新注册成功数                     ┃ ${String(_stats.regSuccess).padEnd(25)} ┃`,
        `┃ VIP0老会员充值成功数             ┃ ${String(_stats.vip0RechargeSuccess).padEnd(25)} ┃`,
        `┃ 新注册主动跳过充值(10%)          ┃ ${String(_stats.skipped).padEnd(25)} ┃`,
        `┃ 核验判定=真首充(firstCharge)     ┃ ${String(_stats.judgedFirstCharge).padEnd(25)} ┃`,
        `┃ 核验判定=实为复充(repeatCharge)  ┃ ${String(_stats.judgedRepeatCharge).padEnd(25)} ┃`,
        `┃ 核验判定=失败(failed)            ┃ ${String(_stats.judgedFailed).padEnd(25)} ┃`,
        '┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┻━━━━━━━━━━━━━━━━━━━━━━━━━━━┛',
        '',
        '说明：两张人工核对表（当日注册未首充 / 当日无复充）+ 留存报表原始JSON 已改由',
        '独立验证脚本 dailyReportVerify.js 核验，上方 teardown 阶段日志里有现成的调用命令，',
        '复制执行后即可打印【报表①】【报表②】及含"当日首充/复充人数、金额、留存率"的',
        '独立核验对比表，拿去跟后台导出的Excel做人工交叉核对。',
        ''
    ];
    return { stdout: lines.join('\n') };
}
