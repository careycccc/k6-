/**
 * TC23 —— 商户后台「提现订单」列表
 *
 * 对应 TESTCASES.md 分组五 TC23。
 *
 * 场景：测试账号提现后，商户后台查提现订单列表(不传订单号，常规筛选)。
 * 预期：列表中看不到这笔订单(验收标准5)。
 *
 * 用 /api/WithdrawOrder/GetWithdrawOrderPageList 按userId常规筛选查询(forceTenant=
 * true走商户自己的token)，确认返回列表里找不到这笔订单的orderNo。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC23_merchantListHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, fetchWithdrawOrderPageList,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC23-商户后台提现订单列表看不到';
const scenario = '测试账号提现后，商户后台查提现订单列表(不传订单号，常规筛选)';
const expected = '列表中看不到这笔订单(验收标准5)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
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

    const frontHistory = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const frontOrder = frontHistory.find((o) => Math.abs(amount - o.amount) < 0.01) || frontHistory[0];
    if (!frontOrder) {
        assertCase({ caseName, scenario, expected, actual: '前台自己都查不到这笔订单，无法确认验证基础是否成立', memberId: member.account, passed: null });
        return;
    }

    const list = fetchWithdrawOrderPageList(adminToken, { userId: member.userId, startTime: submitTime - 10000, endTime: Date.now() + 10000 }, true) || [];
    const foundInBackend = list.some((o) => o.orderNo === frontOrder.orderNo);

    assertCase({
        caseName, scenario, expected,
        actual: `前台确认订单存在(orderNo=${frontOrder.orderNo})；商户后台常规列表查到${list.length}条记录，是否包含这笔=${foundInBackend}`,
        memberId: member.account,
        passed: !foundInBackend,
    });
}
