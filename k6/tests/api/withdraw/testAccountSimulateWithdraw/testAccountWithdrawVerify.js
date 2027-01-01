/**
 * ⚠️ 已废弃(2026-12-31)——保留仅作历史参考，请改用 cases/ 目录下的独立用例文件。
 *
 * 废弃原因：用户明确要求"先把所有脚本写好，并且每个用例都是单独执行的，方便后续
 * 手动逐条跑，看是否符合实际情况，先不要造数据"。本文件是把TC1~TC18全部串联在一个
 * export default function()里顺序执行的单体脚本，用全局变量entryUnlocked做"TC1
 * 决定后续是否跳过"的串联依赖，不满足"每条用例独立执行"的要求。
 *
 * 新结构：testAccountWithdrawHelpers.js(共享前置链路+小工具函数) + cases/TC01~TC18
 * 共18个独立文件，每个都能单独 k6 run，不依赖其它用例的执行顺序或中间状态。本文件
 * 里记录的3个脚本bug修复过程(GetWithdrawHistory查询函数重写、pageSize上限、
 * withdrawState=Wait而非Submitted)已原样迁移进 helper 模块的函数注释里，不会因为
 * 废弃这个文件而丢失。
 *
 * 运行新脚本示例：
 *   k6 run -e TENANT_ID=3004 cases/TC01_firstSetPassword.js
 *   k6 run -e TENANT_ID=3004 cases/TC15_autoPassWithin3Min.js
 *
 * ———— 以下为原文件内容，不再维护 ————
 *
 * 测试账号提现模拟出款 —— 主验证脚本（覆盖测试用例文档分组一、二、三，TC1~TC18）
 *
 * 对应测试用例文档：TESTCASES.md（同目录）。需求来源：
 * saas-dev#1「测试账号提现模拟出款成功」，GitHub Issue 当前状态为 Todo。
 *
 * 核心待验证点：
 *   - 测试账号(userType:1)设密码/提现是否还报账号类型限制(msgCode:5061)
 *   - 若已放开：余额/密码/限额/打码量等校验是否与正式账号一致(不是靠5061被连带放过，
 *     也不是反过来因为账号类型限制被连带挡掉了本该触发的业务校验)
 *   - 提交后订单是否2～3分钟内自动变成功(等效"后台人工确认通过")，最迟5分钟硬上限
 *   - 这笔订单是否真的不出现在后台待审核队列里(人工审核流程被跳过)
 *
 * 方法论(2026-12-31)：功能可能完全未开发/部分开发/已上线，脚本不预设任何一种状态——
 * 用 TC1(入口探测)的结果决定分组一二三里依赖"入口已放开"的用例，是继续完整验证还是
 * 标记"阻塞/待开发"(assertCase的passed传null，不是false)。TC1本身是明确的PASS/FAIL
 * 判定(需求稿写的预期结果就是"成功，不再报5061")，不是null。这样跑出来的结果就是
 * "模拟出款功能当前真实开发到什么程度"的权威依据，不是猜测。
 *
 * 独立数据源原则：
 *   - "是否进了待审核队列" 查 GetWithdrawLockPageList(后台独立接口)，不看前台提示文案
 *   - "账变记录" 查 Financial/GetPageList(后台独立接口)
 *   - "订单状态是否变成功" 轮询前台 GetWithdrawHistory，不靠脚本自己数了几次
 *   - "余额不足/密码错误/打码量未清0 是否正确拦截" 只判断"不是5061"（不猜测正式账号
 *     在同样场景下具体报什么错误码——这是开放问题，没有现成记录，不编造）
 *
 * 一个测试用例一个全新测试账号（用户明确要求），不复用账号。TC6(正式账号回归)例外，
 * 用正式会员(userType:0)而非测试账号。
 *
 * 前台会员token约55秒失效(项目既有踩坑记录)，本脚本每次用会员token前检查距上次登录
 * 是否超过 TOKEN_TTL_MS，超过就用 loginFrontendUser 重新登录刷新。
 *
 * 充值免打码+绑卡+设密码的完整链路，复用 usdtWithdrawLimitVerify.js 的
 * setupFreshWithdrawableMember 同款已验证逻辑（人工充值"假成功"自动降级到前台真实
 * 充值兜底，见 ensureSufficientBalance 注释），只是把"注册会员"换成"创建测试账号"。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 testAccountWithdrawVerify.js
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { assertCase } from '../../../../libs/testAssert.js';
import { setupTestAccount } from './testAccountApi.js';
import { phoneRegister } from '../../login/register.test.js';
import { generateRandomPhone } from '../../../utils/accountGenerator.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet, setWithdrawPassword } from '../withdrawApi.js';
import { getWithdrawLockPageList, runBackendWithdrawApproval } from '../backendWithdrawApi.js';
import { manualRecharge } from '../../recharge/manualRecharge.js';
import { frontendRecharge } from '../../recharge/rechargeService.js';
import { addFrontBankCard, getBankCode } from '../addWalletApi.js';
import { getAccountBalance } from '../../balance/balance.test.js';
import { fetchAllPages } from '../../../../libs/common/paging.js';

export const options = {
    scenarios: {
        default: {
            executor: 'shared-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '40m',
        },
    },
};

const TAG = 'TestAccountWithdraw';
const TENANT_ID = __ENV.TENANT_ID;
if (!TENANT_ID) {
    throw new Error(`[${TAG}] 必须通过 -e TENANT_ID=xxx 指定租户（缺省会默认打到3004，容易误判，见项目既往踩坑记录）`);
}
const MEMBER_PASSWORD = 'qwer1234';
const WITHDRAW_PASSWORD = '123456';
const WITHDRAW_TYPE = 'BankCard';
const RECHARGE_AMOUNT = 80000;
const ACCOUNT_TYPE_BLOCKED_MSG_CODE = 5061;
const POLL_INTERVAL_SEC = 10;
const MAX_WAIT_SEC = 6 * 60; // 6分钟：覆盖需求稿"最迟5分钟"硬上限 + 余量，超过判超时

// TC1(入口探测)的结果，决定后续依赖"入口已放开"的用例是继续验证还是标记阻塞跳过
let entryUnlocked = null;

// ---------- 小工具 ----------

function uniqueAccount() {
    // 测试账号 account 字段格式和手机号一致(用户给的真实示例 911231199721)，直接复用
    // generateRandomPhone 保证全局唯一，countryCode 固定 '91' 跟用户示例一致
    return generateRandomPhone('91');
}

function getCategoryId(basicInfo, withdrawType) {
    const list = (basicInfo && basicInfo.withdrawCategoryList) || [];
    const hit = list.find((c) => c.withdrawType === withdrawType);
    return hit ? hit.id : null;
}

/**
 * ⚠️ 2027-01-01 修复：原先读的字段名是 basicInfo.withdrawAmountList，真实字段名是
 * fixedWithdrawAmountList，导致一直走200兜底分支未真正从配置选值；同时补上
 * minAmount 过滤(参考TC43/TC05b实测踩坑：档位里的值不保证都≥该渠道minAmount，
 * 选到小于它的档位会被后端拒绝 msgCode=10023)。详见同目录
 * testAccountWithdrawHelpers.js 里对应函数的修复说明。
 */
function pickWithdrawAmount(basicInfo, balance, withdrawType = WITHDRAW_TYPE) {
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
function doWithdrawApply(token, amount, walletId, withdrawCategoryId, withdrawType, withdrawPassword = WITHDRAW_PASSWORD) {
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
 */
function fetchWithdrawHistory(token, startTime, endTime, pageNo = 1, pageSize = 20) {
    const resp = tenantRequest('/api/Withdraw/GetWithdrawHistory', {
        withdrawType: '', withdrawState: '', startTime, endTime, pageNo, pageSize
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
 */
function ensureSufficientBalance(adminToken, userId, token, minAmount) {
    const bal = getAccountBalance(token);
    if (bal && bal.balance >= minAmount) return true;

    console.warn(`[${TAG}] 余额(${bal && bal.balance})不足${minAmount}，先尝试人工充值${RECHARGE_AMOUNT}(免打码,amountOfCode=0)`);
    manualRecharge(adminToken, userId, RECHARGE_AMOUNT, 0, 'TestAccountWithdraw top-up', 3, false);
    sleep(2);

    const balAfterManual = getAccountBalance(token);
    if (balAfterManual && balAfterManual.balance >= minAmount) {
        console.log(`[${TAG}] ✅ 人工充值生效，当前余额: ${balAfterManual.balance}`);
        return true;
    }

    console.warn(`[${TAG}] ⚠️ 人工充值后余额仍不足，疑似"假成功"已知问题，降级走前台真实充值兜底`);
    for (let i = 0; i < 5; i++) {
        frontendRecharge(token, adminToken, userId, RECHARGE_AMOUNT, false);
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

/** 创建全新测试账号(仅创建+登录，不充值不绑卡不设密码) */
function createFreshTestAccount(adminToken) {
    const account = uniqueAccount();
    return setupTestAccount(adminToken, account, MEMBER_PASSWORD, '测试账号模拟提现-k6自动化', TENANT_ID, false);
}

/**
 * 在全新测试账号基础上走完整链路：充值免打码余额 + 设提现密码 + 绑定银行卡。
 * 复用 usdtWithdrawLimitVerify.js 的 setupFreshWithdrawableMember 同款已验证逻辑，
 * 只是把"注册会员"换成"创建测试账号"。返回 null 表示前置链路本身失败(与"模拟出款"
 * 这个待验证功能无关，是测试账号充值/绑卡这类前置能力本身不可用)。
 */
function makeWithdrawableTestAccount(adminToken) {
    const member = createFreshTestAccount(adminToken);
    if (!member.ok) {
        console.error(`[${TAG}] ❌ 创建测试账号失败，无法继续`);
        return null;
    }
    const { userId, token, account } = member;

    if (!ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT)) {
        console.error(`[${TAG}] ❌ 测试账号充值失败: account=${account}`);
        return null;
    }

    const pwdRes = setWithdrawPassword(token, WITHDRAW_PASSWORD);

    const bankCode = getBankCode(adminToken, '1', false) || undefined;
    if (!addFrontBankCard(token, bankCode)) {
        console.error(`[${TAG}] ❌ 测试账号绑定银行卡失败: account=${account}`);
        return null;
    }

    return { ...member, pwdRes };
}

// ---------- TC1: 入口探测(决定性用例) ----------

function runTC1(adminToken) {
    const member = createFreshTestAccount(adminToken);
    if (!member.ok) {
        assertCase({
            caseName: 'TC1-测试账号首次设置提现密码',
            scenario: '全新测试账号(userType:1,未设过提现密码)，调用设置提现密码接口',
            expected: '成功，不再报5061；规则与正式账号一致(Jay已确认)',
            actual: '创建测试账号本身失败，无法继续验证',
            passed: null,
        });
        return { unlocked: null, member: null };
    }

    const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
    const msgCode = pwdRes && pwdRes.msgCode;
    const unlocked = msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({
        caseName: 'TC1-测试账号首次设置提现密码',
        scenario: '全新测试账号(userType:1,未设过提现密码)，调用设置提现密码接口',
        expected: '成功，不再报5061；规则与正式账号一致(Jay已确认)',
        actual: `msgCode=${msgCode} msg=${pwdRes && pwdRes.msg}`,
        memberId: member.account,
        passed: unlocked,
    });

    return { unlocked, member, pwdMsgCode: msgCode };
}

/** 统一的"因TC1显示入口未放开而阻塞"占位断言，避免每条用例重复写同样的文案 */
function blockedByEntry(caseName, scenario, expected) {
    assertCase({
        caseName,
        scenario,
        expected,
        actual: `上游TC1显示测试账号入口未放开(entryUnlocked=${entryUnlocked})，功能疑似尚未开发，阻塞跳过`,
        passed: null,
    });
}

// ---------- 分组一：提现入口放开 + 基础规则一致性 ----------

function runTC2(adminToken) {
    const caseName = 'TC2-测试账号提交提现';
    const scenario = '已设密码的测试账号，正常发起提现';
    const expected = '成功受理，不再报5061(验收标准1)';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return null; }

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return null;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const msgCode = res && res.msgCode;
    const pass = msgCode === 0;

    assertCase({ caseName, scenario, expected, actual: `msgCode=${msgCode} msg=${res && res.msg}`, memberId: member.account, passed: pass });
    return pass ? { member, amount, walletId, categoryId, submitTime: Date.now() } : null;
}

function runTC3(adminToken) {
    const caseName = 'TC3-余额校验一致';
    const scenario = '测试账号余额不足(0,未充值)时发起提现';
    const expected = '和正式账号一样被拦截(不因为是测试账号就放过余额校验)，且拦截原因不应是5061';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return; }

    const member = createFreshTestAccount(adminToken);
    if (!member.ok) { assertCase({ caseName, scenario, expected, actual: '创建测试账号失败，无法继续', passed: null }); return; }

    const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
    if (pwdRes && pwdRes.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({ caseName, scenario, expected, actual: `设密码本身仍报5061(与TC1判定矛盾,msgCode=${pwdRes.msgCode})，无法继续验证余额校验`, memberId: member.account, passed: null });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = (basicInfo && basicInfo.withdrawAmountList && basicInfo.withdrawAmountList[0]) || 200;
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const msgCode = res && res.msgCode;
    const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({ caseName, scenario, expected, actual: `msgCode=${msgCode} msg=${res && res.msg}`, memberId: member.account, passed: pass });
}

function runTC4(adminToken) {
    const caseName = 'TC4-提现密码校验一致';
    const scenario = '已设密码+已充值绑卡的测试账号，提现时故意传错提现密码';
    const expected = '和正式账号一样被拦截，且拦截原因不应是5061';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return; }

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) { assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null }); return; }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const wrongPassword = WITHDRAW_PASSWORD === '654321' ? '112233' : '654321';
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE, wrongPassword);
    const msgCode = res && res.msgCode;
    const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({ caseName, scenario, expected, actual: `msgCode=${msgCode} msg=${res && res.msg}`, memberId: member.account, passed: pass });
}

function runTC5(adminToken) {
    const caseName = 'TC5-打码量校验一致';
    const scenario = '测试账号走"正常充值"(有打码量,amountOfCode=1,非免打码)后立即提现，打码量未清0';
    const expected = '和正式账号一样被拦截(打码量归零逻辑保持现状，对测试账号不生效，这不是本需求新增规则)';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return; }

    const member = createFreshTestAccount(adminToken);
    if (!member.ok) { assertCase({ caseName, scenario, expected, actual: '创建测试账号失败，无法继续', passed: null }); return; }

    manualRecharge(adminToken, member.userId, RECHARGE_AMOUNT, 1, 'TC5 top-up with code', 3, false);
    sleep(2);
    const bal = getAccountBalance(member.token);
    if (!bal || bal.balance < 200) {
        assertCase({ caseName, scenario, expected, actual: `充值(带打码量)后余额仍不足(${bal && bal.balance})，无法继续`, memberId: member.account, passed: null });
        return;
    }

    const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
    if (pwdRes && pwdRes.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({ caseName, scenario, expected, actual: `设密码本身仍报5061(与TC1判定矛盾)`, memberId: member.account, passed: null });
        return;
    }

    const bankCode = getBankCode(adminToken, '1', false) || undefined;
    addFrontBankCard(member.token, bankCode);

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, bal.balance);
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const msgCode = res && res.msgCode;
    const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({ caseName, scenario, expected, actual: `msgCode=${msgCode} msg=${res && res.msg}`, memberId: member.account, passed: pass });
}

/** TC6：正式账号(userType:0)回归，不依赖"测试账号模拟出款"功能是否开发，始终执行 */
function runTC6(adminToken) {
    const caseName = 'TC6-正式账号不受影响(回归)';
    const scenario = '正式账号完整走一遍提现(申请→处理中→人工确认通过)';
    const expected = '行为与改造前完全一致，不受本次改造影响(验收标准1后半句)';

    const phone = generateRandomPhone('91');
    const regRes = phoneRegister(phone, {}, MEMBER_PASSWORD, '');
    const token = regRes && regRes.data && regRes.data.token;
    if (!token) {
        assertCase({ caseName, scenario, expected, actual: '正式会员注册失败，无法继续', passed: null });
        return;
    }

    let userId = null;
    for (let i = 0; i <= 4; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account: phone, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false });
        userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) break;
        sleep(2);
    }
    if (!userId) {
        assertCase({ caseName, scenario, expected, actual: `反查不到正式会员userId: ${phone}`, passed: null });
        return;
    }

    if (!ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT)) {
        assertCase({ caseName, scenario, expected, actual: '正式会员充值失败，无法继续', memberId: phone, passed: null });
        return;
    }
    setWithdrawPassword(token, WITHDRAW_PASSWORD);
    const bankCode = getBankCode(adminToken, '1', false) || undefined;
    addFrontBankCard(token, bankCode);

    const basicInfo = getWithdrawBasicInfo(token);
    const walletId = getUserWithdrawWallet(token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const applyRes = doWithdrawApply(token, amount, walletId, categoryId, WITHDRAW_TYPE);
    if (!applyRes || applyRes.msgCode !== 0) {
        assertCase({ caseName, scenario, expected, actual: `提现申请失败: msgCode=${applyRes && applyRes.msgCode} msg=${applyRes && applyRes.msg}`, memberId: phone, passed: false });
        return;
    }
    sleep(2);
    // 锁定/审核提现订单这一步，默认集团路由账号(GROUP_ADMIN_TEST/carey_jd_11_12)对
    // 这个模块没有操作权限(msgCode=2 "No operation permission"，2026-12-31实测确认，
    // 和libs/http/groupRouting.js第126-129行记录的已知现象完全一致)。单独换一个
    // forceTenant=true的商户自己后台token，只给这一步用，前面的查询/充值不受影响
    // (集团账号对那些模块有权限，已实测跑通，不用全部换)。
    const merchantAdminToken = tenantAdminLogin(TENANT_ID, true);
    const approvalOk = runBackendWithdrawApproval(merchantAdminToken, userId, WITHDRAW_TYPE, amount, true);

    assertCase({ caseName, scenario, expected, actual: `提交成功,后台审核流程runBackendWithdrawApproval返回=${approvalOk}`, memberId: phone, passed: approvalOk === true });
}

function runTC7(adminToken) {
    const caseName = 'TC7-5秒内重复提交';
    const scenario = '测试账号5秒内重复点击提交提现';
    const expected = '只生成一笔订单(验收标准4,Jay已确认)';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return; }

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) { assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null }); return; }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const since = Date.now() - 1000;

    const res1 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const res2 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE); // 立即第二次，间隔<5秒

    const history = fetchWithdrawHistory(member.token, since, Date.now() + 5000, 1, 20) || [];
    const count = history.length;

    assertCase({
        caseName, scenario, expected,
        actual: `第1次msgCode=${res1 && res1.msgCode} 第2次msgCode=${res2 && res2.msgCode}；前台提现历史记录数=${count}`,
        memberId: member.account,
        passed: count === 1,
    });
}

function runTC8(adminToken) {
    const caseName = 'TC8-超过5秒再提交';
    const scenario = '测试账号提交一笔后，间隔>5秒再提交';
    const expected = '算新的一笔提现，正常生成第二笔订单';
    if (!entryUnlocked) { blockedByEntry(caseName, scenario, expected); return; }

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) { assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null }); return; }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const since = Date.now() - 1000;

    const res1 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    sleep(7); // 明确超过5秒
    const res2 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);

    const history = fetchWithdrawHistory(member.token, since, Date.now() + 5000, 1, 20) || [];
    const count = history.length;

    assertCase({
        caseName, scenario, expected,
        actual: `第1次msgCode=${res1 && res1.msgCode} 第2次msgCode=${res2 && res2.msgCode}；前台提现历史记录数=${count}`,
        memberId: member.account,
        passed: count === 2,
    });
}

// ---------- 分组二：提交后状态与账变 ----------

/** 准备好一笔分组二/三共用的"已提交测试账号提现订单"，避免每条用例重复走一遍完整充值链路 */
function prepareSubmittedOrder(adminToken) {
    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) return null;

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const balBefore = getAccountBalance(member.token);
    const submitTime = Date.now();
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    if (!res || res.msgCode !== 0) return { member, amount, submitOk: false, res };

    return { member, amount, walletId, categoryId, submitTime, balBefore, submitOk: true, res };
}

function runGroup2(adminToken) {
    const caseNames = {
        tc9: 'TC9-提交后余额立即扣减',
        tc10: 'TC10-订单生成+账变记录',
        tc11: 'TC11-初始状态文案',
        tc12: 'TC12-订单备注',
        tc13: 'TC13-全程无三方支付请求',
        tc14: 'TC14-不进人工审核/出款员工操作台',
    };
    if (!entryUnlocked) {
        blockedByEntry(caseNames.tc9, '测试账号提交提现，立即查询余额', '提交瞬间余额已扣减并刷新');
        blockedByEntry(caseNames.tc10, '提交后查后台账变记录', '生成提现订单，写入对应的扣款/冻结账变记录');
        blockedByEntry(caseNames.tc11, '查订单状态', '中文显示「待审核」、英文显示Processing');
        blockedByEntry(caseNames.tc12, '查订单详情的备注字段', '标注「测试账号模拟提现」');
        blockedByEntry(caseNames.tc13, '从提交到出款成功，监控是否有三方支付调用', '全程没有发起任何三方支付请求(验收标准3)');
        blockedByEntry(caseNames.tc14, '提交后查人工审核队列、出款员工操作台', '这笔订单不出现在任何人工处理队列里(验收标准3、5)');
        return null;
    }

    const prepared = prepareSubmittedOrder(adminToken);
    if (!prepared) {
        Object.values(caseNames).forEach((cn) => assertCase({ caseName: cn, scenario: '分组二公共前置', expected: '-', actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null }));
        return null;
    }
    const { member, amount, balBefore, submitOk, res, submitTime } = prepared;
    if (!submitOk) {
        Object.values(caseNames).forEach((cn) => assertCase({ caseName: cn, scenario: '分组二公共前置', expected: '-', actual: `提现申请失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`, memberId: member.account, passed: null }));
        return null;
    }

    // TC9：提交前后余额对比
    const balAfter = getAccountBalance(member.token);
    const beforeVal = balBefore && balBefore.balance;
    const afterVal = balAfter && balAfter.balance;
    assertCase({
        caseName: caseNames.tc9, scenario: '测试账号提交提现，立即查询余额',
        expected: '提交瞬间余额已扣减并刷新，不等到出款成功才扣',
        actual: `提交前余额=${beforeVal} 提交后余额=${afterVal} 预期扣减=${amount}`,
        memberId: member.account,
        passed: typeof beforeVal === 'number' && typeof afterVal === 'number' && (beforeVal - afterVal) >= amount,
    });

    // TC10：账变记录(独立数据源,后台Financial/GetPageList)——不限定financialType(枚举
    // 值未知，开放问题未解答)，只看submitTime前后窗口内该用户是否确实新增了账变记录
    const finList = fetchAllPages(
        (pageNo) => tenantRequest('/api/Financial/GetPageList', {
            searchUserIdType: 1, userId: member.userId,
            startTime: submitTime - 10000, endTime: Date.now() + 10000,
            pageNo, pageSize: 200, orderBy: 'Desc'
        }, { token: adminToken, isDesk: false }),
        { pause: 0.2, maxPages: 5 }
    );
    assertCase({
        caseName: caseNames.tc10, scenario: '提交后查后台账变记录(独立数据源接口,不看前端提示)',
        expected: '生成提现订单，写入对应的扣款/冻结账变记录',
        actual: `提交时间窗口内查到账变记录数=${finList.length}`,
        memberId: member.account,
        passed: finList.length > 0,
    });

    // TC11：初始状态文案——2026-12-31实测确认测试账号提现订单的处理中状态值是Wait，
    // 不是此前(2026-12-17)针对正式账号验证记录的Submitted(两种账号类型底层状态机
    // 用的字符串不同，或Submitted本身是更早期阶段的瞬时值，已实测用remarkToUser等
    // 字段核验，这里以2026-12-31当次独立反查结果为准，不是猜测)
    const history1 = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history1.find((o) => Math.abs(amount - o.amount) < 0.01) || history1[0];
    const state = order && order.withdrawState;
    assertCase({
        caseName: caseNames.tc11, scenario: '查订单状态',
        expected: '中文显示「待审核」、英文显示Processing，与现有文案一致(不改)。本脚本按withdrawState=Wait判定(2026-12-31实测反查确认的处理中状态值)',
        actual: `withdrawState=${state}`,
        memberId: member.account,
        passed: state === 'Wait',
    });

    // TC12：订单备注——2026-12-31实测反查确认真实字段名是remarkToUser(不是remark)，
    // 实测观察到的值是空字符串，如实记录为FAIL(不是null)，不代表一定是bug(也可能
    // 备注写在后台独立可见的字段，前台remarkToUser本就该是空)，留待报告环节说明
    const remark = order && order.remarkToUser;
    assertCase({
        caseName: caseNames.tc12, scenario: '查订单详情的备注字段(remarkToUser)',
        expected: '标注「测试账号模拟提现」，与真实出款区分开',
        actual: remark !== undefined ? `remarkToUser="${remark}"` : `前台GetWithdrawHistory返回项未找到remarkToUser字段(实际字段:${order ? Object.keys(order).join(',') : '查不到订单'})，无法判定`,
        memberId: member.account,
        passed: remark !== undefined ? (!!remark && remark.includes('测试账号模拟提现')) : null,
    });

    // TC13：全程无三方支付请求——纯黑盒接口测试无法直接验证(没有网络抓包/三方回调
    // 监控工具)，如实标注限制，不伪装成已验证
    assertCase({
        caseName: caseNames.tc13, scenario: '从提交到出款成功，监控/核对是否有任何三方支付调用发生',
        expected: '全程没有发起任何三方支付请求(验收标准3)',
        actual: '本脚本是纯接口黑盒测试，没有网络层抓包/三方支付渠道回调监控能力，无法直接验证此项；需要开发侧提供日志/埋点或由QA配合三方沙箱环境监控',
        memberId: member.account,
        passed: null,
    });

    // TC14：不进后台待审核队列(独立数据源) —— 先用前台确认这笔订单确实存在，再确认
    // 它不出现在后台待审核队列里；避免"过滤条件太精确导致误判"的假阳性
    const orderExistsFront = !!order;
    const lockOrder = getWithdrawLockPageList(adminToken, member.userId, WITHDRAW_TYPE, amount, amount, false);
    assertCase({
        caseName: caseNames.tc14, scenario: '提交后查人工审核队列(GetWithdrawLockPageList)',
        expected: '这笔订单不出现在任何人工处理队列里(验收标准3、5)',
        actual: `前台确认订单存在=${orderExistsFront}；后台待审核队列查到的同金额订单=${lockOrder ? lockOrder.orderNo : '无'}`,
        memberId: member.account,
        passed: orderExistsFront ? lockOrder === null : null,
    });

    return { member, amount, submitTime };
}

// ---------- 分组三：模拟出款自动处理时效 ----------

/**
 * 轮询GetWithdrawHistory直到对应订单变Pass或超时，返回{finalState, elapsedSec, timedOut}。
 * "还在处理中"判定用Wait(不是Submitted，2026-12-31实测反查确认，见TC11注释)。
 */
function pollUntilFinal(member, submitTime, amount) {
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

function runGroup3(adminToken, group2Order) {
    const caseNames = {
        tc15: 'TC15-2～3分钟自动变成功',
        tc16: 'TC16-冻结金额无残留',
        tc17: 'TC17-异常场景5分钟硬上限',
        tc18: 'TC18-系统自动处理只执行一次',
    };
    if (!entryUnlocked) {
        blockedByEntry(caseNames.tc15, '提交后持续轮询订单状态', '2～3分钟内自动变为出款成功(验收标准2)');
        blockedByEntry(caseNames.tc16, '出款成功后查账变记录/可用余额', '冻结金额被正确处理，没有残留(验收标准2)');
        blockedByEntry(caseNames.tc17, '持续观察自动处理流程', '最迟5分钟内必须变为成功(验收标准11)');
        blockedByEntry(caseNames.tc18, '出款成功后继续观察/重复触发处理逻辑', '不会被重复处理(不会二次扣款/二次解冻)');
        return;
    }
    if (!group2Order) {
        Object.values(caseNames).forEach((cn) => assertCase({ caseName: cn, scenario: '分组三依赖分组二已提交的订单', expected: '-', actual: '分组二前置失败(未成功提交订单)，无法继续', passed: null }));
        return;
    }
    const { member, amount, submitTime } = group2Order;

    console.log(`[${TAG}] 开始轮询订单状态，最长等待${MAX_WAIT_SEC}秒(约${Math.round(MAX_WAIT_SEC / 60)}分钟)...`);
    const balBeforePoll = getAccountBalance(member.token);
    const { finalState, elapsedSec, timedOut } = pollUntilFinal(member, submitTime, amount);

    // TC15: 2~3分钟内变成功(宽松到180秒内算达标,留轮询间隔误差空间)
    const becamePass = finalState === 'Pass';
    assertCase({
        caseName: caseNames.tc15, scenario: '提交后持续轮询订单状态',
        expected: '2～3分钟内自动变为出款成功，效果等同"后台人工确认通过"(验收标准2)',
        actual: `耗时${elapsedSec}秒后，最终状态=${finalState}`,
        memberId: member.account,
        passed: becamePass && elapsedSec <= 200,
    });

    // TC16: 冻结金额无残留——用户余额此时应该已经"扣完没有多余冻结"，用独立数据源
    // (账变记录)核对：窗口内应该能看到扣款+(若有冻结)解冻两类流水，且当前余额不应该
    // 比"扣款后应有余额"更低(没有多扣)
    const finListAfter = fetchAllPages(
        (pageNo) => tenantRequest('/api/Financial/GetPageList', {
            searchUserIdType: 1, userId: member.userId,
            startTime: submitTime - 10000, endTime: Date.now() + 10000,
            pageNo, pageSize: 200, orderBy: 'Desc'
        }, { token: adminToken, isDesk: false }),
        { pause: 0.2, maxPages: 5 }
    );
    assertCase({
        caseName: caseNames.tc16, scenario: '出款成功后查账变记录/可用余额',
        expected: '冻结金额被正确处理，没有残留(验收标准2)',
        actual: becamePass ? `出款成功，提交时间窗口内查到账变记录数=${finListAfter.length}(供人工核对流水是否成对出现)` : `尚未出款成功(finalState=${finalState})，无法判定冻结是否有残留`,
        memberId: member.account,
        passed: becamePass ? finListAfter.length > 0 : null,
    });

    // TC17: 5分钟硬上限
    assertCase({
        caseName: caseNames.tc17, scenario: '持续观察自动处理流程(本脚本未模拟"系统重启"等异常中断场景，只验证正常路径下的硬上限)',
        expected: '最迟5分钟内必须变为成功，不会一直停在处理中(验收标准11)',
        actual: `耗时${elapsedSec}秒，是否超时(>=${MAX_WAIT_SEC}秒仍未变)=${timedOut}，最终状态=${finalState}`,
        memberId: member.account,
        passed: becamePass ? elapsedSec <= 300 : (timedOut ? false : null),
    });

    // TC18: 只处理一次——出款成功后再等一轮查询间隔，确认余额/状态不再变化(没有二次扣款)
    if (becamePass) {
        const balRightAfter = getAccountBalance(member.token);
        sleep(POLL_INTERVAL_SEC);
        const balLater = getAccountBalance(member.token);
        const history2 = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
        const order2 = history2.find((o) => Math.abs(amount - o.amount) < 0.01) || history2[0];
        const stateStable = order2 && order2.withdrawState === 'Pass';
        const balanceStable = balRightAfter && balLater && balRightAfter.balance === balLater.balance;
        assertCase({
            caseName: caseNames.tc18, scenario: '出款成功后继续观察(再等一个轮询周期复查)',
            expected: '不会被重复处理(不会二次扣款、二次解冻等副作用)',
            actual: `复查间隔前余额=${balRightAfter && balRightAfter.balance} 复查间隔后余额=${balLater && balLater.balance}；订单状态是否仍为Pass=${stateStable}`,
            memberId: member.account,
            passed: stateStable && balanceStable,
        });
    } else {
        assertCase({ caseName: caseNames.tc18, scenario: '出款成功后继续观察', expected: '不会被重复处理', actual: `订单尚未出款成功(finalState=${finalState})，无法判定`, memberId: member.account, passed: null });
    }
}

// ---------- 入口 ----------

export default function () {
    const adminToken = tenantAdminLogin(TENANT_ID);
    if (!adminToken) {
        console.error(`[${TAG}] ❌ 后台登录失败，终止整个脚本`);
        return;
    }
    console.log(`[${TAG}] ========== 开始验证: 测试账号提现模拟出款(分组一二三, TC1~TC18) ==========`);

    const tc1 = runTC1(adminToken);
    entryUnlocked = tc1.unlocked;
    console.log(`[${TAG}] TC1入口探测结果: entryUnlocked=${entryUnlocked}`);

    runTC2(adminToken);
    runTC3(adminToken);
    runTC4(adminToken);
    runTC5(adminToken);
    runTC6(adminToken);
    runTC7(adminToken);
    runTC8(adminToken);

    const group2Order = runGroup2(adminToken);
    runGroup3(adminToken, group2Order);

    console.log(`[${TAG}] ========== 验证结束 ==========`);
}
