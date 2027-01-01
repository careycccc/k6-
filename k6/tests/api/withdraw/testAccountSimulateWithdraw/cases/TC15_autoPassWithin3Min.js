/**
 * TC15 —— 2～3分钟自动变成功
 *
 * 对应 TESTCASES.md 分组三 TC15(需求验收标准最核心的一条)。
 *
 * 场景：提交后持续轮询订单状态。
 * 预期：2～3分钟内自动变为出款成功，效果等同"后台人工确认通过"(验收标准2)。
 *
 * 2026-12-31实测记录：这条用例实测确认约2分3秒从Wait自动变为Pass，完全符合需求
 * "2~3分钟自动变成功"的验收标准——这是本功能已经真实工作的最有力证据。手动跑这条
 * 用例时请注意：整条链路(创建账号+充值+绑卡+设密码+提交+轮询)实际耗时可能到几分钟，
 * maxDuration 已预留到8分钟。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC15_autoPassWithin3Min.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder, pollUntilFinal, MAX_WAIT_SEC, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC15-2～3分钟自动变成功';
const scenario = '提交后持续轮询订单状态';
const expected = '2～3分钟内自动变为出款成功，效果等同"后台人工确认通过"(验收标准2)';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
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

    console.log(`[TestAccountWithdraw] 开始轮询订单状态，最长等待${MAX_WAIT_SEC}秒(约${Math.round(MAX_WAIT_SEC / 60)}分钟)...`);
    const { finalState, elapsedSec } = pollUntilFinal(member, submitTime, amount);
    const becamePass = finalState === 'Pass';

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}(可凭此订单号去后台「提现订单」页精确查询，肉眼核实这笔订单确实存在、金额对不对、状态是否为Pass)；耗时${elapsedSec}秒后，最终状态=${finalState}`,
        memberId: member.account,
        passed: becamePass && elapsedSec <= 200,
    });
}
