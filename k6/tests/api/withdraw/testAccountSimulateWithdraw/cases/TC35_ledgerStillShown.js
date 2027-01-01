/**
 * TC35 —— 账变记录照常显示
 *
 * 对应 TESTCASES.md 分组六 TC35。
 *
 * 场景：查看该会员的账变记录列表。
 * 预期：这笔提现对应的扣款/冻结/解冻流水照常显示(保证余额对得上账)。
 *
 * 和分组二TC10是同一个底层查询(/api/Financial/GetPageList)，本用例换一个独立的
 * 全新测试账号单独验证"会员详情页的账变记录列表不受隐藏规则影响"这一点(与TC10的
 * 验证意图不同：TC10验证的是"提交后有没有生成账变"，本条验证的是"会员详情页里
 * 这笔账变是否照常可见，不被当成测试账号订单一起隐藏掉")。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC35_ledgerStillShown.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, fetchFinancialRecords, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC35-账变记录照常显示';
const scenario = '查看该会员的账变记录列表';
const expected = '这笔提现对应的扣款/冻结/解冻流水照常显示(保证余额对得上账)';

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

    const finList = fetchFinancialRecords(adminToken, member.userId, submitTime - 10000, Date.now() + 10000);

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；会员详情账变记录列表，提交时间窗口内查到记录数=${finList.length}`,
        memberId: member.account,
        passed: finList.length > 0,
    });
}
