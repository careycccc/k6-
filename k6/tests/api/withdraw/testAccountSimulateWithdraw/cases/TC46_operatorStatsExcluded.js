/**
 * TC46 —— 操作人充提统计
 *
 * 对应 TESTCASES.md 分组七 TC46（对应验收标准16）。
 *
 * 场景：查该后台操作人的充提统计报表。
 * 预期：不含测试账号这笔提现。
 *
 * ⚠️ 占位/待对接：代码库里没有发现"操作人充提统计报表"对应的接口封装。这类报表通常
 * 是按后台登录账号(操作人)维度聚合的统计接口，与会员详情(TC32-39)、账变记录(TC35)
 * 这类按会员维度的接口是不同的数据源，2026-12-31接口搜索未找到实证，不编造。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC46_operatorStatsExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC46-操作人充提统计不含测试账号';
const scenario = '查该后台操作人的充提统计报表';
const expected = '不含测试账号这笔提现';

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

    // TODO: "操作人充提统计报表"对应的接口路径未知，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单最终状态=${finalState}，但"操作人充提统计报表"对应的接口路径未知(2026-12-31接口搜索未找到现成封装，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
