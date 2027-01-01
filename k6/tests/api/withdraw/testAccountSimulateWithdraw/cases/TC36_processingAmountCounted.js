/**
 * TC36 —— 提现处理中金额
 *
 * 对应 TESTCASES.md 分组六 TC36。
 *
 * 场景：订单处于处理中状态时，查该会员的"提现处理中金额"字段。
 * 预期：照常计入，照常显示。
 *
 * 字段来源(2026-12-31接口搜索子代理交叉确认)：GetUserDetail响应的accountFundsRsp
 * 子对象 freezeAmount 字段(冻结金额)。必须在订单还处于Wait状态时查(提交后立刻查，
 * 不等待变Pass)，因为出款成功后冻结金额会被解冻归零，查不出"处理中时有没有计入"
 * 这件事(与TC16"冻结金额无残留"验证的是相反方向——那条验证"成功后不残留"，本条
 * 验证"处理中时确实计入")。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC36_processingAmountCounted.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, getUserDetail, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC36-提现处理中金额照常计入';
const scenario = '订单处于处理中状态时，查该会员的"提现处理中金额"字段';
const expected = '照常计入，照常显示';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, orderNo } = prepared;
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

    const detail = getUserDetail(adminToken, member.userId, true);
    if (!detail) {
        assertCase({ caseName, scenario, expected, actual: '查GetUserDetail失败，无法继续', memberId: member.account, passed: null });
        return;
    }
    const funds = detail.accountFundsRsp || {};
    const freezeAmount = Number(funds.freezeAmount) || 0;

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${orderNo || '反查不到'}；订单处理中(Wait状态)时查accountFundsRsp.freezeAmount=${freezeAmount}，本次提现金额=${amount}`,
        memberId: member.account,
        passed: freezeAmount >= amount - 0.01,
    });
}
