/**
 * TC19 —— 未开自动出款的商户（基线）
 *
 * 对应 TESTCASES.md 分组四 TC19。
 *
 * 场景：在未开启自动出款的商户上，测试账号正常提现。
 * 预期：走模拟流程，行为同分组二、三(验收标准7的对照基线——本条用例本身不强制
 * 要求"该商户一定没开自动出款"，只是作为TC20的对照组：不管商户是否开了自动出款，
 * 测试账号订单都应该走同一套模拟流程)。
 *
 * 本条和TC2本质上是同一个底层验证(提交后能成功受理)，之所以单独列一条，是因为
 * TESTCASES.md分组四把它列为"★最重要"这一组的基线项，供手动执行时和TC20对照看。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC19_autoWithdrawBaseline.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC19-未开自动出款商户(基线)';
const scenario = '在未开启自动出款的商户上，测试账号正常提现';
const expected = '走模拟流程，行为同分组二、三(验收标准7对照基线)';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, orderNo } = prepared;
    const blockedByEntry = res && res.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；${submitOk ? `订单号=${orderNo || '反查不到'}；` : ''}提现申请结果: msgCode=${res && res.msgCode} msg=${res && res.msg}${blockedByEntry ? '(入口未放开)' : ''}`,
        memberId: member.account,
        passed: submitOk,
    });
}
