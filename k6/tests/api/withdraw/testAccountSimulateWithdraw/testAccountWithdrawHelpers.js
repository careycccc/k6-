/**
 * 测试账号提现模拟出款 —— 各独立用例文件(cases/目录)共享的业务逻辑
 *
 * 2026-12-31 由单体脚本 testAccountWithdrawVerify.js 拆分而来(用户要求"先把所有脚本
 * 写好，并且每个用例都是单独执行的，方便后续手动逐条跑，看是否符合实际情况，先不要
 * 造数据")。这里只放"多条用例都要用到的"前置链路 + 小工具函数，不含任何具体用例的
 * 断言逻辑——断言逻辑留在 cases/ 下每个独立文件里，保持"看了就知道这条用例在验证
 * 什么"。常量、已验证过的接口调用方式、历史踩坑记录，原样保留在各函数注释里，不重新
 * 表述、不在拆分时顺手改判断逻辑。
 *
 * 独立执行原则：这里不做任何"预判断是否入口放开就跳过"的逻辑(原脚本的 entryUnlocked
 * 全局变量机制已废弃)。每个用例文件都应该直接发起真实请求，如实记录结果；需要判断
 * "入口是否放开"的用例，自己看 makeWithdrawableTestAccount 返回的 pwdMsgCode 字段，
 * 在用例文件内部决定下一步怎么走，不在 helper 里代为预判。
 *
 * 一个测试用例一个全新测试账号(用户明确要求)，所以这里的前置函数每次调用都新建账号，
 * 不做跨用例共享。
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { setupTestAccount } from './testAccountApi.js';
import { phoneRegister } from '../../login/register.test.js';
import { generateRandomPhone } from '../../../utils/accountGenerator.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet, setWithdrawPassword } from '../withdrawApi.js';
import { manualRecharge } from '../../recharge/manualRecharge.js';
import { frontendRecharge } from '../../recharge/rechargeService.js';
import { addFrontBankCard, getBankCode } from '../addWalletApi.js';
import { getAccountBalance } from '../../balance/balance.test.js';
import { fetchAllPages } from '../../../../libs/common/paging.js';

export const TAG = 'TestAccountWithdraw';

export const TENANT_ID = __ENV.TENANT_ID;
if (!TENANT_ID) {
    throw new Error(`[${TAG}] 必须通过 -e TENANT_ID=xxx 指定租户（缺省会默认打到3004，容易误判，见项目既往踩坑记录）`);
}

export const MEMBER_PASSWORD = 'qwer1234';
export const WITHDRAW_PASSWORD = '123456';
export const WITHDRAW_TYPE = 'BankCard';
export const RECHARGE_AMOUNT = 80000;
export const ACCOUNT_TYPE_BLOCKED_MSG_CODE = 5061;
// 2027-01-01实测确认(TC49)：批量手工回调订单列表里全部是测试账号订单时，提交接口
// 在受理层面直接拒绝整个请求，msg原样就是「测试账号订单由系统自动处理」，不是只在
// 前端展示的文案，也不会走到产生任何批量处理日志那一步。
export const ALL_TEST_ACCOUNT_BATCH_BLOCKED_MSG_CODE = 3075;
export const POLL_INTERVAL_SEC = 10;
export const MAX_WAIT_SEC = 6 * 60; // 6分钟：覆盖需求稿"最迟5分钟"硬上限 + 余量，超过判超时

/** 每个独立用例文件开头调用，默认走集团路由登录后台；失败直接抛错终止这条用例 */
export function loginAdmin() {
    const adminToken = tenantAdminLogin(TENANT_ID);
    if (!adminToken) {
        throw new Error(`[${TAG}] 后台登录失败，终止`);
    }
    return adminToken;
}

/**
 * 商户自己的后台token(forceTenant=true)，不走集团路由。只在"锁定/审核提现订单"这类
 * 集团默认账号(GROUP_ADMIN_TEST/carey_jd_11_12)没有操作权限的模块下用(2026-12-31
 * 实测确认msgCode=2"No operation permission"，和libs/http/groupRouting.js第126-129
 * 行记录的已知现象完全一致)，其余查询/充值类操作集团账号都有权限，不需要换着用。
 */
export function loginMerchantAdmin() {
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) {
        throw new Error(`[${TAG}] 商户后台登录失败，终止`);
    }
    return adminToken;
}

export function uniqueAccount() {
    // 测试账号 account 字段格式和手机号一致(用户给的真实示例 911231199721)，直接复用
    // generateRandomPhone 保证全局唯一，countryCode 固定 '91' 跟用户示例一致
    return generateRandomPhone('91');
}

export function getCategoryId(basicInfo, withdrawType) {
    const list = (basicInfo && basicInfo.withdrawCategoryList) || [];
    const hit = list.find((c) => c.withdrawType === withdrawType);
    return hit ? hit.id : null;
}

/**
 * ⚠️ 2027-01-01 修复：原先读的字段名是 basicInfo.withdrawAmountList，但后台真实返回
 * 的字段名是 fixedWithdrawAmountList——字段名一直没对上，导致这个函数从改造前到现在
 * 从未真正从后台配置档位里选过值，所有调用方(TC02/04/05/06/07/08/54/55 + 本文件内
 * submitFreshWithdrawOrder/submitFreshWithdrawOrderFormal)实际提现金额一直固定是
 * 兜底值200，不是真正按配置动态选。
 *
 * 同时补上 minAmount 过滤(参考TC43/TC05b实测踩坑)：档位列表里的值不保证都≥该渠道
 * minAmount(本环境BankCard实测minAmount=199)，选到小于它的档位会被后端拒绝
 * (msgCode=10023 "Cannot less then min withdraw amount")。withdrawType 默认用本模块
 * 的 WITHDRAW_TYPE 常量('BankCard')，和现有调用方完全一致，不需要改调用点代码。
 */
export function pickWithdrawAmount(basicInfo, balance, withdrawType = WITHDRAW_TYPE) {
    const category = ((basicInfo && basicInfo.withdrawCategoryList) || []).find((c) => c.withdrawType === withdrawType);
    const minAmount = category ? category.minAmount : 0;
    const list = (basicInfo && basicInfo.fixedWithdrawAmountList) || [];
    const valid = list.filter((n) => n <= balance && n >= minAmount).sort((a, b) => a - b);
    return valid.length > 0 ? valid[0] : 200;
}

/**
 * 直接调 WithdrawApply，返回完整原始响应（withdrawApi.js 的 withdrawApply 失败时会
 * 丢弃细节只返回 null，这里要保留 msgCode/msg 用于判定"被拦的原因是不是5061"）。
 */
export function doWithdrawApply(token, amount, walletId, withdrawCategoryId, withdrawType, withdrawPassword = WITHDRAW_PASSWORD) {
    return tenantRequest('/api/Withdraw/WithdrawApply', {
        amount, walletId, withdrawCategoryId, withdrawType, withdrawPassword
    }, { token, isDesk: true });
}

/**
 * 查提现历史——自己直连 tenantRequest，不用 withdrawApi.js 现成的 getWithdrawHistory。
 * 原因(2026-12-31 实跑踩坑，和 mixedBehaviorStress.test.js 第231-237行注释记录的坑完全一致)：
 *   1. 现成函数读的是顶层 response.list，但 tenantRequest 真实返回结构是 {data:{list,...}}，
 *      分页数据在 response.data.list，顶层永远是 undefined —— 这个函数项目里从没被真正
 *      调用验证过，第一轮实跑38次全部"请求应成功"失败，才发现它从来没工作过。
 *   2. 不能用 tenantQueryRequest：它会自动注入 orderBy 字段，而这个接口的签名校验不认
 *      orderBy，带了就报 msgCode=3 "Wrong signature"。必须直连 tenantRequest，只传
 *      pageNo/pageSize（放进 payload，不是 options）。
 *
 * ⚠️ 2027-01-01 踩坑修复(用户反馈TC8"历史记录数=0"后实跑调试定位，分两步发现两个问题)：
 *   第一步：startTime/endTime 这两个参数从创建起就从未被真正验证过能按时间范围过滤——
 *     实测传毫秒级数字、秒级数字、"YYYY-MM-DD HH:mm:ss"字符串全部查不到数据(数字直接
 *     totalCount=0，字符串格式直接msgCode=6)，只有传空字符串(不限定范围)才能查到。
 *   第二步：改成"后端传空字符串拿全部+客户端按createTime区间自己过滤"后，仍然查不到——
 *     实测发现测试环境服务器端createTime比本地Date.now()算出来的endTime晚了6~9秒
 *     (服务器和k6执行环境系统时钟没有严格同步)，严格区间会把刚提交的真实记录挡在外面。
 *   调用方全部场景(TC02~TC52等22处)都是对"本次用例全新创建、从未有过历史记录"的测试
 *   账号查询——既然账号是全新的，它名下的提现记录天然就是"本次测试产生的"，根本不需要
 *   再用时间窗口去排除旧记录。改为彻底忽略 startTime/endTime，始终返回该账号(token隔离)
 *   的全部提现历史。保留这两个形参只是为了不用改所有调用点的签名，函数体内部不再使用它们。
 */
export function fetchWithdrawHistory(token, startTime, endTime, pageNo = 1, pageSize = 20) {
    const resp = tenantRequest('/api/Withdraw/GetWithdrawHistory', {
        withdrawType: '', withdrawState: '', startTime: '', endTime: '', pageNo, pageSize
    }, { token, isDesk: true });
    if (!resp || resp.msgCode !== 0) {
        console.error(`[${TAG}][FetchWithdrawHistory] 查询失败: msgCode=${resp && resp.msgCode} msg=${resp && resp.msg}`);
        return [];
    }
    return (resp.data && resp.data.list) || [];
}

/**
 * 充值免打码余额到 minAmount 以上（人工充值"假成功"时自动降级到前台真实充值兜底，
 * 完整背景见 memory admin-add-wallet-silent-fail / usdtWithdrawLimitVerify.js 同款函数）
 *
 * ⚠️ 2027-01-01 踩坑修复(用户反馈TC21创建测试账号报13208"Account type does not
 * match the admin site"后排查定位)：本函数内部调用 manualRecharge/frontendRecharge
 * 时原来固定写死传 forceTenant=false，不管调用方传进来的 adminToken 到底是集团token
 * (loginAdmin)还是商户token(loginMerchantAdmin)都一律按集团路由处理。商户token被
 * resolveQueryRoute独立路由到集团域名时，后端认不出这个账号类型，就会报
 * "Account type does not match the admin site"(这正是 libs/http/tenantRequest.js
 * 顶部注释2026-11-07就记录过的已知坑，这次是新增的测试账号链路又没接住)。改为显式
 * 接收 forceTenant 并透传，调用方(loginMerchantAdmin拿到商户token时)必须显式传true。
 * @param {boolean} [forceTenant=false]
 */
export function ensureSufficientBalance(adminToken, userId, token, minAmount, forceTenant = false) {
    const bal = getAccountBalance(token);
    if (bal && bal.balance >= minAmount) return true;

    console.warn(`[${TAG}] 余额(${bal && bal.balance})不足${minAmount}，先尝试人工充值${RECHARGE_AMOUNT}(免打码,amountOfCode=0)`);
    manualRecharge(adminToken, userId, RECHARGE_AMOUNT, 0, 'TestAccountWithdraw top-up', 3, forceTenant);
    sleep(2);

    const balAfterManual = getAccountBalance(token);
    if (balAfterManual && balAfterManual.balance >= minAmount) {
        console.log(`[${TAG}] ✅ 人工充值生效，当前余额: ${balAfterManual.balance}`);
        return true;
    }

    console.warn(`[${TAG}] ⚠️ 人工充值后余额仍不足，疑似"假成功"已知问题，降级走前台真实充值兜底`);
    for (let i = 0; i < 5; i++) {
        frontendRecharge(token, adminToken, userId, RECHARGE_AMOUNT, forceTenant);
        sleep(2);
        const checkBal = getAccountBalance(token);
        if (checkBal && checkBal.balance >= minAmount) {
            console.log(`[${TAG}] ✅ 前台兜底充值生效，当前余额: ${checkBal.balance}`);
            return true;
        }
    }
    console.error(`[${TAG}] ❌ 前台兜底充值5次后余额仍不足，可能环境充值通道本身不可用`);
    return false;
}

/**
 * 创建全新测试账号(仅创建+登录，不充值不绑卡不设密码)
 * ⚠️ 2027-01-01 同上(见ensureSufficientBalance注释)：原来固定写死 forceTenant=false
 * 传给 setupTestAccount，商户token(loginMerchantAdmin)调用方会被错误路由到集团域名。
 * @param {boolean} [forceTenant=false]
 */
export function createFreshTestAccount(adminToken, forceTenant = false) {
    const account = uniqueAccount();
    return setupTestAccount(adminToken, account, MEMBER_PASSWORD, '测试账号模拟提现-k6自动化', TENANT_ID, forceTenant);
}

/**
 * 在全新测试账号基础上走完整链路：充值免打码余额 + 设提现密码 + 绑定银行卡。
 * 复用 usdtWithdrawLimitVerify.js 的 setupFreshWithdrawableMember 同款已验证逻辑，
 * 只是把"注册会员"换成"创建测试账号"。
 *
 * 返回 null 表示前置链路本身失败(创建/充值/绑卡这类前置能力本身不可用，与"模拟出款"
 * 这个待验证功能无关)。设密码这一步即使报错(比如5061账号类型拦截)也不会让函数返回
 * null——这正是本次需求待验证的核心点，要把真实结果透传给调用方的用例文件，不能在
 * helper 里就悄悄吞掉或预判。返回对象里的 pwdMsgCode 就是设密码这一步的真实 msgCode，
 * 由每条用例文件自己判断"入口放开了没有"。
 *
 * ⚠️ 2027-01-01 踩坑修复：原来内部调用 createFreshTestAccount/ensureSufficientBalance/
 * getBankCode 时都固定写死 forceTenant=false，不管调用方(loginAdmin集团token还是
 * loginMerchantAdmin商户token)实际拿到的是哪种token。TC21等35个用例文件(cases/目录
 * TC21~TC55，除TC06/TC24不经过本函数)都是先loginMerchantAdmin()拿商户token，再直接
 * 传给本函数——商户token被当成false(集团路由)处理，被resolveQueryRoute错误路由到
 * 集团域名，创建测试账号这步直接报13208"Account type does not match the admin
 * site"，后面流程全部无法继续。现在显式接收forceTenant并逐层透传。
 * @param {boolean} [forceTenant=false] - 调用方用loginMerchantAdmin()拿到商户token时必须传true
 */
export function makeWithdrawableTestAccount(adminToken, forceTenant = false) {
    const member = createFreshTestAccount(adminToken, forceTenant);
    if (!member.ok) {
        console.error(`[${TAG}] ❌ 创建测试账号失败，无法继续`);
        return null;
    }
    const { userId, token, account } = member;

    if (!ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT, forceTenant)) {
        console.error(`[${TAG}] ❌ 测试账号充值失败: account=${account}`);
        return null;
    }

    const pwdRes = setWithdrawPassword(token, WITHDRAW_PASSWORD);
    const pwdMsgCode = pwdRes && pwdRes.msgCode;

    const bankCode = getBankCode(adminToken, '1', forceTenant) || undefined;
    if (!addFrontBankCard(token, bankCode)) {
        console.error(`[${TAG}] ❌ 测试账号绑定银行卡失败: account=${account}`);
        return null;
    }

    return { ...member, pwdRes, pwdMsgCode };
}

/**
 * 提交一笔提现，返回完整上下文(member/amount/walletId/categoryId/submitTime/balBefore/
 * submitOk/res)，供需要"已提交订单"的用例文件(TC9~TC18)开头统一调用。每个独立文件都
 * 会各自调用一次，各自产生全新的账号+订单，不跨文件共享(独立执行的必然代价，换来
 * 互不依赖、可以任意顺序任意次数单独跑)。
 *
 * 2027-01-01 新增 balAfter/orderNo/orderState：用户反馈"只看msgCode=0看不出到底提现
 * 了多少、怎么证明确实成功"，所以提交成功后立即多查一次余额+反查一次真实订单，
 * 作为每条用例 actual 里可以展示、用户能自己拿去后台核实的硬证据：
 *   - balAfter：提交后的余额(跟balBefore对比能看出实际扣了多少)；
 *   - orderNo：真实订单号，调用方可以在actual里打印出来，用户拿这个订单号去后台
 *     「提现订单」页按订单号精确查询，肉眼核实这笔订单确实存在、金额对不对；
 *   - orderState：反查到的订单状态(提交瞬间通常是Wait)。
 * 反查失败(查不到对应订单)时这三个字段都是 null，不影响 submitOk，调用方自己决定
 * 怎么展示"反查不到"这个异常情况。
 *
 * ⚠️ 2027-01-01 同上(见makeWithdrawableTestAccount注释)：新增forceTenant并透传，
 * 调用方用loginMerchantAdmin()拿商户token时必须显式传true，否则创建测试账号这步
 * 会被错误路由到集团域名报13208。
 * @param {boolean} [forceTenant=false]
 */
export function submitFreshWithdrawOrder(adminToken, forceTenant = false) {
    const member = makeWithdrawableTestAccount(adminToken, forceTenant);
    if (!member) return null;

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const balBefore = getAccountBalance(member.token);
    const submitTime = Date.now();
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    if (!res || res.msgCode !== 0) return { member, amount, submitOk: false, res };

    const balAfter = getAccountBalance(member.token);
    const history = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history.find((o) => Math.abs(amount - o.amount) < 0.01) || history[0] || null;

    return {
        member, amount, walletId, categoryId, submitTime, balBefore, submitOk: true, res,
        balAfter,
        orderNo: order ? order.orderNo : null,
        orderState: order ? order.withdrawState : null,
    };
}

/**
 * 构造一个全新正式会员账号(userType:0)并走完整可提现链路：前台注册 + 充值免打码
 * 余额 + 设提现密码 + 绑定银行卡。TC48需要"1笔正式账号订单"和测试账号订单对比，
 * 与 makeWithdrawableTestAccount 的唯一区别是"创建账号"这一步——测试账号走后台
 * AddUsers(userType:1)，这里走前台Register(userType:0，与改造前完全一致，参考
 * cases/TC06_formalAccountRegression.js 已验证过的写法)。其余充值/设密码/绑卡逻辑
 * 原样复用已验证过的 ensureSufficientBalance/setWithdrawPassword/getBankCode/
 * addFrontBankCard，不重新实现。
 *
 * @param {boolean} [forceTenant=false] - 调用方用loginMerchantAdmin()拿商户token时必须传true
 */
export function makeWithdrawableFormalAccount(adminToken, forceTenant = false) {
    const phone = generateRandomPhone('91');
    const regRes = phoneRegister(phone, {}, MEMBER_PASSWORD, '');
    const token = regRes && regRes.data && regRes.data.token;
    if (!token) {
        console.error(`[${TAG}] ❌ 正式会员注册失败: phone=${phone}`);
        return null;
    }

    let userId = null;
    for (let i = 0; i <= 4; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account: phone, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false, forceTenant });
        userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) break;
        sleep(2);
    }
    if (!userId) {
        console.error(`[${TAG}] ❌ 反查不到正式会员userId: phone=${phone}`);
        return null;
    }

    if (!ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT, forceTenant)) {
        console.error(`[${TAG}] ❌ 正式会员充值失败: phone=${phone}`);
        return null;
    }

    const pwdRes = setWithdrawPassword(token, WITHDRAW_PASSWORD);
    const bankCode = getBankCode(adminToken, '1', forceTenant) || undefined;
    if (!addFrontBankCard(token, bankCode)) {
        console.error(`[${TAG}] ❌ 正式会员绑定银行卡失败: phone=${phone}`);
        return null;
    }

    return { userId, token, account: phone, pwdRes, pwdMsgCode: pwdRes && pwdRes.msgCode };
}

/**
 * 在正式会员基础上提交一笔提现，返回结构与 submitFreshWithdrawOrder 对齐(member/
 * amount/submitOk/res/orderNo等)，供TC48构造"混合批量回调"里的"真实订单"一侧使用。
 *
 * ⚠️ 刻意不走 runBackendWithdrawApproval(锁定+确认直接到成功状态)——本函数提交后
 * 订单停留在待审核(Wait)状态，留给"批量手工回调"接口去处理，这正是TC48/TC49要
 * 验证的对象；如果提前把订单确认成功，批量回调接口就没有"待处理"的订单可以处理了。
 *
 * @param {boolean} [forceTenant=false]
 */
export function submitFreshWithdrawOrderFormal(adminToken, forceTenant = false) {
    const member = makeWithdrawableFormalAccount(adminToken, forceTenant);
    if (!member) return null;

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const balBefore = getAccountBalance(member.token);
    const submitTime = Date.now();
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    if (!res || res.msgCode !== 0) return { member, amount, submitOk: false, res };

    const balAfter = getAccountBalance(member.token);
    const history = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history.find((o) => Math.abs(amount - o.amount) < 0.01) || history[0] || null;

    return {
        member, amount, walletId, categoryId, submitTime, balBefore, submitOk: true, res,
        balAfter,
        orderNo: order ? order.orderNo : null,
        orderState: order ? order.withdrawState : null,
    };
}

/**
 * 轮询GetWithdrawHistory直到对应订单变Pass或超时，返回{finalState, elapsedSec, timedOut}。
 * "还在处理中"判定用Wait(不是Submitted，2026-12-31实测反查确认，见TC11用例文件注释)。
 */
export function pollUntilFinal(member, submitTime, amount) {
    const start = Date.now();
    let elapsedSec = 0;
    let finalState = null;
    while (elapsedSec < MAX_WAIT_SEC) {
        const history = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
        const order = history.find((o) => Math.abs(amount - o.amount) < 0.01) || history[0];
        finalState = order && order.withdrawState;
        if (finalState && finalState !== 'Wait') break;
        sleep(POLL_INTERVAL_SEC);
        elapsedSec = Math.round((Date.now() - start) / 1000);
    }
    elapsedSec = Math.round((Date.now() - start) / 1000);
    return { finalState, elapsedSec, timedOut: elapsedSec >= MAX_WAIT_SEC && finalState === 'Wait' };
}

// ============================================================
// 以下为分组四~十(TC19~TC55)新增的共享函数(2026-12-31)。
// 每个函数都只做"查询/发起请求 + 返回原始/规整后的数据"，不做业务判定——判定逻辑
// 留在各自的 cases/ 独立文件里，和前面 18 个函数保持同样的分工原则。
// ============================================================

/**
 * 查会员在GetPageList里的完整条目(主要用于取packageId渠道归属)。
 * 整段逻辑迁移自 ../autoWithdrawFullVerify.js 的 getUserListItem()，未改动判断逻辑，
 * 只是补充了forceTenant参数并改为返回null而不是throw(这里是查询类helper，交由调用方
 * 的用例文件自行决定查不到时passed给什么)。
 */
export function getUserListItem(adminToken, userId, forceTenant = false) {
    const res = tenantRequest('/api/Users/GetPageList', { userId, pageNo: 1, pageSize: 20, orderBy: 'Desc' }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}][GetUserListItem] 查询失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return null;
    }
    const list = (res.data && res.data.list) || [];
    return list.find((x) => Number(x.userId) === Number(userId)) || list[0] || null;
}

/**
 * 查自动出款配置，按packageId匹配渠道专属规则，否则落到默认规则。
 * 整段匹配逻辑迁移自 ../autoWithdrawFullVerify.js 的 pickConfig()(该文件注释里标注
 * "从autoWithdrawBetRatioVerify.js复制过来")，未改动判断逻辑。与原函数的区别：查不到
 * 任何可用规则(非默认规则未命中且默认规则也未开启，或接口本身查询失败)时返回null，
 * 不throw——TC20需要用"返回null"来判定"这个商户当前没有已开启的自动出款规则，前提
 * 条件不满足"，不应该让整条用例因为throw而直接报错退出。
 */
export function pickAutoWithdrawConfig(adminToken, packageId, forceTenant = false) {
    const res = tenantRequest('/api/AutoWithdrawConfig/Get', {}, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}][PickAutoWithdrawConfig] 查询失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return null;
    }
    const configs = Array.isArray(res.data) ? res.data : [];
    const def = configs.find((c) => c.isDefaultConfig === true);
    const matched = configs.find((c) => !c.isDefaultConfig &&
        String(c.allowPackageIds || '').split(',').map((s) => s.trim()).filter(Boolean).map(Number).includes(Number(packageId)));
    if (matched && matched.configState === 1) return matched;
    if (def && def.configState === 1) return def;
    return null;
}

/**
 * 查会员详情完整data对象(/api/Users/GetUserDetail)。整段逻辑迁移自
 * ../autoWithdrawFullVerify.js 的 getUserDetail()，补forceTenant参数，查询失败返回null
 * 而不是throw(同上，交由调用方判定)。响应结构里多个子对象(usersBaseRsp/
 * accountFundsRsp/activeTodayRsp/accountSummaryRsp/userDepositWithdrawInfo/
 * registerSourceRsp)已由2026-12-31的接口搜索子代理交叉验证过字段名，见各TC32~TC39
 * 用例文件注释。
 */
export function getUserDetail(adminToken, userId, forceTenant = false) {
    const res = tenantRequest('/api/Users/GetUserDetail', { userId }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
    if (!res || res.msgCode !== 0 || !res.data) {
        console.error(`[${TAG}][GetUserDetail] 查询失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return null;
    }
    return res.data;
}

/**
 * 后台「提现订单」主列表通用查询(/api/WithdrawOrder/GetWithdrawOrderPageList)，
 * 供TC23/TC24/TC25/TC40/TC41/TC44/TC46等分组五~七里"查后台提现订单列表"类用例复用。
 * payload字段取自项目里多处既有调用方(usdtWithdrawLimitVerify.js、channelFunnelVerify
 * .test.js、agentTeamReport.test.js等)交叉确认的标准写法：withdrawState/startTime/
 * endTime/pageNo/pageSize/dateType:1/orderBy:'Desc'/sortField:''，userId可选。
 * extraPayload用于TC25尝试传orderNo等未经验证的扩展字段(见该用例文件注释)。
 * 返回data.list数组(查询失败返回null，和前面其它查询类helper保持一致的三态设计)。
 */
export function fetchWithdrawOrderPageList(adminToken, { userId, withdrawState = '', startTime = 0, endTime = Date.now(), pageNo = 1, pageSize = 200, extraPayload = {} } = {}, forceTenant = false) {
    const payload = Object.assign({
        withdrawState, startTime, endTime, pageNo, pageSize, dateType: 1, orderBy: 'Desc', sortField: ''
    }, userId !== undefined ? { userId } : {}, extraPayload);
    const res = tenantRequest('/api/WithdrawOrder/GetWithdrawOrderPageList', payload, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}][FetchWithdrawOrderPageList] 查询失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return null;
    }
    return (res.data && res.data.list) || [];
}

/**
 * 查会员账变记录(/api/Financial/GetPageList)，从TC10/TC16两个用例文件里完全相同的
 * 内联查询逻辑提取而来(分组六TC35需要同样的调用方式，避免第三次复制粘贴)。
 */
export function fetchFinancialRecords(adminToken, userId, startTime, endTime) {
    return fetchAllPages(
        (pageNo) => tenantRequest('/api/Financial/GetPageList', {
            searchUserIdType: 1, userId,
            startTime, endTime,
            pageNo, pageSize: 200, orderBy: 'Desc'
        }, { token: adminToken, isDesk: false }),
        { pause: 0.2, maxPages: 5 }
    );
}

/**
 * 以下几个"xxxRaw"函数直连 tenantRequest，返回完整响应(含msgCode/msg)，不像
 * ../backendWithdrawApi.js 里同名(去掉Raw后缀)的封装函数那样只返回boolean。
 * TC21/22/29/30/31这类"预期被拦截，需要精确区分'是不是因为测试账号'还是'别的原因
 * 失败(比如channelId/orderNo本身无效)'"的用例，必须看到真实msgCode/msg才能下判断，
 * 用会吞掉细节的boolean版本会让assertCase的actual退化成"true/false"，看不出原因。
 * payload字段和接口路径与 ../backendWithdrawApi.js 完全一致，只是换了返回值形态。
 */
export function getCanWithdrawChannelByOrderRaw(adminToken, userId, orderNo, createTime, forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/GetCanWithdrawChannelByOrder', {
        remark: 'TestAccountWithdraw-k6自动化', userId, orderNo, createTime
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

export function thirdWithdrawRaw(adminToken, userId, orderNo, createTime, channelId, forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/ThirdWithdraw', {
        orderNo, userId, createTime, remark: 'TestAccountWithdraw-k6自动化', withdrawChannelId: channelId
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

export function lockWithdrawOrderRaw(adminToken, userId, orderNo, createTime, forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/LockWithdrawOrder', {
        userId, orderNo, createTime, remark: 'TestAccountWithdraw-k6自动化'
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

export function cancelWithdrawOrderRaw(adminToken, userId, orderNo, createTime, remark = 'TestAccountWithdraw-k6自动化', forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/CancelWithdrawOrder', {
        orderNo, userId, createTime, remark
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

export function artificialConfirmWithdrawOrderRaw(adminToken, userId, orderNo, createTime, remark = 'TestAccountWithdraw-k6自动化', forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/ArtificialConfirmWithdrawOrder', {
        orderNo, userId, createTime, remark
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

/**
 * 批量手工回调(TC48/TC49，对应TESTCASES.md分组八、"开放问题"第3条，2027-01-01用户
 * 提供真实接口)：/api/WithdrawOrder/SubmitArtificialBatchHandleWithdrawOrder。
 *
 * ⚠️ operationTypye(注意两个e)是后端真实字段名，用户抓包确认，不是拼写错误，照抄
 * 不要"修正"成operationType。operationType="4"是用户给出的真实payload值。响应只是
 * {"code":0,"msg":"Succeed","msgCode":0}这类"提交请求本身成功"的确认，不代表逐笔
 * 订单的处理结果——逐笔结果要另外查 getArtificialBatchHandleLogRaw。
 *
 * @param {string[]} orderNoList - 要批量处理的订单号数组(可混合测试账号/正式账号订单)
 * @param {string} [operationType='4'] - 对应payload里的operationTypye字段
 * @param {boolean} [forceTenant=false]
 */
export function submitArtificialBatchHandleWithdrawOrderRaw(adminToken, orderNoList, operationType = '4', forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/SubmitArtificialBatchHandleWithdrawOrder', {
        operationTypye: operationType, orderNoList,
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

/**
 * 查询批量手工回调处理日志(TC48/TC49配套查询接口，2027-01-01用户提供)：
 * /api/WithdrawOrder/GetPageListArtificialBatchHandleLog。
 *
 * ⚠️ 2027-01-01用户给出的真实响应示例里，同一个orderNo出现了两条历史记录
 * (operationType分别是2和4、createTime不同)——说明这是"操作历史日志表"，不是订单
 * 状态机，同一订单可能被记录多次。调用方应该按"本次提交批量回调的时间窗口
 * (startTime取提交前的时刻) + operationType"过滤出本次操作产生的新记录，不要只按
 * orderNo判断"有没有出现过"，否则会被历史上别的操作记录误判。
 *
 * @param {number} pageNo
 * @param {number} pageSize
 * @param {boolean} [forceTenant=false]
 */
export function getArtificialBatchHandleLogRaw(adminToken, startTime, endTime, pageNo = 1, pageSize = 20, forceTenant = false) {
    return tenantRequest('/api/WithdrawOrder/GetPageListArtificialBatchHandleLog', {
        startTime, endTime, pageNo, pageSize, orderBy: 'Desc',
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID, forceTenant });
}

/**
 * 分页拉取会员站内消息列表，按标题计数。整段逻辑迁移自
 * ../../mixedStress/mixedBehaviorStress.test.js 的 countPlatformMessages()，TC53需要
 * 同样的调用方式去确认"提现到账"站内消息标题。三个踩坑点原样保留(见该文件原注释)：
 *   1. GetUserMessagePageList 无现成封装，必须自己直连 tenantRequest 拼。
 *   2. pageSize 超过约30会报错(msgCode=6)，这里固定用20。
 *   3. 不能用 tenantQueryRequest(会自动注入orderBy导致签名校验失败msgCode=3)，必须
 *      用 tenantRequest 裸传 pageNo/pageSize。
 */
export function countPlatformMessages(token) {
    const counts = { 'Account recharge notification': 0, 'Withdrawal Request Received': 0, 'Withdrawal arrival notification': 0 };
    let pageNo = 1;
    const pageSize = 20;
    for (let guard = 0; guard < 20; guard++) {
        const resp = tenantRequest('/api/User/GetUserMessagePageList', { pageNo, pageSize }, { token, isDesk: true });
        const list = (resp && resp.data && resp.data.list) || [];
        for (const m of list) {
            if (counts[m.title] !== undefined) counts[m.title]++;
        }
        const totalPage = (resp && resp.data && resp.data.totalPage) || 1;
        if (list.length === 0 || pageNo >= totalPage) break;
        pageNo++;
        sleep(0.3);
    }
    return counts;
}
