/**
 * TC09 —— 提交后余额立即扣减
 *
 * 对应 TESTCASES.md 分组二 TC9。
 *
 * 场景：测试账号提交提现，立即查询余额。
 * 预期：提交瞬间余额已扣减并刷新，不等到出款成功才扣。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC09_balanceDeductImmediate.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import { loginAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC9-提交后余额立即扣减';
const scenario = '测试账号提交提现，立即查询余额';
const expected = '提交瞬间余额已扣减并刷新，不等到出款成功才扣';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, balBefore, submitOk, res } = prepared;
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

    const balAfter = getAccountBalance(member.token);
    const beforeVal = balBefore && balBefore.balance;
    const afterVal = balAfter && balAfter.balance;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；提交前余额=${beforeVal} 提交后余额=${afterVal} 预期扣减=${amount}；订单号=${prepared.orderNo || '反查不到'}(可凭此订单号去后台「提现订单」页精确核实)`,
        memberId: member.account,
        passed: typeof beforeVal === 'number' && typeof afterVal === 'number' && (beforeVal - afterVal) >= amount,
    });
}
