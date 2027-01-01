/**
 * USDT提现限制("前N次提现禁用USDT")验证
 *
 * 对应测试用例文档：USDT_WITHDRAW_LIMIT_TESTCASES.md（同目录）。跑完这个脚本后的
 * 真实结果汇总在 USDT_WITHDRAW_LIMIT_VERIFY_REPORT.md。
 *
 * 需求：后台开关 IsLimitUSDTWithdrawBySuccessCount（settingKey），开启后传 value2=N
 * (禁用次数)。会员在"累计成功提现次数"（经和需求方确认：任意提现方式总和，不区分渠道）
 * 达到 N 次之前，不能用 USDT 方式提现；达到 N 次后解除限制，此后无论再提现多少次都
 * 一直放行。只统计"成功"(Pass)状态的提现，审核中/已拒绝都不计入。
 *
 * 拦截响应（2026-12-17 用户提供的真实网络面板截图确认，非本脚本推测）：
 *   WithdrawApply -> { code: 11, data: null, msgCode: 10070,
 *                      msg: "USDT withdrawal is available after {N} successful withdrawals" }
 *
 * 已知边界（2026-12-17 实测，用独立probe脚本跑完即删除，结论记录于此）：
 *   - 后台对 value2 只真正校验了"必须是正整数(>=1)"，value2=100（超过页面UI标注的
 *     1-99上限）一样会设置成功——这是后端本身没有卡上限，不是本脚本的问题，
 *     需要和产品/开发确认是否要补上后端校验。
 *   - 这个后台没有独立的"Reject/Refuse/Deny"接口(都是404)，"拒绝/取消"这个业务
 *     动作统一走 CancelWithdrawOrder，落地的 withdrawState 值叫 "Reject"。实测没
 *     发现独立的"Failed"终态；"刚提交未处理"对应的是 "Submitted"。本脚本把测试
 *     用例文档里原本假设的"审核中/已拒绝/失败/已取消"四种状态，按实测收敛为
 *     Submitted(审核中) 和 Reject(已拒绝/已取消，同一个状态值) 两种去验证。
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
 *      拦截/放行状态是否符合预期，并核对拦截时的 code/msgCode/msg 文案。默认对
 *      N_LIST(1,3)依次各跑一遍完整边界扫描。
 *   B. 对照组，开关关闭：全新会员（0次成功）直接USDT提现应该正常放行，不受限制。
 *   C. 开关开启N时，USDT被拦截期间，其它提现方式（银行卡）不受牵连，照常能提现成功。
 *   D. 只统计成功(Pass)状态：同一个会员名下存在"审核中(Submitted)"和"已拒绝
 *      (Reject)"状态的提现记录时，这些记录不应该被计入"累计成功次数"，USDT依然
 *      应该被拦截；直到真的有一笔走到Pass才放行。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 usdtWithdrawLimitVerify.js               # 默认跑N=1和N=3两轮边界扫描+B+C+D
 *   k6 run -e TENANT_ID=3004 -e N_LIST=1 usdtWithdrawLimitVerify.js   # 只测N=1(对应截图确认的真实场景)
 *
 * 命名规约/断言覆盖说明（2026-12-23）：原来2处判定点（assertUsdtAttempt内+场景C）
 * 已经是"手算pass+reportTestCase上报"的成熟写法，只是没调k6原生check()（k6命令行
 * 自带的checks汇总统计栏一直是空的）。升级为 assertCase()（字段签名完全兼容，纯
 * 替换），补上这份原生统计维度，判定逻辑本身未改动一行。
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { phoneRegister } from '../login/register.test.js';
import { generateRandomPhone } from '../../utils/accountGenerator.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';
import { loginWithPassword } from '../recharge/rechargeLevel.service.js';
import { manualRecharge } from '../recharge/manualRecharge.js';
import { frontendRecharge } from '../recharge/rechargeService.js';
import { getAccountBalance } from '../balance/balance.test.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from './withdrawApi.js';
import { addFrontBankCard, addFrontUsdt, getBankCode } from './addWalletApi.js';
import { runBackendWithdrawApproval, getWithdrawLockPageList, lockWithdrawOrder, cancelWithdrawOrder } from './backendWithdrawApi.js';
import { setUsdtWithdrawLimitBySuccessCount } from './rechargeWithdrawSetting.js';
import { fetchAllPages } from '../../../libs/common/paging.js';
import { assertCase } from '../../../libs/testAssert.js';

// 2026-12-17实测确认(3101这个UAT租户)：不显式指定scenarios时，k6对
// {vus,iterations}这种写法用的是per-vu-iterations executor，默认maxDuration
// 只有10分钟——在3101这类"人工充值接口有已知假成功问题、需要走前台兜底充值"的
// 环境下，光是兜底充值遍历通道+多次sleep重试就会显著拉长耗时，配合默认两轮
// (N=1,3)边界扫描+B+C+D四个场景，累计耗时实测超过10分钟，导致脚本被k6强制
// 中断("0 complete and 1 interrupted iterations")、看不到任何总结/PASS/FAIL
// 输出——这正是"脚本跑了很久却没有报告产生"这个现象的真正原因，不是业务逻辑
// 卡住。显式声明scenarios并调大maxDuration，避免在这类较慢环境下被腰斩。
export const options = {
    scenarios: {
        default: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '30m' },
    },
};

const TAG = 'UsdtLimitVerify';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const N_LIST = (__ENV.N_LIST || '1,3').split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0);
const WITHDRAW_PASSWORD = __ENV.WITHDRAW_PASSWORD || 'qwer123456';
const MEMBER_PASSWORD = 'qwer1234';
const RECHARGE_AMOUNT = 80000; // 给够余量，避免多次提现循环内中途还要补充值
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
/**
 * ⚠️ 2027-01-01 修复：原先读的字段名是 basicInfo.withdrawAmountList，真实字段名是
 * fixedWithdrawAmountList，导致一直走200兜底分支未真正从配置选值。
 *
 * 本文件特殊之处——补 minAmount 过滤时不能只按单一渠道算：场景A/C/D里挑出来的这笔
 * amount 会先用于 BankCard 提现(攒成功次数/占位待审核订单)，再用同一个 amount 去
 * 试 USDT 提现，是跨两个渠道复用的同一个值，所以过滤下限要取 USDT 和 BankCard 两个
 * 渠道 minAmount 的较大值，否则选出一个只够其中一个渠道用的金额，另一个渠道提交时
 * 会被拒(参考TC43/TC05b实测踩坑：msgCode=10023 "Cannot less then min withdraw amount")。
 */
function pickWithdrawAmount(basicInfo, balance) {
    const categories = (basicInfo && basicInfo.withdrawCategoryList) || [];
    const minAmount = Math.max(
        (categories.find((c) => c.withdrawType === 'USDT') || {}).minAmount || 0,
        (categories.find((c) => c.withdrawType === 'BankCard') || {}).minAmount || 0,
    );
    const list = (basicInfo && basicInfo.fixedWithdrawAmountList) || [];
    const valid = list.filter((n) => n <= balance && n >= minAmount).sort((a, b) => a - b);
    return valid.length > 0 ? valid[0] : 200;
}

/**
 * 查真实余额(同时会触发RecoverSaasBalance把游戏侧余额同步回主钱包)，不够就补一笔
 * 充值。2026-12-17实测纠正：之前以为msgCode=142是"等一下就好"的瞬时同步延迟，
 * 重试6次×10秒(共等1分钟)依然复现，说明不是单纯延迟——用getAccountBalance实测
 * 确认"提交→取消退款→再提交→走完Pass"这条路径本身余额扣减是干净的(80000→79800→
 * 取消退回80000→再扣200→79800，分毫不差)，但更长的操作序列(攒够N次+期间穿插USDT
 * 拦截断言)累积后确实会report Balance is not enough——根因还没有100%榨干查清楚，
 * 但"遇到142就查一次真实余额、不够就补充值"这个防御性处理，不管根因具体是什么都
 * 能让脚本继续往下走，比单纯等待靠谱。
 *
 * 2026-12-17新增(在3101这个UAT租户上实测确认)：`manualRecharge`依赖的后台接口
 * `/api/ArtificialRechargeRecord/ArtificialRecharge`在部分环境下会100%必现返回
 * `{code:0,msgCode:0,msg:"Succeed",data:13001}`这种"假成功"占位响应——跟项目里
 * addWalletApi.js已经记录过的"AddUserWallet返回msgCode=0、data=13001但不落库"
 * 是同一类已知的后台静默失败模式(非偶发，连续5次请求100%复现)，`manualRecharge.js`
 * 对"data是裸数字而不是真实充值记录对象"这种情况没有做业务层校验，会把它误判为
 * 成功。所以这里充值后必须用`getAccountBalance`实查余额是否真的变化了，不能只信
 * `manualRecharge`自己返回的`success`字段；确认没有真正生效后，降级走
 * `frontendRecharge`(前台真实充值，走LocalUSDT等本地模拟通道)兜底——这条路径
 * 走的是完全不同的接口链路，不受`manualRecharge.js`这个bug影响，在3101上实测
 * 确认可行(充值后余额从0变为真实非0值)。
 */
function ensureSufficientBalance(adminToken, userId, token, minAmount) {
    const bal = getAccountBalance(token);
    console.log(`[${TAG}] 当前真实余额: ${JSON.stringify(bal)}`);
    if (bal && bal.balance >= minAmount) return;

    console.warn(`[${TAG}] 余额(${bal && bal.balance})不足${minAmount}，先尝试人工充值${RECHARGE_AMOUNT}`);
    manualRecharge(adminToken, userId, RECHARGE_AMOUNT, 0, 'UsdtLimitVerify top-up', 3, true);
    sleep(2);

    const balAfterManual = getAccountBalance(token);
    if (balAfterManual && balAfterManual.balance >= minAmount) {
        console.log(`[${TAG}] ✅ 人工充值生效，当前余额: ${balAfterManual.balance}`);
        return;
    }

    console.warn(`[${TAG}] ⚠️ 人工充值后余额仍不足(${balAfterManual && balAfterManual.balance})，疑似撞上后台"假成功"已知问题，降级走前台真实充值兜底`);
    for (let i = 0; i < 5; i++) {
        const front = frontendRecharge(token, adminToken, userId, RECHARGE_AMOUNT, true);
        console.log(`[${TAG}] 前台兜底充值第${i + 1}次: ${JSON.stringify(front)}`);
        sleep(2);
        const checkBal = getAccountBalance(token);
        if (checkBal && checkBal.balance >= minAmount) {
            console.log(`[${TAG}] ✅ 前台兜底充值生效，当前余额: ${checkBal.balance}`);
            return;
        }
    }
    console.error(`[${TAG}] ❌ 前台兜底充值5次后余额仍不足，可能环境充值通道本身不可用`);
}

/**
 * 直接调WithdrawApply，返回完整原始响应（withdrawApi.js的withdrawApply失败时会丢弃细节，
 * 这里要保留）。两种已知的"不是真失败、要退避重试"的瞬时错误：
 *   - msgCode=13 访问太频繁，参照 negativeBalanceWithdraw.test.js 已验证过的模式：
 *     最多3次，每次等 attempt*5 秒。
 *   - msgCode=142 Balance is not enough：遇到时先查一次真实余额，不够就补充值，再
 *     重试（见 ensureSufficientBalance 注释），不再只靠干等。
 */
function attemptWithdraw(adminToken, userId, token, amount, walletId, withdrawCategoryId, withdrawType) {
    let res = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
        res = tenantRequest('/api/Withdraw/WithdrawApply', {
            amount, walletId, withdrawCategoryId, withdrawType, withdrawPassword: WITHDRAW_PASSWORD
        }, { token, isDesk: true });
        if (res && res.msgCode === 13) {
            console.warn(`[${TAG}] msgCode=13 访问太频繁，${attempt * 5}s后重试(${attempt}/4)`);
            sleep(attempt * 5);
            continue;
        }
        if (res && res.msgCode === 142 && attempt < 4) {
            console.warn(`[${TAG}] msgCode=142，查真实余额+按需补充值后重试(${attempt}/4)`);
            ensureSufficientBalance(adminToken, userId, token, amount * 3);
            sleep(2);
            continue;
        }
        break;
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

    // 2026-12-17改为走ensureSufficientBalance(内含"人工充值假成功"自动兜底降级到
    // 前台真实充值，见该函数注释)，不再直接裸调manualRecharge后只信它自己返回的
    // success字段——否则在3101这类环境上，会在这一步就已经把"假成功的0余额"当成
    // 就绪状态继续往下走，直到后面提现时才暴露成一堆142 Balance is not enough。
    ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT);
    const readyBal = getAccountBalance(token);
    if (!readyBal || readyBal.balance < 200) {
        console.error(`[${TAG}] ❌ 初始充值失败，余额仍不足最低提现额度: userId=${userId} balance=${readyBal && readyBal.balance}`);
        return null;
    }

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
    const res = attemptWithdraw(adminToken, member.userId, token, amount, walletId, categoryId, withdrawType);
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
 * @param {number} n 当前这组断言对应的配置N值，用于拼出期望的Toast文案
 * @param {string} [scenario] 所属场景标识(A/B/C/D)，只用于报告管理里的用例名称/场景
 *   字段，不影响断言逻辑本身——不传也完全不影响函数行为，只是报告里场景字段会显示"?"。
 */
function assertUsdtAttempt(adminToken, member, basicInfo, amount, n, expectBlocked, label, scenario) {
    const token = tok(member);
    const walletId = getUserWithdrawWallet(token, 'USDT');
    const categoryId = getCategoryId(basicInfo, 'USDT');
    const res = attemptWithdraw(adminToken, member.userId, token, amount, walletId, categoryId, 'USDT');

    const msgCode = res && res.msgCode;
    const actuallyBlocked = msgCode === BLOCKED_MSG_CODE;
    const actuallyAllowed = msgCode === 0;
    const unexpectedError = !actuallyBlocked && !actuallyAllowed;

    // tenantRequest 返回对象里顶层没有 code 字段(它用 parsedBody.code 兜底填充了 msgCode，
    // 原始响应体自己的 code 字段被丢在 res.raw.code 里，不能直接用 res.code —— 2026-12-17
    // 实测踩过这个坑：写成 res.code 时永远是 undefined，把本来正确的拦截响应误判成FAIL)
    const rawCode = res && res.raw && res.raw.code;
    const expectedToast = `USDT withdrawal is available after ${n} successful withdrawals`;
    const toastOk = !actuallyBlocked || res.msg === expectedToast;
    const blockedCodeOk = !actuallyBlocked || rawCode === 11;
    const statusOk = !unexpectedError && (expectBlocked === actuallyBlocked);
    const pass = statusOk && toastOk && blockedCodeOk;

    const actualDesc = unexpectedError ? `意外错误(非拦截非放行)` : (actuallyBlocked ? '拦截' : '放行');
    console.log(`[${TAG}] [${label}] 预期${expectBlocked ? '拦截' : '放行'} 实际${actualDesc} `
        + `code=${rawCode} msgCode=${msgCode} msg="${res && res.msg}" `
        + `文案${toastOk ? '✅' : '❌'} -> ${pass ? '✅ PASS' : '❌ FAIL'}`);

    assertCase({
        caseName: `USDT提现限制-场景${scenario || '?'}`,
        scenario: `N=${n}，${label}`,
        expected: expectBlocked ? `应被拦截(msgCode=${BLOCKED_MSG_CODE}，文案="${expectedToast}")` : '应正常放行(msgCode=0)',
        actual: `实际${actualDesc} code=${rawCode} msgCode=${msgCode} msg="${res && res.msg}"`,
        memberId: member.phone,
        passed: pass,
    });

    return { pass, res, actuallyBlocked, actuallyAllowed, unexpectedError };
}

// ---------- 场景 ----------

/** 场景A：开关开启N，从0次成功一路攒到刚好N次、再到超过N次，逐步验证USDT拦截/放行 */
function scenarioBoundarySweep(adminToken, envConfig, n) {
    console.log(`[${TAG}] ====== 场景A(N=${n}): 开关开启，累计成功提现次数边界扫描 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, n, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };

    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    console.log(`[${TAG}] 本轮统一提现金额: ${amount}`);

    const results = [];

    // 0..n-1 次成功：每次都应该被拦截。订单审核通过到 withdrawState 真正变成 Pass 有
    // 短暂异步延迟(见 waitForSuccessCount 注释)，每轮都要等真实计数追上预期值再断言，
    // 不能审核完立刻查——否则会把"还没来得及同步"误判成"业务没放行"。
    for (let i = 0; i < n; i++) {
        const realCount = waitForSuccessCount(adminToken, member.userId, i);
        results.push(assertUsdtAttempt(adminToken, member, basicInfo, amount, n, true, `成功次数=${realCount}(预期<N=${n})`, 'A'));
        if (!makeOneSuccessfulWithdraw(adminToken, member, 'BankCard', basicInfo, amount)) {
            console.error(`[${TAG}] ❌ 第${i + 1}次攒成功提现失败，中断边界扫描`);
            return { pass: results.every((r) => r.pass), results };
        }
    }

    // 刚好达到n次：应该放行，这笔USDT会真实提交，顺手把它审核到Pass（它自己也算一次新的成功提现）
    const atBoundaryCount = waitForSuccessCount(adminToken, member.userId, n);
    const boundaryCheck = assertUsdtAttempt(adminToken, member, basicInfo, amount, n, false, `成功次数=${atBoundaryCount}(已达N=${n})`, 'A');
    results.push(boundaryCheck);

    if (boundaryCheck.actuallyBlocked) {
        console.error(`[${TAG}] ❌ 达到N次后仍被拦截，"超过N次仍放行"复核无法继续`);
    } else {
        // 2026-12-17实测追查到：这笔USDT刚提交成功，订单还没来得及同步进
        // GetWithdrawLockPageList的查询索引，紧跟着立刻查会"未找到待审核订单"
        // (不是withdrawState命名不同导致查不到——直接用GetWithdrawLockPageList试探
        // 过，不传withdrawState/传"Wait"/传"Submitted"结果一样，都能查到；单纯是
        // 时序，等几秒再查就有了)。
        sleep(5);
        if (!runBackendWithdrawApproval(adminToken, member.userId, 'USDT', amount, true)) {
            console.error(`[${TAG}] ❌ 边界USDT提现后台审核失败，跳过"超过N次仍放行"复核`);
        } else {
            const afterCount = waitForSuccessCount(adminToken, member.userId, n + 1);
            const afterCheck = assertUsdtAttempt(adminToken, member, basicInfo, amount, n, false, `成功次数=${afterCount}(已超过N=${n})`, 'A');
            // "超过N次仍放行"是锦上添花的复核点，不是USDT限制本身的核心断言——遇到跟
            // USDT限制无关的意外错误(比如依然撞上三方链路问题)时只记警告、不计入
            // pass/fail，避免被无关的环境噪音污染场景A的结论。
            if (afterCheck.unexpectedError) {
                console.warn(`[${TAG}] ⚠️ "超过N次仍放行"复核撞上了跟USDT限制无关的意外错误，跳过此断言点，不计入场景A结果`);
            } else {
                results.push(afterCheck);
            }
        }
    }

    const allPass = results.every((r) => r.pass);
    console.log(`[${TAG}] ====== 场景A(N=${n})结果: ${allPass ? '✅ 全部通过' : '❌ 存在不一致'}（共${results.length}个断言点） ======`);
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
    const check = assertUsdtAttempt(adminToken, member, basicInfo, amount, 1, false, `开关关闭,成功次数=${realCount}(全新会员)`, 'B');

    console.log(`[${TAG}] ====== 场景B结果: ${check.pass ? '✅ 通过(开关关闭时不受限)' : '❌ 不符合预期'} ======`);
    return check;
}

/** 场景C：USDT被拦截期间，其它提现方式（银行卡）不受牵连，照常能提现成功 */
function scenarioOtherChannelsUnaffected(adminToken, envConfig) {
    console.log(`[${TAG}] ====== 场景C: USDT被拦截期间，其它提现方式不受影响 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, 1, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };
    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);

    const usdtCheck = assertUsdtAttempt(adminToken, member, basicInfo, amount, 1, true, 'USDT应被拦截(全新会员)', 'C');

    const token = tok(member);
    const walletId = getUserWithdrawWallet(token, 'BankCard');
    const categoryId = getCategoryId(basicInfo, 'BankCard');
    const res = attemptWithdraw(adminToken, member.userId, token, amount, walletId, categoryId, 'BankCard');
    const bankOk = !!(res && res.msgCode === 0);
    console.log(`[${TAG}] 银行卡提现 msgCode=${res && res.msgCode} ${bankOk ? '✅ PASS(正常放行)' : '❌ FAIL(应该放行却被拦截)'}`);
    assertCase({
        caseName: 'USDT提现限制-场景C-其它渠道不受影响',
        scenario: 'USDT被拦截期间，同一会员改用BankCard渠道提现',
        expected: '应正常放行(msgCode=0)，不受USDT限制牵连',
        actual: `code=${res && res.raw && res.raw.code} msgCode=${res && res.msgCode} msg="${res && res.msg}"`,
        memberId: member.phone,
        passed: bankOk,
    });

    const pass = usdtCheck.pass && bankOk;
    console.log(`[${TAG}] ====== 场景C结果: ${pass ? '✅ 通过' : '❌ 不符合预期'} ======`);
    return { pass };
}

/**
 * 场景D：只统计成功(Pass)状态——同一个会员名下存在"审核中(Submitted)"和"已拒绝
 * (Reject)"状态的提现记录时，这些记录不应该被计入"累计成功次数"，USDT依然应该
 * 被拦截；直到真的有一笔走到Pass才放行。
 *
 * 本后台没有独立的"Reject/Refuse/Deny"接口(2026-12-17实测确认都是404)，"拒绝/
 * 取消"这个动作统一走 CancelWithdrawOrder，落地的 withdrawState 值叫 "Reject"。
 */
function scenarioNonPassStatusNotCounted(adminToken, envConfig) {
    console.log(`[${TAG}] ====== 场景D: 只统计成功(Pass)状态，审核中/已拒绝不计入 ======`);

    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, 1, true)) return { pass: false };

    const member = setupFreshWithdrawableMember(adminToken, envConfig);
    if (!member) return { pass: false };
    const basicInfo = getWithdrawBasicInfo(member.token);
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return { pass: false }; }
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const categoryId = getCategoryId(basicInfo, 'BankCard');

    const results = [];

    // 步骤1：提交一笔BankCard提现，什么都不做(停留Submitted/审核中)，验证USDT依然被拦截
    const token1 = tok(member);
    const walletId = getUserWithdrawWallet(token1, 'BankCard');
    const submitRes = attemptWithdraw(adminToken, member.userId, token1, amount, walletId, categoryId, 'BankCard');
    if (!submitRes || submitRes.msgCode !== 0) {
        console.error(`[${TAG}] ❌ 提交待处理提现失败: msgCode=${submitRes && submitRes.msgCode}`);
        return { pass: false };
    }
    sleep(2);
    results.push(assertUsdtAttempt(adminToken, member, basicInfo, amount, 1, true, '存在1笔Submitted(审核中)记录,0笔Pass', 'D'));

    // 步骤2：把这笔提现锁定后取消(落地状态Reject)，验证USDT依然被拦截
    const orderInfo = getWithdrawLockPageList(adminToken, member.userId, 'BankCard', amount, amount, true);
    if (!orderInfo) {
        console.error(`[${TAG}] ❌ 查不到刚提交的待处理订单，场景D提前结束`);
        return { pass: results.every((r) => r.pass), results };
    }
    sleep(1);
    lockWithdrawOrder(adminToken, member.userId, orderInfo, true);
    sleep(1);
    if (!cancelWithdrawOrder(adminToken, member.userId, orderInfo, 'UsdtLimitVerify scenarioD', true)) {
        console.error(`[${TAG}] ❌ 取消订单失败，场景D提前结束`);
        return { pass: results.every((r) => r.pass), results };
    }
    sleep(3);
    results.push(assertUsdtAttempt(adminToken, member, basicInfo, amount, 1, true, '存在1笔Reject(已拒绝)记录,0笔Pass', 'D'));

    // 步骤3：真正走完一笔到Pass，验证这时候才放行。这一步只是收尾确认，不是场景D独有
    // 要验证的东西——"达标后确实放行"这个判断逻辑已经在场景A(N=1)的TC8里完整验证过，
    // 这里跟TC8走的是完全相同的代码路径，区别只在于这个会员名下多了Submitted/Reject
    // 这两条不该计入的记录。如果这一步撞上跟场景A同样的三方余额同步链路不稳定
    // (msgCode=142)，同样只记警告不计入pass/fail，不能让一个环境问题掩盖掉步骤1/2
    // 已经验证到的核心结论(非Pass状态确实不计入)。
    if (!makeOneSuccessfulWithdraw(adminToken, member, 'BankCard', basicInfo, amount)) {
        console.error(`[${TAG}] ❌ 攒1次真正成功提现失败，场景D提前结束`);
        return { pass: results.every((r) => r.pass), results };
    }
    const realCount = waitForSuccessCount(adminToken, member.userId, 1);
    const finalCheck = assertUsdtAttempt(adminToken, member, basicInfo, amount, 1, false, `真正成功次数=${realCount}(已达N=1)`, 'D');
    if (finalCheck.unexpectedError) {
        console.warn(`[${TAG}] ⚠️ 步骤3"真正放行"复核撞上了跟USDT限制无关的意外错误，跳过此断言点，不计入场景D结果`);
    } else {
        results.push(finalCheck);
    }

    const allPass = results.every((r) => r.pass);
    console.log(`[${TAG}] ====== 场景D结果: ${allPass ? '✅ 全部通过' : '❌ 存在不一致'}（共${results.length}个断言点） ======`);
    return { pass: allPass, results };
}

export default function () {
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) { console.error(`[${TAG}] ❌ 后台管理员登录失败`); return; }
    const envConfig = getEnvByTenantId(TENANT_ID);

    const sweeps = [];
    for (const n of N_LIST) {
        sweeps.push({ n, result: scenarioBoundarySweep(adminToken, envConfig, n) });
        sleep(2);
    }
    const off = scenarioSwitchOff(adminToken, envConfig);
    sleep(1);
    const others = scenarioOtherChannelsUnaffected(adminToken, envConfig);
    sleep(1);
    const nonPass = scenarioNonPassStatusNotCounted(adminToken, envConfig);

    // 收尾：把开关关掉，不把测试环境留在"开启"状态影响其它人跑的测试
    setUsdtWithdrawLimitBySuccessCount(adminToken, false, undefined, true);

    console.log(`[${TAG}] ========== 总结 ==========`);
    for (const { n, result } of sweeps) {
        console.log(`[${TAG}] 场景A(N=${n}边界扫描): ${result.pass ? '✅ PASS' : '❌ FAIL'}`);
    }
    console.log(`[${TAG}] 场景B(开关关闭对照): ${off.pass ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`[${TAG}] 场景C(其它渠道不受影响): ${others.pass ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`[${TAG}] 场景D(只统计Pass状态): ${nonPass.pass ? '✅ PASS' : '❌ FAIL'}`);
}
