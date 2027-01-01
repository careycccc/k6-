/**
 * TC11 —— 初始状态文案
 *
 * 对应 TESTCASES.md 分组二 TC11。
 *
 * 场景：查订单状态。
 * 预期：中文显示「待审核」、英文显示Processing，与现有文案一致(不改)。
 *
 * 字段说明(2026-12-31实测反查确认，详见下方 pollUntilFinal 同款判定依据)：
 *   - GetWithdrawHistory 真实字段名是 withdrawState(不是别的)。
 *   - 处理中状态的真实值是 "Wait"，不是此前(2026-12-17)针对正式账号验证记录的
 *     "Submitted"(两种账号类型底层状态机用的字符串不同，或 Submitted 本身是更早期
 *     阶段的瞬时值)。本脚本按 withdrawState=Wait 判定，不是猜测，而是 2026-12-31
 *     当次独立反查结果。
 * 本用例只断言"状态值=Wait"这个技术判定；中文/英文具体文案展示在前端UI，接口黑盒
 * 测试看不到，需要人工核对前端页面。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC11_initialStateText.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC11-初始状态文案';
const scenario = '查订单状态';
const expected = '中文显示「待审核」、英文显示Processing，与现有文案一致(不改)。本脚本按withdrawState=Wait判定(2026-12-31实测反查确认的处理中状态值)';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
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

    const history1 = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history1.find((o) => Math.abs(amount - o.amount) < 0.01) || history1[0];
    const state = order && order.withdrawState;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${order ? order.orderNo : '查不到'}；withdrawState=${state}`,
        memberId: member.account,
        passed: state === 'Wait',
    });
}
