/**
 * TC37 —— 今日提现金额和次数
 *
 * 对应 TESTCASES.md 分组六 TC37。
 *
 * 场景：查该会员"今日提现"统计。
 * 预期：照常计入。
 *
 * 字段来源(2026-12-31接口搜索子代理交叉确认)：GetUserDetail响应的activeTodayRsp
 * 子对象 withdrawAmount/withdrawCount 字段。本用例等到订单真正变Pass后再查
 * (不确定口径是"提交时计入"还是"成功时计入"，Pass之后查两种口径都应该已经计入，
 * 更保险)，所以maxDuration预留到8分钟。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC37_todayWithdrawCounted.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, getUserDetail, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC37-今日提现金额和次数照常计入';
const scenario = '查该会员"今日提现"统计';
const expected = '照常计入';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, submitTime, orderNo } = prepared;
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
    const becamePass = finalState === 'Pass';
    if (!becamePass) {
        assertCase({ caseName, scenario, expected, actual: `订单尚未出款成功(finalState=${finalState})，无法判定统计是否计入`, memberId: member.account, passed: null });
        return;
    }

    const detail = getUserDetail(adminToken, member.userId, true);
    if (!detail) {
        assertCase({ caseName, scenario, expected, actual: '订单已出款成功，但查GetUserDetail失败，无法继续', memberId: member.account, passed: null });
        return;
    }
    const today = detail.activeTodayRsp || {};
    const todayWithdrawAmount = Number(today.withdrawAmount) || 0;
    const todayWithdrawCount = Number(today.withdrawCount) || 0;

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${orderNo || '反查不到'}；出款成功后查activeTodayRsp.withdrawAmount=${todayWithdrawAmount} withdrawCount=${todayWithdrawCount}，本次提现金额=${amount}`,
        memberId: member.account,
        passed: todayWithdrawAmount >= amount - 0.01 && todayWithdrawCount >= 1,
    });
}
