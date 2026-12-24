/**
 * USDT提现限制("前N次提现禁用USDT") · 邀请转盘提现入口验证
 *
 * 背景：usdtWithdrawLimitVerify.js 已验证"常规提现接口(/api/Withdraw/WithdrawApply)"
 * 遵守"累计成功提现次数<N时拦截USDT"规则。2026-12-17用户补充发现：邀请转盘提现
 * (/api/Activity/SumitInvitedWheelWithdraw，当后台 IsInvitedWheelCashToMainWallet=0
 * 即"不提现到主钱包、直接提现到外部钱包"时)是一条独立的USDT提现入口，同样会被这套
 * 规则拦截——用户提供的真实抓包证据：
 *   { "data": false, "code": 11, "msgCode": 10070,
 *     "msg": "USDT withdrawal is available after 1 successful withdrawals" }
 *
 * 验证范围（已与用户确认过边界）：只验证"提交"这一步本身的拦截/放行——0次成功时
 * 提交应被拦截(msgCode:10070)，达到N次后提交应不再被拦截(code:0 msgCode:0)。不
 * 验证提交之后"转盘出款自动审核"(R1-R6拒绝+通过规则，见withdrawAuditTestGuide.md/
 * auditVerify.js)能否判定通过、是否真的推进到Pass、是否计入"累计成功提现次数"——
 * 那是另一套独立的业务规则，已有auditVerify.js单独覆盖。2026-12-17实测确认一个重要
 * 边界事实：这个"提现到外部钱包"分支下，提交成功后订单进"转盘出款审核"队列，实测
 * 等待超过4分钟auditState仍停留在0(Pending Review)，跟"提现到主钱包"分支60秒内必
 * 出结果的历史经验不一致——这不属于本脚本的验证范围，只作为环境事实记录在报告里。
 *
 * 2026-12-17实测踩坑(已修复，详见 inviteTurntableApi.js 里 clickWheelWithdrawToExternalWallet
 * 的函数注释)：withdrawWalletInfo 这个嵌套字段的内部字段顺序必须严格字母序
 * (walletId/withdrawCategoryId/withdrawPassword/withdrawType)，顺序错了会报
 * msgCode:3 "Wrong signature"——底层httpClient的自动签名只对payload顶层字段排序，
 * 不会递归排序嵌套对象内部字段。
 *
 * 独立数据源原则：和 usdtWithdrawLimitVerify.js 一致，"累计成功提现次数"通过银行卡
 * 渠道走完整的提交+后台审核流程真实攒出来，不是脚本自己瞎编的计数。
 *
 * 2026-12-17另一个实测教训(用户当面纠正)：一开始只调用一次"点礼物盒+免费旋转"
 * (不邀请任何下级)就直接去提交提现，账面上 userWheelAmount 显示有钱、接口也真能
 * 提交成功一次，但这笔钱实际上只是"首次邀请"这个一次性通道发的奖励，不是通过正常
 * "邀请下级换旋转次数→旋转赚钱"这条真实业务链路得到的合法转盘余额——用这种钱测试
 * 时，第二次提交(哪怕金额远小于账面余额)会报 msgCode:7050 "Insufficient balance"，
 * 污染USDT限制本身的验证结果。正确做法(照抄已验证脚本 verifyInviteTurntable.test.js
 * 的 runSingleRound)：点礼物盒→免费旋转一次→拿邀请码→真实邀请若干下级并让下级
 * 真实充值→是否满足提现条件用官方口径 totalPrizeAmount===userWheelAmount 判断
 * (两者相等代表"赚到的奖金已经全部旋转到账，没有攒着没转的次数")，不是单纯比较
 * 金额数字大小。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 usdtWithdrawLimitInviteWheelVerify.js
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { phoneRegister } from '../login/register.test.js';
import { generateRandomPhone } from '../../utils/accountGenerator.js';
import { generateCryptoRandomString } from '../../utils/utils.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';
import { loginWithPassword } from '../recharge/rechargeLevel.service.js';
import { manualRecharge } from '../recharge/manualRecharge.js';
import { frontendRecharge } from '../recharge/rechargeService.js';
import { getAccountBalance } from '../balance/balance.test.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from './withdrawApi.js';
import { addFrontBankCard, addFrontUsdt, getBankCode } from './addWalletApi.js';
import { runBackendWithdrawApproval } from './backendWithdrawApi.js';
import { setUsdtWithdrawLimitBySuccessCount } from './rechargeWithdrawSetting.js';
import { fetchAllPages } from '../../../libs/common/paging.js';
import {
    getInvitedWheelConfig, updateInvitedWheelConfig,
    clickSpinInvitedWheel, clickSpinningTurntable, clickShareLink, getUserInvitedWheelInfo,
    clickWheelWithdrawToExternalWallet
} from '../activity/inviteTurntable/inviteTurntableApi.js';
import { registerSubordinate, finishSubordinate } from '../activity/inviteTurntable/verifyInviteTurntable.test.js';
import { assertCase } from '../../../libs/testAssert.js';

// 同usdtWithdrawLimitVerify.js的教训：显式声明scenarios+调大maxDuration，避免
// 在"人工充值假成功、需要走前台兜底充值"的较慢环境下被k6默认10分钟上限腰斩。
export const options = {
    scenarios: {
        default: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '30m' },
    },
};

const TAG = 'UsdtLimitWheelVerify';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const N = parseInt(__ENV.N || '1', 10);
const WITHDRAW_PASSWORD = __ENV.WITHDRAW_PASSWORD || 'qwer123456';
const MEMBER_PASSWORD = 'qwer1234';
const RECHARGE_AMOUNT = 80000;
const TOKEN_TTL_MS = 40000;
const BLOCKED_MSG_CODE = 10070;
const MIN_WHEEL_WITHDRAW = 200; // 和常规提现一样，实测最低提现金额是200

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

function getUserId(adminToken, account, retries = 4) {
    for (let i = 0; i <= retries; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false, forceTenant: true });
        const userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) return userId;
        console.warn(`[${TAG}] 账号${account}暂时查不到userId(第${i + 1}次)，2s后重试`);
        sleep(2);
    }
    console.error(`[${TAG}] 账号${account}连续${retries + 1}次都查不到userId，放弃`);
    return null;
}

function getCategoryId(basicInfo, withdrawType) {
    const list = (basicInfo && basicInfo.withdrawCategoryList) || [];
    const hit = list.find((c) => c.withdrawType === withdrawType);
    return hit ? hit.id : null;
}

/** 独立数据源：查后台真实的"成功"状态提现记录数，不依赖脚本自己的计数(跟usdtWithdrawLimitVerify.js一致) */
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
 * 订单从审核通过到 withdrawState 真正变成 Pass 存在短暂异步延迟(usdtWithdrawLimitVerify.js
 * 已实测确认过的同类问题)——这次第一轮跑固定sleep(5)不够长，第二次USDT提现尝试依然
 * 拿到10070，改成轮询直到真实计数追上期望值再继续，不能靠盲猜的固定等待时间。
 */
function waitForSuccessCount(adminToken, userId, expectedCount, maxWaitMs = 20000) {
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

/**
 * 确保邀请转盘活动开启、且是"不提现到主钱包"分支——注意方向和 auditVerify.js 的
 * ensureWheelConfig() 相反(那边固定设成'1')，这里固定设成'0'，这是2026-12-17才
 * 补充验证的新分支，此前项目里没有任何代码走过这条路径。
 */
function ensureWheelConfigExternal(adminToken) {
    const cfg = getInvitedWheelConfig(adminToken);
    if (!cfg || !cfg.success) return false;
    const updates = [];
    if (!cfg.isOpen) updates.push(['IsOpenInvitedWheel', '1']);
    if (cfg.cashToMainWallet) updates.push(['IsInvitedWheelCashToMainWallet', '0']);
    if (!cfg.autoRotate) updates.push(['InviteAutoRotate', '1']);
    for (const [k, v] of updates) updateInvitedWheelConfig(adminToken, k, v);
    if (updates.length) sleep(5);
    return true;
}

/** 注册全新会员，绑USDT+银行卡钱包，设提现密码——银行卡渠道用来攒常规成功提现次数 */
function setupWheelMember(adminToken, envConfig) {
    const countryCode = envConfig.COUNTRY_CODE || '91';
    const phone = generateRandomPhone(countryCode);
    const adminData = { token: adminToken, envConfig, tenantId: TENANT_ID };

    const regRes = phoneRegister(phone, adminData, MEMBER_PASSWORD, '', null, generateCryptoRandomString(16), '');
    const token = regRes && regRes.data && regRes.data.token;
    if (!token) { console.error(`[${TAG}] ❌ 注册会员失败: ${phone}`); return null; }

    const userId = getUserId(adminToken, phone);
    if (!userId) { console.error(`[${TAG}] ❌ 拿不到userId: ${phone}`); return null; }

    // 2026-12-17改为走ensureSufficientBalance(内含"人工充值假成功"自动兜底降级到
    // 前台真实充值)，不再直接裸调manualRecharge后只信它自己返回的success字段。
    ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT);
    const readyBal = getAccountBalance(token);
    if (!readyBal || readyBal.balance < 200) {
        console.error(`[${TAG}] ❌ 初始充值失败，余额仍不足最低提现额度: userId=${userId} balance=${readyBal && readyBal.balance}`);
        return null;
    }

    setWithdrawPassword(token, WITHDRAW_PASSWORD);

    const bankCode = getBankCode(adminToken, '1', true) || undefined;
    if (!addFrontBankCard(token, bankCode)) { console.error(`[${TAG}] ❌ 绑定银行卡失败: userId=${userId}`); return null; }
    if (!addFrontUsdt(token)) { console.error(`[${TAG}] ❌ 绑定USDT钱包失败: userId=${userId}`); return null; }

    console.log(`[${TAG}] ✅ 会员就绪: phone=${phone} userId=${userId}`);
    return { token, userId, phone, tokenIssuedAt: Date.now() };
}

/**
 * 转盘攒钱：真实走完"点礼物盒开轮→免费转一次→拿邀请码→邀请下级并充值→旋转次数
 * 转完"这条正常业务链路，不能图省事只点一次免费转盘——2026-12-17实测教训：这个
 * 活动的旋转次数是靠真实邀请下级换来的(调研确认：每成功邀请1个下级给2次旋转机会，
 * 见verifyInviteTurntableManualSpin.test.js注释)，不邀请任何下级、只薅"首次邀请
 * 奖励"这一次性通道拿到的几百块钱，不是业务设计上合法的"转盘余额"，用这种钱去提
 * 现会在后续撞上msgCode:7050 Insufficient balance这类跟来源不正当有关的报错，
 * 污染USDT限制本身的验证结果。
 *
 * 照抄 verifyInviteTurntable.test.js 的 runSingleRound 正确做法：是否满足提现
 * 条件用 totalPrizeAmount === userWheelAmount 判断(两者相等代表"赚到的奖金已经
 * 全部旋转到账，没有攒着没转的次数")，不是单纯"金额够不够200"这个数字判断。
 */
function earnWheelPrize(adminToken, envConfig, userToken, subCount = 3) {
    const spin = clickSpinInvitedWheel(userToken);
    if (!spin || !spin.success) { console.error(`[${TAG}] ❌ 点礼物盒失败`); return 0; }
    sleep(5);

    const free = clickSpinningTurntable(userToken);
    if (!free || !free.success) { console.warn(`[${TAG}] ⚠️ 免费旋转一次失败，继续走邀请流程`); }

    const share = clickShareLink(userToken);
    if (!share || !share.success || !share.inviteCode) { console.error(`[${TAG}] ❌ 拿邀请码失败`); return 0; }

    const countryCode = envConfig.COUNTRY_CODE || '91';
    const data = { token: adminToken, envConfig };
    const config = { countryCode, envConfig, minMoney: 1000, maxMoney: 3000 };

    for (let i = 1; i <= subCount; i++) {
        const regRes = registerSubordinate(share.inviteCode, data, config);
        if (!regRes || !regRes.success) { console.warn(`[${TAG}] 第${i}个下级注册失败，跳过`); continue; }
        finishSubordinate(regRes.token, regRes.account, adminToken, config, i, subCount);
        sleep(1);
    }

    sleep(5);
    const info = getUserInvitedWheelInfo(userToken);
    if (!info || !info.success) { console.error(`[${TAG}] ❌ 获取转盘信息失败`); return 0; }
    console.log(`[${TAG}] 转盘总金额=${info.totalPrizeAmount} 已旋转金额=${info.userWheelAmount}`);

    const canWithdraw = info.totalPrizeAmount === info.userWheelAmount && info.userWheelAmount >= MIN_WHEEL_WITHDRAW;
    if (!canWithdraw) {
        console.error(`[${TAG}] ❌ 不满足提现条件(需total===已旋转且≥${MIN_WHEEL_WITHDRAW})，无法继续`);
        return 0;
    }
    return info.userWheelAmount;
}

/**
 * 查真实余额(触发RecoverSaasBalance同步)，不够就补一笔充值——和 usdtWithdrawLimitVerify.js
 * 里 ensureSufficientBalance 的教训完全一致：遇到 msgCode=142 Balance is not enough
 * 不能只靠干等重试，要查真实余额+按需补充值(这次是我自己写代码时漏掉了这个防御，
 * 2026-12-17第一次跑撞上了同样的坑)。
 *
 * 2026-12-17新增(3101环境实测确认)：`manualRecharge`依赖的后台接口在部分环境下会
 * 100%必现返回`{code:0,msgCode:0,msg:"Succeed",data:13001}`这种"假成功"占位响应
 * (跟addWalletApi.js记录过的AddUserWallet data=13001是同一类已知后台静默失败模式)，
 * 充值后必须实查余额确认，没生效就降级走`frontendRecharge`前台真实充值兜底(不受
 * 这个bug影响，实测可行)。
 */
function ensureSufficientBalance(adminToken, userId, token, minAmount) {
    const bal = getAccountBalance(token);
    console.log(`[${TAG}] 当前真实余额: ${JSON.stringify(bal)}`);
    if (bal && bal.balance >= minAmount) return;

    console.warn(`[${TAG}] 余额(${bal && bal.balance})不足${minAmount}，先尝试人工充值${RECHARGE_AMOUNT}`);
    manualRecharge(adminToken, userId, RECHARGE_AMOUNT, 0, 'UsdtLimitWheelVerify top-up', 3, true);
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

/** 走一次完整的银行卡提现(提交+后台审核通过)，用来攒"累计成功提现次数" */
function makeOneSuccessfulBankCardWithdraw(adminToken, member, basicInfo, amount) {
    const token = tok(member);
    const categoryId = getCategoryId(basicInfo, 'BankCard');
    const walletId = getUserWithdrawWallet(token, 'BankCard');
    if (!categoryId || !walletId) { console.error(`[${TAG}] ❌ 拿不到BankCard的categoryId/walletId`); return false; }

    let res = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
        res = tenantRequest('/api/Withdraw/WithdrawApply', {
            amount, walletId, withdrawCategoryId: categoryId, withdrawType: 'BankCard', withdrawPassword: WITHDRAW_PASSWORD
        }, { token, isDesk: true });
        if (res && res.msgCode === 13) { console.warn(`[${TAG}] msgCode=13 访问太频繁，${attempt * 5}s后重试(${attempt}/4)`); sleep(attempt * 5); continue; }
        if (res && res.msgCode === 142 && attempt < 4) {
            console.warn(`[${TAG}] msgCode=142，查真实余额+按需补充值后重试(${attempt}/4)`);
            ensureSufficientBalance(adminToken, member.userId, token, amount * 3);
            sleep(2);
            continue;
        }
        break;
    }
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}] ❌ BankCard提现提交失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`);
        return false;
    }
    sleep(2);
    const ok = runBackendWithdrawApproval(adminToken, member.userId, 'BankCard', amount, true);
    if (!ok) { console.error(`[${TAG}] ❌ BankCard提现后台审核流程失败`); return false; }
    sleep(1);
    return true;
}

export default function () {
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) { console.error(`[${TAG}] ❌ 后台管理员登录失败`); return; }
    const envConfig = getEnvByTenantId(TENANT_ID);

    console.log(`[${TAG}] ====== 邀请转盘USDT提现入口验证(N=${N}) ======`);

    if (!ensureWheelConfigExternal(adminToken)) { console.error(`[${TAG}] ❌ 邀请转盘配置失败`); return; }
    if (!setUsdtWithdrawLimitBySuccessCount(adminToken, true, N, true)) { console.error(`[${TAG}] ❌ USDT限制开关设置失败`); return; }

    const member = setupWheelMember(adminToken, envConfig);
    if (!member) { console.error(`[${TAG}] ❌ 会员初始化失败`); return; }

    const wheelAmount = earnWheelPrize(adminToken, envConfig, member.token);
    if (wheelAmount < MIN_WHEEL_WITHDRAW) {
        console.error(`[${TAG}] ❌ 转盘可提现余额不足${MIN_WHEEL_WITHDRAW}(实际${wheelAmount})，无法继续验证`);
        return;
    }

    const basicInfo = getWithdrawBasicInfo(tok(member));
    if (!basicInfo) { console.error(`[${TAG}] ❌ 拿不到提现基础信息`); return; }
    const withdrawCategoryId = getCategoryId(basicInfo, 'USDT');

    const results = [];

    // 断言1：0次成功时，邀请转盘提交USDT提现应该被拦截。2026-12-17实测踩坑：两次
    // 断言都只提交固定的最低额度(MIN_WHEEL_WITHDRAW=200)，不要提交全部wheelAmount——
    // 提交全部余额后，哪怕这次因为USDT限制被拦截，紧接着第二次尝试也会报
    // msgCode:7050 Insufficient balance(重新查过userWheelAmount确认账面余额本身没
    // 变化，怀疑是提交动作本身在拦截判断之前就占用/锁定了对应金额、没能完全释放，
    // 这是转盘奖金体系自己的问题，不是USDT限制逻辑本身，不深究，用远小于总余额的
    // 固定小额绕开它)。
    {
        const token = tok(member);
        const walletId = getUserWithdrawWallet(token, 'USDT');
        const res = clickWheelWithdrawToExternalWallet(MIN_WHEEL_WITHDRAW, token, walletId, 'USDT', withdrawCategoryId, WITHDRAW_PASSWORD);
        const actuallyBlocked = res && res.msgCode === BLOCKED_MSG_CODE;
        const expectedToast = `USDT withdrawal is available after ${N} successful withdrawals`;
        const toastOk = !actuallyBlocked || res.msg === expectedToast;
        const codeOk = !actuallyBlocked || res.code === 11;
        const pass = actuallyBlocked && toastOk && codeOk;
        console.log(`[${TAG}] [0次成功,预期拦截] 实际${actuallyBlocked ? '拦截' : '放行/其它'} code=${res && res.code} msgCode=${res && res.msgCode} msg="${res && res.msg}" -> ${pass ? '✅ PASS' : '❌ FAIL'}`);
        results.push({ pass, label: '0次成功应拦截' });
        assertCase({
            caseName: 'USDT提现限制-邀请转盘提现入口',
            scenario: `租户${TENANT_ID} 会员${member.userId} 0次成功提现时提交邀请转盘USDT提现`,
            expected: `应被拦截(msgCode=${BLOCKED_MSG_CODE}, code=11, msg="${expectedToast}")`,
            actual: `code=${res && res.code} msgCode=${res && res.msgCode} msg="${res && res.msg}"`,
            memberId: member.userId,
            passed: pass,
        });
    }

    // 攒够N次常规(银行卡)成功提现
    const bankAmount = 200; // 银行卡这边随便用最低额度，不用占太多余额
    let accumulateOk = true;
    for (let i = 0; i < N; i++) {
        if (!makeOneSuccessfulBankCardWithdraw(adminToken, member, basicInfo, bankAmount)) {
            console.error(`[${TAG}] ❌ 第${i + 1}次攒成功提现失败，中断`);
            accumulateOk = false;
            break;
        }
    }

    if (accumulateOk) {
        // 2026-12-17实测踩坑：固定sleep(5)不够——ConfirmWithdrawOrder回执成功后，
        // withdrawState真正变成Pass、进而被"累计成功提现次数"查询到，存在比5秒更长
        // 的异步延迟(usdtWithdrawLimitVerify.js里管这个叫"查询侧最终一致性延迟")，
        // 改成轮询真实计数直到追上N再继续，不能靠盲猜的固定等待时间。
        const realCount = waitForSuccessCount(adminToken, member.userId, N);
        console.log(`[${TAG}] 轮询确认当前真实成功提现次数: ${realCount}(期望≥${N})`);
        const token = tok(member);
        // 2026-12-17实测踩坑：不能沿用earnWheelPrize阶段查到的旧wheelAmount——攒常规
        // 成功次数这段流程耗时不短，转盘可提现余额(userWheelAmount)会变化，拿旧值去
        // 提交会报msgCode:7050 Insufficient balance(跟USDT限制无关的另一个业务错误，
        // 会掩盖掉真正要验证的USDT限制断言)，提交前必须重新查一次最新余额。
        const freshInfo = getUserInvitedWheelInfo(token);
        const freshAmount = (freshInfo && freshInfo.userWheelAmount) || 0;
        console.log(`[${TAG}] 重新查询最新转盘可提现余额: ${freshAmount}(之前记录${wheelAmount})`);
        if (freshAmount < MIN_WHEEL_WITHDRAW) {
            console.error(`[${TAG}] ❌ 最新转盘可提现余额不足${MIN_WHEEL_WITHDRAW}，无法继续验证"达到N次后应放行"`);
            results.push({ pass: false, label: `达到N=${N}次后应放行(转盘余额不足,未测)` });
            assertCase({
                caseName: 'USDT提现限制-邀请转盘提现入口',
                scenario: `租户${TENANT_ID} 会员${member.userId} 达到N=${N}次成功提现后提交邀请转盘USDT提现`,
                expected: '应放行(code=0, msgCode=0)',
                actual: `环境前置条件不满足：转盘可提现余额${freshAmount}<${MIN_WHEEL_WITHDRAW}，未能发起提交`,
                memberId: member.userId,
                passed: null, // 不是业务规则没生效，是环境条件不满足没测成，不计入通过率
            });
            setUsdtWithdrawLimitBySuccessCount(adminToken, false, undefined, true);
            console.log(`[${TAG}] ========== 总结(N=${N}) ==========`);
            for (const r of results) console.log(`[${TAG}] ${r.label}: ${r.pass ? '✅ PASS' : '❌ FAIL'}`);
            return;
        }
        const walletId = getUserWithdrawWallet(token, 'USDT');
        const res = clickWheelWithdrawToExternalWallet(MIN_WHEEL_WITHDRAW, token, walletId, 'USDT', withdrawCategoryId, WITHDRAW_PASSWORD);
        const actuallyAllowed = res && res.code === 0 && res.msgCode === 0;
        console.log(`[${TAG}] [达到N=${N}次成功,预期放行] 实际${actuallyAllowed ? '放行' : '仍被拦截/其它'} code=${res && res.code} msgCode=${res && res.msgCode} msg="${res && res.msg}" -> ${actuallyAllowed ? '✅ PASS' : '❌ FAIL'}`);
        results.push({ pass: actuallyAllowed, label: `达到N=${N}次后应放行` });
        assertCase({
            caseName: 'USDT提现限制-邀请转盘提现入口',
            scenario: `租户${TENANT_ID} 会员${member.userId} 达到N=${N}次成功提现后提交邀请转盘USDT提现`,
            expected: '应放行(code=0, msgCode=0)',
            actual: `code=${res && res.code} msgCode=${res && res.msgCode} msg="${res && res.msg}"`,
            memberId: member.userId,
            passed: actuallyAllowed,
        });
    } else {
        results.push({ pass: false, label: `达到N=${N}次后应放行(前置攒成功次数失败,未测)` });
        assertCase({
            caseName: 'USDT提现限制-邀请转盘提现入口',
            scenario: `租户${TENANT_ID} 会员${member.userId} 达到N=${N}次成功提现后提交邀请转盘USDT提现`,
            expected: '应放行(code=0, msgCode=0)',
            actual: `前置攒${N}次成功银行卡提现失败，未能发起提交`,
            memberId: member.userId,
            passed: null, // 不是业务规则没生效，是前置攒成功次数这步没完成，不计入通过率
        });
    }

    // 收尾：把开关关掉
    setUsdtWithdrawLimitBySuccessCount(adminToken, false, undefined, true);

    const allPass = results.every((r) => r.pass);
    console.log(`[${TAG}] ========== 总结(N=${N}) ==========`);
    for (const r of results) console.log(`[${TAG}] ${r.label}: ${r.pass ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`[${TAG}] 整体结果: ${allPass ? '✅ 全部通过' : '❌ 存在不一致'}`);
}
