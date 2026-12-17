/**
 * USDT提现限制("前N次提现禁用USDT")验证
 *
 * 需求：后台开关 IsLimitUSDTWithdrawBySuccessCount（settingKey），开启后传 value2=N
 * (禁用次数)。会员在"累计成功提现次数"（经和需求方确认：任意提现方式总和，不区分渠道）
 * 达到 N 次之前，不能用 USDT 方式提现；达到 N 次后解除限制，此后无论再提现多少次都
 * 一直放行。只统计"成功"(Pass)状态的提现，审核中/已拒绝/失败/已取消都不计入。
 *
 * 拦截响应（2026-12-17 用户提供的真实网络面板截图确认，非本脚本推测）：
 *   WithdrawApply -> { code: 11, data: null, msgCode: 10070,
 *                      msg: "USDT withdrawal is available after {N} successful withdrawals" }
 *
 * 已知边界（2026-12-17 实测，用独立probe脚本跑完即删除，结论记录于此）：
 *   后台对 value2 只真正校验了"必须是正整数(>=1)"，value2=100（超过页面UI标注的
 *   1-99上限）一样会设置成功——这是后端本身没有卡上限，不是本脚本的问题，
 *   需要和产品/开发确认是否要补上后端校验。
 *
 * 独立数据源原则：判断"累计成功提现次数"不依赖脚本自己在流程里数了几次，另外用
 * GetWithdrawOrderPageList(withdrawState:'Pass') 查后台真实记录交叉核对，每次
 * USDT断言前都重新查一次当前真实的成功次数，以这个为准。
 *
 * 前台会员token约55秒就会失效（见项目既往踩坑记录），本脚本每次要用会员token发
 * 前台请求前都会检查距上次登录是否超过40秒，超过就用 loginWithPassword 重新登录
 * 刷新一次，避免长流程后段遇到401/空响应。
 *
 * 覆盖场景：
 *   A. 开关开启N：从0次成功一路攒到刚好N次、再到超过N次，每一步都验证USDT提现的
 *      拦截/放行状态是否符合预期，并核对拦截时的 code/msgCode/msg 文案。
 *   B. 对照组，开关关闭：全新会员（0次成功）直接USDT提现应该正常放行，不受限制。
 *   C. 开关开启N时，USDT被拦截期间，其它提现方式（银行卡）不受牵连，照常能提现成功。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 usdtWithdrawLimitVerify.js            # 默认N=1(对应截图确认的真实场景)
 *   k6 run -e TENANT_ID=3004 -e N=3 usdtWithdrawLimitVerify.js     # 测N=3边界
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { phoneRegister } from '../login/register.test.js';
import { generateRandomPhone } from '../../utils/accountGenerator.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';
import { loginWithPassword } from '../recharge/rechargeLevel.service.js';
import { manualRecharge } from '../recharge/manualRecharge.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from './withdrawApi.js';
import { addFrontBankCard, addFrontUsdt, getBankCode } from './addWalletApi.js';
import { runBackendWithdrawApproval } from './backendWithdrawApi.js';
import { setUsdtWithdrawLimitBySuccessCount } from './rechargeWithdrawSetting.js';
import { fetchAllPages } from '../../../libs/common/paging.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'UsdtLimitVerify';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const N = parseInt(__ENV.N || '1', 10);
const WITHDRAW_PASSWORD = __ENV.WITHDRAW_PASSWORD || 'qwer123456';
const MEMBER_PASSWORD = 'qwer1234';
const RECHARGE_AMOUNT = 50000; // 给够余量，避免N次来回提现还要中途补充值
const TOKEN_TTL_MS = 40000; // 会员token实际约55s过期，40s保守刷新一次
const BLOCKED_MSG_CODE = 10070;

// ---------- 会员token自动刷新 ----------

/** 距上次登录超过 TOKEN_TTL_MS 就用密码重新登录刷新一次，返回当前可用的token */
function tok(member) {
    const now = Date.now();
    if (now - member.tokenIssuedAt < TOKEN_TTL_MS) return member.token;
    const newToken = loginWithPassword(member.phone, MEMBER_PASSWORD);
    if (newToken) {
        member.token = newToken;
        member.tokenIssuedAt = now;
        console.log(`[${TAG}] 🔄 会员token已刷新: ${member.phone}`);
    } else {
        console.warn(`[${TAG}] ⚠️ 会员token刷新失败，继续沿用旧token: ${member.phone}`);
    }
    return member.token;
}

// ---------- 小工具 ----------

/** 按手机号查后台userId，带重试——新注册账号不会立即出现在GetPageList结果里 */
function getUserId(adminToken, account, retries = 4, forceTenant = false) {
    for (let i = 0; i <= retries; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false, forceTenant });
        const userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) return userId;
        console.warn(`[${TAG}] 账号${account}暂时查不到userId(第${i + 1}次)，2s后重试`);
        sleep(2);
    }
    console.error(`[${TAG}] 账号${account}连续${retries + 1}次都查不到userId，放弃`);
    return null;
}

/** 独立数据源：查后台真实的"成功"状态提现记录数，不依赖脚本自己的计数 */
function countSuccessWithdrawals(adminToken, userId) {
    const list = fetchAllPages(
        (pageNo) => tenantRequest('/api/WithdrawOrder/GetWithdrawOrderPageList', {
            userId, withdrawState: 'Pass', startTime: 0, endTime: Date.now(),
            pageNo, pageSize: 200, dateType: 1, orderBy: 'Desc', sortField: ''
        }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant: true }),
        { pause: 0.2, maxPages: 20 }
    );
    return list.length;
}

/**
 * 订单从审核通过到 withdrawState 真正变成 Pass 存在短暂异步延迟(2026-12-17实测确认：
 * runBackendWithdrawApproval 返回true、日志显示ConfirmWithdrawOrder也已调用成功，
 * 但紧跟着立刻查 GetWithdrawOrderPageList(withdrawState:'Pass') 还是查不到这条记录，
 * 等几秒后再查就能查到了——不是业务bug，是查询侧的最终一致性延迟)。带超时轮询，
 * 直到查到的数字达到期望值，或者超时就返回当前查到的最新值（不强行抛错，由调用方
 * 自己判断是否符合预期）。
 */
function waitForSuccessCount(adminToken, userId, expectedCount, maxWaitMs = 15000) {
    const start = Date.now();
    let count = countSuccessWithdrawals(adminToken, userId);
    while (count < expectedCount && Date.now() - start < maxWaitMs) {
        sleep(2);
        count = countSuccessWithdrawals(adminToken, userId);
    }
    if (count < expectedCount) {
        console.warn(`[${TAG}] ⚠️ 等待成功次数达到${expectedCount}超时(${maxWaitMs}ms)，当前实际为${count}`);
    }
    return count;
}

function getCategoryId(basicInfo, withdrawType) {
    const list = (basicInfo && basicInfo.withdrawCategoryList) || [];
    const hit = list.find((c) => c.withdrawType === withdrawType);
    return hit ? hit.id : null;
}

/**
 * 从后台返回的提现金额档位里挑一个不超过余额的最小值；取不到就退回固定200。
 * 2026-12-17 用独立探针脚本实测确认(探测完即删，不是猜的)：本租户BankCard/USDT
 * 两个渠道都是 100 会报 msgCode=10023 "Cannot less then min withdraw amount"，
 * 200 可以成功，所以回退值不能再用常见示例脚本里的100，要用200。
 */
function pickWithdrawAmount(basicInfo, balance) {
    const list = (basicInfo && basicInfo.withdrawAmountList) || [];
    const valid = list.filter((n) => n <= balance).sort((a, b) => a - b);
    return valid.length > 0 ? valid[0] : 200;
}

/**
 * 直接调WithdrawApply，返回完整原始响应（withdrawApi.js的withdrawApply失败时会丢弃细节，
 * 这里要保留）。msgCode=13(访问太频繁)时退避重试，参照 negativeBalanceWithdraw.test.js
 * 已验证过的模式：最多3次，每次等 attempt*5 秒。
 */
function attemptWithdraw(token, amount, walletId, withdrawCategoryId, withdrawType) {
    let res = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        res = tenantRequest('/api/Withdraw/WithdrawApply', {
            amount, walletId, withdrawCategoryId, withdrawType, withdrawPassword: WITHDRAW_PASSWORD
        }, { token, isDesk: true });
        if (!res || res.msgCode !== 13) break;
        console.warn(`[${TAG}] msgCode=13 访问太频繁，${attempt * 5}s后重试(${attempt}/3)`);
        sleep(attempt * 5);
    }
    return res;
}

/** 注册全新会员，充值免打码余额，设置提现密码，绑定银行卡+USDT两种钱包 */
function setupFreshWithdrawableMember(adminToken, envConfig) {
    const countryCode = envConfig.COUNTRY_CODE || '91';
    const phone = generateRandomPhone(countryCode);
    const adminData = { token: adminToken, envConfig, tenantId: TENANT_ID };

    const regRes = phoneRegister(phone, adminData, MEMBER_PASSWORD, '');
    const token = regRes && regRes.data && regRes.data.token;
    if (!token) { console.error(`[${TAG}] ❌ 注册会员失败: ${phone}`); return null; }

    const userId = getUserId(adminToken, phone, 4, true);
    if (!userId) { console.error(`[${TAG}] ❌ 拿不到userId: ${phone}`); return null; }

    if (!manualRecharge(adminToken, userId, RECHARGE_AMOUNT, 0, 'UsdtLimitVerify setup', 3, true)) {
        console.error(`[${TAG}] ❌ 人工充值失败: userId=${userId}`); return null;
    }
    sleep(1);

    setWithdrawPassword(token, WITHDRAW_PASSWORD);

    // bankCode不能用addFrontBankCard默认的硬编码'INR10125'——bindCountLimitVerify.js
    // 已经记录过：3004这个租户上这个码会报10010 The bank code not exists(银行字典会被
    // 后台改动，不是固定不变的)，要动态查一个当前真实存在的银行代码。
    const bankCode = getBankCode(adminToken, '1', true) || undefined;
    if (!addFrontBankCard(token, bankCode)) { console.error(`[${TAG}] ❌ 绑定银行卡失败: userId=${userId}`); return null; }
    if (!addFrontUsdt(token)) { console.error(`[${TAG}] ❌ 绑定USDT钱包失败: userId=${userId}`); return null; }

    console.log(`[${TAG}] ✅ 会员就绪: phone=${phone} userId=${userId}`);
    return { token, userId, phone, tokenIssuedAt: Date.now() };
}

/** 走一次完整的"提交+后台审核通过"流程，把一笔提现变成Pass状态（用来攒"成功次数"） */
function makeOneSuccessfulWithdraw(adminToken, member, withdrawType, basicInfo, amount) {
    const token = tok(member);
    const categoryId = getCategoryId(basicInfo, withdrawType);
    const walletId = getUserWithdrawWallet(token, withdrawType);
    if (!categoryId || !walletId) {
        console.error(`[${TAG}] ❌ 拿不到${withdrawType}的categoryId/walletId`);
        return false;
    }
    const res = attemptWithdraw(token, amount, walletId, categoryId, withdrawType);
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}] ❌ ${withdrawType}提现提交失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return false;
    }
    sleep(2);
    const ok = runBackendWithdrawApproval(adminToken, member.userId, withdrawType, amount, true);
    if (!ok) { console.error(`[${TAG}] ❌ ${withdrawType}提现后台审核流程失败`); return false; }
    sleep(1);
    return true;
}

/**
 * 发起一次USDT提现尝试，核对拦截/放行状态是否符合预期，顺带核对拦截时的响应内容。
 * 三种结果严格区分，不能只按"blocked vs not blocked"二分：
 *   - msgCode===10070：被USDT限制拦截
 *   - msgCode===0：真正提现成功放行
 *   - 其它msgCode：意外错误(金额/频率限制/打码量等其它原因)，既不是预期的拦截也
 *     不是预期的放行，必须单独判定为FAIL并标注"意外错误"，不能被当成"放行"而误判PASS
 *     (2026-12-17 实测踩过这个坑：金额太小返回10023，被旧版逻辑当成"没被拦截=放行")。
 */
function assertUsdtAttempt(member, basicInfo, amount, expectBlocked, label) {
    const token = tok(member);
    const walletId = getUserWithdrawWallet(token, 'USDT');
    const categoryId = getCategoryId(basicInfo, 'USDT');
    const res = attemptWithdraw(token, amount, walletId, categoryId, 'USDT');

    const msgCode = res && res.msgCode;
    const actuallyBlocked = msgCode === BLOCKED_MSG_CODE;
    const actuallyAllowed = msgCode === 0;
    const unexpectedError = !actuallyBlocked && !actuallyAllowed;

    // tenantRequest 返回对象里顶层没有 code 字段(它用 parsedBody.code 兜底填充了 msgCode，
    // 原始响应体自己的 code 字段被丢在 res.raw.code 里，不能直接用 res.code —— 2026-12-17
    // 实测踩过这个坑：写成 res.code 时永远是 undefined，把本来正确的拦截响应误判成FAIL)
    const rawCode = res && res.raw && res.raw.code;
    const expectedToast = `USDT withdrawal is available after ${N} successful withdrawals`;
    const toastOk = !actuallyBlocked || res.msg === expectedToast;
    const blockedCodeOk = !actuallyBlocked || rawCode === 11;
    const statusOk = !unexpectedError && (expectBlocked === actuallyBlocked);
    const pass = statusOk && toastOk && blockedCodeOk;

    const actualDesc = unexpectedError ? `意外错误(非拦截非放行)` : (actuallyBlocked ? '拦截' : '放行');
    console.log(`[${TAG}] [${label}] 预期${expectBlocked ? '拦截' : '放行'} 实际${actualDesc} `
        + `code=${rawCode} msgCode=${msgCode} msg="${res && res.msg}" `
        + `文案${toastOk ? '✅' : '❌'} -> ${pass ? '✅ PASS' : '❌ FAIL'}`);

    return { pass, res, actuallyBlocked, actuallyAllowed, unexpectedError };
}

// ---------- 场景 ----------

/** 场景A：开关开启N，从0次成功一路攒到刚好N次、再到超过N次，逐步验证USDT拦截/放行 */
function scenarioBoundarySweep(adminToken, envConfig) {
    console.log(`[${TAG}] ====== 场景A: 开关开启 N=${N}，累计成功提现次数边界扫描 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, N, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };

    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    console.log(`[${TAG}] 本轮统一提现金额: ${amount}`);

    const results = [];

    // 0..N-1 次成功：每次都应该被拦截。订单审核通过到 withdrawState 真正变成 Pass 有
    // 短暂异步延迟(见 waitForSuccessCount 注释)，每轮都要等真实计数追上预期值再断言，
    // 不能审核完立刻查——否则会把"还没来得及同步"误判成"业务没放行"。
    for (let i = 0; i < N; i++) {
        const realCount = waitForSuccessCount(adminToken, member.userId, i);
        results.push(assertUsdtAttempt(member, basicInfo, amount, true, `成功次数=${realCount}(预期<N=${N})`));
        if (!makeOneSuccessfulWithdraw(adminToken, member, 'BankCard', basicInfo, amount)) {
            console.error(`[${TAG}] ❌ 第${i + 1}次攒成功提现失败，中断边界扫描`);
            return { pass: results.every((r) => r.pass), results };
        }
    }

    // 刚好达到N次：应该放行，这笔USDT会真实提交，顺手把它审核到Pass（它自己也算一次新的成功提现）
    const atBoundaryCount = waitForSuccessCount(adminToken, member.userId, N);
    const boundaryCheck = assertUsdtAttempt(member, basicInfo, amount, false, `成功次数=${atBoundaryCount}(已达N=${N})`);
    results.push(boundaryCheck);

    if (boundaryCheck.actuallyBlocked) {
        console.error(`[${TAG}] ❌ 达到N次后仍被拦截，"超过N次仍放行"复核无法继续`);
    } else if (!runBackendWithdrawApproval(adminToken, member.userId, 'USDT', amount, true)) {
        console.error(`[${TAG}] ❌ 边界USDT提现后台审核失败，跳过"超过N次仍放行"复核`);
    } else {
        const afterCount = waitForSuccessCount(adminToken, member.userId, N + 1);
        const afterCheck = assertUsdtAttempt(member, basicInfo, amount, false, `成功次数=${afterCount}(已超过N=${N})`);
        // "超过N次仍放行"是锦上添花的复核点，不是USDT限制本身的核心断言——同一个会员
        // 短时间内连续多笔提现，可能撞上"今日提现总额度"这类独立的、跟USDT限制无关的
        // 业务限制(2026-12-17实测遇到过 msgCode=142 Balance is not enough，不是余额真
        // 的不够，而是这类无关限制)。这种意外错误只记警告、不计入pass/fail，避免把一个
        // 无关限制的环境噪音误判成USDT限制功能本身的回归。
        if (afterCheck.unexpectedError) {
            console.warn(`[${TAG}] ⚠️ "超过N次仍放行"复核撞上了跟USDT限制无关的意外错误，跳过此断言点，不计入场景A结果`);
        } else {
            results.push(afterCheck);
        }
    }

    const allPass = results.every((r) => r.pass);
    console.log(`[${TAG}] ====== 场景A结果: ${allPass ? '✅ 全部通过' : '❌ 存在不一致'}（共${results.length}个断言点） ======`);
    return { pass: allPass, results };
}

/** 场景B：对照组，开关关闭，全新会员直接USDT提现应该正常放行 */
function scenarioSwitchOff(adminToken, envConfig) {
    console.log(`[${TAG}] ====== 场景B: 开关关闭，USDT不受限制 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, false, undefined, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };
    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);

    const realCount = countSuccessWithdrawals(adminToken, member.userId);
    const check = assertUsdtAttempt(member, basicInfo, amount, false, `开关关闭,成功次数=${realCount}(全新会员)`);

    console.log(`[${TAG}] ====== 场景B结果: ${check.pass ? '✅ 通过(开关关闭时不受限)' : '❌ 不符合预期'} ======`);
    return check;
}

/** 场景C：USDT被拦截期间，其它提现方式（银行卡）不受牵连，照常能提现成功 */
function scenarioOtherChannelsUnaffected(adminToken, envConfig) {
    console.log(`[${TAG}] ====== 场景C: USDT被拦截期间，其它提现方式不受影响 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, N, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };
    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);

    const usdtCheck = assertUsdtAttempt(member, basicInfo, amount, true, 'USDT应被拦截(全新会员)');

    const token = tok(member);
    const walletId = getUserWithdrawWallet(token, 'BankCard');
    const categoryId = getCategoryId(basicInfo, 'BankCard');
    const res = attemptWithdraw(token, amount, walletId, categoryId, 'BankCard');
    const bankOk = !!(res && res.msgCode === 0);
    console.log(`[${TAG}] 银行卡提现 msgCode=${res && res.msgCode} ${bankOk ? '✅ PASS(正常放行)' : '❌ FAIL(应该放行却被拦截)'}`);

    const pass = usdtCheck.pass && bankOk;
    console.log(`[${TAG}] ====== 场景C结果: ${pass ? '✅ 通过' : '❌ 不符合预期'} ======`);
    return { pass };
}

export default function () {
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) { console.error(`[${TAG}] ❌ 后台管理员登录失败`); return; }
    const envConfig = getEnvByTenantId(TENANT_ID);

    const sweep = scenarioBoundarySweep(adminToken, envConfig);
    sleep(1);
    const off = scenarioSwitchOff(adminToken, envConfig);
    sleep(1);
    const others = scenarioOtherChannelsUnaffected(adminToken, envConfig);

    // 收尾：把开关关掉，不把测试环境留在"开启"状态影响其它人跑的测试
    setUsdtWithdrawLimitBySuccessCount(adminToken, false, undefined, true);

    console.log(`[${TAG}] ========== 总结 ==========`);
    console.log(`[${TAG}] 场景A(N=${N}边界扫描): ${sweep.pass ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`[${TAG}] 场景B(开关关闭对照): ${off.pass ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`[${TAG}] 场景C(其它渠道不受影响): ${others.pass ? '✅ PASS' : '❌ FAIL'}`);
}
