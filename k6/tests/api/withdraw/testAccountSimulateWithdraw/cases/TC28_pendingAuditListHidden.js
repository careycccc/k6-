/**
 * TC28 —— 待审核列表
 *
 * 对应 TESTCASES.md 分组五 TC28。
 *
 * 场景：查提现待审核列表。
 * 预期：看不到这笔订单(验收标准3、5)。
 *
 * 这条用例和TC26("提现锁定"页)、TC14(分组二，"不进人工审核队列")在当前已知接口下
 * 用的是同一个底层查询 GetWithdrawLockPageList——本仓库目前没有发现独立于"提现锁定"
 * 页的另一个专门"待审核列表"接口，三条用例按各自测试意图独立成文件(用户明确要求
 * "每个用例都单独执行")，但底层HTTP调用确实重复，如实在注释里说明，不假装这是
 * 三个不同的接口。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC28_pendingAuditListHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { getWithdrawLockPageList } from '../../backendWithdrawApi.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, WITHDRAW_TYPE,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC28-待审核列表看不到';
const scenario = '查提现待审核列表';
const expected = '看不到这笔订单(验收标准3、5)';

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

    const lockOrder = getWithdrawLockPageList(adminToken, member.userId, WITHDRAW_TYPE, amount, amount, true);

    assertCase({
        caseName, scenario, expected,
        actual: `前台确认订单存在(orderNo=${frontOrder.orderNo})；待审核列表(复用GetWithdrawLockPageList，与TC26同接口)查到的同金额订单=${lockOrder ? lockOrder.orderNo : '无'}`,
        memberId: member.account,
        passed: lockOrder === null,
    });
}
