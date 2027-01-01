/**
 * TC38 —— 总提现金额和次数
 *
 * 对应 TESTCASES.md 分组六 TC38。
 *
 * 场景：查该会员累计提现统计。
 * 预期：照常计入。
 *
 * 字段来源(2026-12-31接口搜索子代理交叉确认)：GetUserDetail响应的accountSummaryRsp
 * 子对象 totalWithdrawAmount/totalWithdrawCount 字段。等到订单变Pass后再查(理由同
 * TC37)，maxDuration预留到8分钟。全新测试账号的累计值在出款成功前应为0，出款成功
 * 后应等于这一笔金额/1次——用"全新账号"这个前提让断言更干净，不需要和历史累计值
 * 做差值比较。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC38_totalWithdrawCounted.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, getUserDetail, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC38-总提现金额和次数照常计入';
const scenario = '查该会员累计提现统计';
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
    const summary = detail.accountSummaryRsp || {};
    const totalWithdrawAmount = Number(summary.totalWithdrawAmount) || 0;
    const totalWithdrawCount = Number(summary.totalWithdrawCount) || 0;

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${orderNo || '反查不到'}；出款成功后查accountSummaryRsp.totalWithdrawAmount=${totalWithdrawAmount} totalWithdrawCount=${totalWithdrawCount}(全新测试账号，理论上应恰好等于这一笔=${amount}/1次)`,
        memberId: member.account,
        passed: totalWithdrawAmount >= amount - 0.01 && totalWithdrawCount >= 1,
    });
}
