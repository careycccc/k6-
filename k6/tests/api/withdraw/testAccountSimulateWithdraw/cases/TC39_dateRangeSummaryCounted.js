/**
 * TC39 —— 区间提现汇总
 *
 * 对应 TESTCASES.md 分组六 TC39。
 *
 * 场景：按日期区间查该会员提现汇总。
 * 预期：照常计入这笔金额。
 *
 * ⚠️ 占位/待对接(2026-12-31接口搜索子代理明确标注)：代码库里 GetUserDetail 的所有
 * 既有调用方都只传userId一个参数，没有发现接受日期区间参数(如startTime/endTime)的
 * 用法——"区间提现汇总"这个统计维度是否就是GetUserDetail本身支持的可选参数、还是
 * 另一个独立接口，均未经实测确认。为避免凭空编造参数名发请求，本文件先占位。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC39_dateRangeSummaryCounted.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC39-区间提现汇总照常计入';
const scenario = '按日期区间查该会员提现汇总';
const expected = '照常计入这笔金额';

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

    // TODO: "区间提现汇总"的查询接口/参数未知，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单最终状态=${finalState}，但"区间提现汇总"对应的查询接口/参数未知(2026-12-31接口搜索未找到带日期区间参数的GetUserDetail用法，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
