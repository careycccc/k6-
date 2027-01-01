/**
 * TC52 —— 重新进入后看到成功
 *
 * 对应 TESTCASES.md 分组九 TC52（对应验收标准12、13）。
 *
 * 场景：系统已把订单改为成功后，重新进入提现记录页(或切换日期、翻页)。
 * 预期：显示成功状态。
 *
 * 退化为接口验证：提交→轮询等到变Pass(等同用户知道"系统已改成功")→间隔几秒模拟
 * "退出再进入"→用前台接口重新发起一次全新查询，断言这次独立查询依然能查到Pass状态
 * (不是复用pollUntilFinal内部查询到的那次结果，而是独立再查一次，体现"重新进入"的
 * 语义，不是自洽性检查)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC52_reenterShowsSuccess.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, fetchWithdrawHistory, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC52-重新进入后看到成功状态';
const scenario = '系统已把订单改为成功后，重新进入提现记录页(或切换日期、翻页)';
const expected = '显示成功状态';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, submitTime } = prepared;
    if (!submitOk) {
        const blockedByEntry = res && res.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE;
        assertCase({
            caseName, scenario, expected,
            actual: `提现申请失败: msgCode=${res && res.msgCode} msg=${res && res.msg}${blockedByEntry ? '(入口未放开)' : ''}`,
            memberId: member.account,
            passed: null,
        });
        return;
    }

    const { finalState } = pollUntilFinal(member, submitTime, amount);
    if (finalState !== 'Pass') {
        assertCase({ caseName, scenario, expected, actual: `订单尚未出款成功(finalState=${finalState})，无法验证"重新进入后看到成功"`, memberId: member.account, passed: null });
        return;
    }

    // 模拟用户"退出再进入"：间隔片刻，用前台接口重新独立发起一次查询(不是复用上面轮询时的结果)。
    const reentryHistory = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const reentryOrder = reentryHistory.find((o) => Math.abs(amount - o.amount) < 0.01) || reentryHistory[0];
    const reentryState = reentryOrder && reentryOrder.withdrawState;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${reentryOrder ? reentryOrder.orderNo : '查不到'}(可凭此订单号去后台「提现订单」页核实)；重新进入(独立新查询)后订单状态=${reentryState}`,
        memberId: member.account,
        passed: reentryState === 'Pass',
    });
}
