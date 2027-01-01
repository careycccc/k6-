/**
 * TC18 —— 系统自动处理只执行一次
 *
 * 对应 TESTCASES.md 分组三 TC18。
 *
 * 场景：出款成功后继续观察/重复触发处理逻辑。
 * 预期：不会被重复处理(不会二次扣款、二次解冻等副作用)。
 *
 * 出款成功后再等一轮查询间隔，确认余额/状态不再变化(没有二次扣款)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC18_processOnlyOnce.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import {
    loginAdmin, submitFreshWithdrawOrder, pollUntilFinal, fetchWithdrawHistory,
    POLL_INTERVAL_SEC, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC18-系统自动处理只执行一次';
const scenario = '出款成功后继续观察(再等一个轮询周期复查)';
const expected = '不会被重复处理(不会二次扣款、二次解冻等副作用)';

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

    const { finalState } = pollUntilFinal(member, submitTime, amount);
    const becamePass = finalState === 'Pass';

    if (!becamePass) {
        assertCase({ caseName, scenario, expected, actual: `订单尚未出款成功(finalState=${finalState})，无法判定`, memberId: member.account, passed: null });
        return;
    }

    const balRightAfter = getAccountBalance(member.token);
    sleep(POLL_INTERVAL_SEC);
    const balLater = getAccountBalance(member.token);
    const history2 = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order2 = history2.find((o) => Math.abs(amount - o.amount) < 0.01) || history2[0];
    const stateStable = order2 && order2.withdrawState === 'Pass';
    const balanceStable = balRightAfter && balLater && balRightAfter.balance === balLater.balance;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${order2 ? order2.orderNo : '查不到'}；复查间隔前余额=${balRightAfter && balRightAfter.balance} 复查间隔后余额=${balLater && balLater.balance}；订单状态是否仍为Pass=${stateStable}`,
        memberId: member.account,
        passed: stateStable && balanceStable,
    });
}
