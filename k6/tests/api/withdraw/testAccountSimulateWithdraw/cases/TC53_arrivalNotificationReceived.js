/**
 * TC53 —— 到账站内消息 P0
 *
 * 对应 TESTCASES.md 分组九 TC53（对应验收标准12、13）。
 *
 * 场景：出款成功后查该会员本人的站内消息。
 * 预期：收到「提现到账」站内消息，与正式账号一致(这是统计类排除规则里**唯一的
 * 例外**，容易和分组七的"全部排除"搞混，需要单独断言)。
 *
 * 用已迁移到helpers.js的countPlatformMessages(迁移自mixedBehaviorStress.test.js)，
 * 统计站内消息标题为"Withdrawal arrival notification"的条数。全新测试账号提交前
 * 这个计数理应为0(从未收到过提现到账消息)，出款成功后变为>=1即为有效独立证据(不是
 * 分子分母同源的自洽检查，站内消息列表是独立于提现订单状态的另一套数据源)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC53_arrivalNotificationReceived.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, countPlatformMessages, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC53-到账站内消息收到';
const scenario = '出款成功后查该会员本人的站内消息';
const expected = '收到「提现到账」站内消息，与正式账号一致(统计类排除规则的唯一例外)';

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
    if (finalState !== 'Pass') {
        assertCase({ caseName, scenario, expected, actual: `订单尚未出款成功(finalState=${finalState})，无法判定是否收到到账消息`, memberId: member.account, passed: null });
        return;
    }

    const counts = countPlatformMessages(member.token);
    const arrivalCount = counts['Withdrawal arrival notification'] || 0;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；出款成功后查站内消息，"Withdrawal arrival notification"(提现到账)计数=${arrivalCount}(全新测试账号，出款成功前理应为0)`,
        memberId: member.account,
        passed: arrivalCount >= 1,
    });
}
