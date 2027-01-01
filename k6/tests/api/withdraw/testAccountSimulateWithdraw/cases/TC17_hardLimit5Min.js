/**
 * TC17 —— 异常场景5分钟硬上限
 *
 * 对应 TESTCASES.md 分组三 TC17。
 *
 * 场景：持续观察自动处理流程(本用例未模拟"系统重启"等异常中断场景，只验证正常路径
 * 下的硬上限)。
 * 预期：最迟5分钟内必须变为成功，不会一直停在处理中(验收标准11)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC17_hardLimit5Min.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder, pollUntilFinal, MAX_WAIT_SEC, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC17-异常场景5分钟硬上限';
const scenario = '持续观察自动处理流程(本脚本未模拟"系统重启"等异常中断场景，只验证正常路径下的硬上限)';
const expected = '最迟5分钟内必须变为成功，不会一直停在处理中(验收标准11)';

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

    const { finalState, elapsedSec, timedOut } = pollUntilFinal(member, submitTime, amount);
    const becamePass = finalState === 'Pass';

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；耗时${elapsedSec}秒，是否超时(>=${MAX_WAIT_SEC}秒仍未变)=${timedOut}，最终状态=${finalState}`,
        memberId: member.account,
        passed: becamePass ? elapsedSec <= 300 : (timedOut ? false : null),
    });
}
