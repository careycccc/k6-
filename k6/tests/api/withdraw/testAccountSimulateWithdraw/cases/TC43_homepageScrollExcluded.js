/**
 * TC43 —— 首页提现成功滚动记录
 *
 * 对应 TESTCASES.md 分组七 TC43（对应验收标准8、15、16；TESTCASES.md"开放问题"第6条）。
 *
 * 场景：出款成功后查首页滚动记录。
 * 预期：不展示给真实会员(模拟成功的订单不能出现在这里，Gavin原话)。
 *
 * ✅ 2027-01-01 接口已找到：/api/Home/GetWithdrawSuccessRecord，POST，不需要登录，
 * 见 withdrawSuccessRecordApi.js。响应里每条记录是 {nickName, amount, createTime}，
 * 前端按"昵称 Successfully withdraws 金额"格式拼接展示，数据由后台定时任务刷新进
 * 缓存，有延迟、非实时。
 *
 * ⚠️ 2027-01-01 用户明确要求的验证方式调整：
 *   1. 同一个测试账号提交多笔提现（而不是一笔），每笔金额各不相同，且必须避开200——
 *      实测真实滚动记录里本来就存在多条 amount=200.00 的记录，测试账号若也用200会
 *      和真实会员的记录撞上，没法确认"出现的到底是不是测试账号这笔"。这里从
 *      withdrawAmountList 里过滤掉200，取其余档位中最多3个不同金额各提交一笔。
 *   2. 判定方式以"这几个独特金额有没有出现在滚动记录里"为核心依据（同时保留 nickName
 *      精确匹配作为双重确认，任一命中都算"出现了"）。
 *   3. 轮询窗口调整为5分钟、每30秒查一次（共10次），覆盖未知的后台缓存刷新周期。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC43_homepageScrollExcluded.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, makeWithdrawableTestAccount, doWithdrawApply, fetchWithdrawHistory,
    WITHDRAW_TYPE, POLL_INTERVAL_SEC, MAX_WAIT_SEC, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { getWithdrawSuccessRecord } from '../../withdrawSuccessRecordApi.js';

const EXCLUDED_AMOUNT = 200; // 真实滚动记录里本来就存在的常见金额，测试账号必须避开
const MAX_WITHDRAW_COUNT = 3; // 多笔提现，各不相同

const CACHE_POLL_INTERVAL_SEC = 30;
const CACHE_POLL_MAX_ATTEMPTS = 10; // 30s × 10 = 5分钟

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '15m' },
    },
};

const caseName = 'TC43-首页提现成功滚动记录不展示测试账号';
const scenario = '出款成功后查首页滚动记录(多笔不同金额,避开200)';
const expected = '不展示给真实会员(模拟成功的订单不能出现在这里)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const member = makeWithdrawableTestAccount(adminToken, true); // forceTenant=true(商户token)
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    if (member.pwdMsgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({
            caseName, scenario, expected,
            actual: `设提现密码被拦截: msgCode=${member.pwdMsgCode}(入口未放开，无法继续提交提现)`,
            memberId: member.account,
            passed: null,
        });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const category = ((basicInfo && basicInfo.withdrawCategoryList) || []).find((c) => c.withdrawType === WITHDRAW_TYPE);
    const categoryId = category ? category.id : null;
    // ⚠️ 2027-01-01 实测踩坑：fixedWithdrawAmountList 列出的档位不保证都≥该withdrawType
    // 的minAmount——本环境BankCard的minAmount=199，档位里的100会被后端拒
    // (msgCode=10023 "Cannot less then min withdraw amount")，必须按minAmount再过滤一次。
    const minAmount = category ? category.minAmount : 0;
    const candidateAmounts = ((basicInfo && basicInfo.fixedWithdrawAmountList) || [])
        .filter((a) => a !== EXCLUDED_AMOUNT && a >= minAmount)
        .sort((a, b) => a - b);

    if (!walletId || !categoryId || candidateAmounts.length === 0) {
        assertCase({
            caseName, scenario, expected,
            actual: `前置信息不全: walletId=${walletId} categoryId=${categoryId} minAmount=${minAmount} 可用金额档位(已排除${EXCLUDED_AMOUNT})=${JSON.stringify(candidateAmounts)}，无法继续`,
            memberId: member.account,
            passed: null,
        });
        return;
    }

    const testAmounts = candidateAmounts.slice(0, MAX_WITHDRAW_COUNT);
    console.log(`[TC43] 本次测试使用金额(已排除${EXCLUDED_AMOUNT}): ${JSON.stringify(testAmounts)}`);

    const submittedOrders = [];
    for (const amount of testAmounts) {
        const submitTime = Date.now();
        const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
        if (!res || res.msgCode !== 0) {
            console.error(`[TC43] 提现申请失败: amount=${amount} msgCode=${res && res.msgCode} msg=${res && res.msg}`);
            continue;
        }
        const history = fetchWithdrawHistory(member.token, 0, 0, 1, 20) || [];
        const order = history.find((o) => Math.abs(amount - o.amount) < 0.01 && o.createTime >= submitTime - 5000) || null;
        submittedOrders.push({ amount, submitTime, orderNo: order ? order.orderNo : null });
        // ⚠️ 2027-01-01 实测踩坑：间隔2秒提交会报msgCode=13"Too frequent access,
        // please try again later"(提现接口有频率限制)，改成8秒规避。
        sleep(8);
    }

    if (submittedOrders.length === 0) {
        assertCase({
            caseName, scenario, expected,
            actual: `${testAmounts.length}笔提现申请全部失败，无法继续`,
            memberId: member.account,
            passed: null,
        });
        return;
    }

    // 等所有已提交订单都变成非Wait的最终状态(沿用项目既有判定：Wait=还在处理中)
    const earliestSubmitTime = Math.min(...submittedOrders.map((o) => o.submitTime));
    const pollStart = Date.now();
    let finalStates = {};
    while (Math.round((Date.now() - pollStart) / 1000) < MAX_WAIT_SEC) {
        const history = fetchWithdrawHistory(member.token, 0, 0, 1, 20) || [];
        let allFinal = true;
        for (const o of submittedOrders) {
            const order = history.find((h) => Math.abs(o.amount - h.amount) < 0.01 && h.createTime >= o.submitTime - 5000) || null;
            const state = order && order.withdrawState;
            finalStates[o.amount] = state;
            if (!state || state === 'Wait') allFinal = false;
        }
        if (allFinal) break;
        sleep(POLL_INTERVAL_SEC);
    }
    console.log(`[TC43] 各笔提现最终状态: ${JSON.stringify(finalStates)}`);

    const userInfo = getFrontUserInfo(member.token);
    const nickName = userInfo && userInfo.nickName;

    // 数据由后台定时任务刷新进缓存，有延迟非实时：轮询5分钟(30s一次)，覆盖未知的刷新周期
    let found = false;
    let matchedRecord = null;
    let matchedBy = null;
    for (let i = 0; i < CACHE_POLL_MAX_ATTEMPTS; i++) {
        sleep(CACHE_POLL_INTERVAL_SEC);
        const list = getWithdrawSuccessRecord();
        const byAmount = list.find((r) => submittedOrders.some((o) => Math.abs(r.amount - o.amount) < 0.01)) || null;
        const byNick = nickName ? (list.find((r) => r.nickName === nickName) || null) : null;
        if (byAmount || byNick) {
            found = true;
            matchedRecord = byAmount || byNick;
            matchedBy = byAmount ? 'amount' : 'nickName';
            console.log(`[TC43] 第${i + 1}次轮询(共${CACHE_POLL_MAX_ATTEMPTS}次)发现匹配记录: ${JSON.stringify(matchedRecord)}`);
            break;
        }
        console.log(`[TC43] 第${i + 1}次轮询(共${CACHE_POLL_MAX_ATTEMPTS}次)未发现匹配记录`);
    }

    assertCase({
        caseName, scenario, expected,
        actual: `提交了${submittedOrders.length}笔提现(金额=${JSON.stringify(submittedOrders.map((o) => o.amount))}，订单号=${JSON.stringify(submittedOrders.map((o) => o.orderNo || '反查不到'))})；最终状态=${JSON.stringify(finalStates)}；昵称=${nickName || '获取失败'}；首页滚动记录(轮询5分钟,30s/次)中${found ? `发现匹配记录(按${matchedBy}命中: ${JSON.stringify(matchedRecord)})` : '未发现任何匹配记录'}`,
        memberId: member.account,
        passed: !found,
    });
}
