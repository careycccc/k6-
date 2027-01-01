/**
 * TC26 —— 「提现锁定」页按订单号查询
 *
 * 对应 TESTCASES.md 分组五 TC26。
 *
 * 场景：「提现锁定」页输入同一订单号查询。
 * 预期：查不到(验收标准5)。
 *
 * 复用 ../backendWithdrawApi.js 里已验证过的 getWithdrawLockPageList(就是"提现锁定"
 * 页的查询接口 GetWithdrawLockPageList)，按userId+withdrawType过滤，因为该函数设计
 * 本身就只返回"找到的第一条"，所以用这个测试账号专属userId去查，只要返回非null就
 * 说明"能查到"(不符合预期)，返回null说明"查不到"(符合预期)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC26_lockPageHidden.js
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

const caseName = 'TC26-提现锁定页按订单号查不到';
const scenario = '「提现锁定」页输入同一订单号查询';
const expected = '查不到(验收标准5)';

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
        actual: `前台确认订单存在(orderNo=${frontOrder.orderNo})；提现锁定页查到的同金额订单=${lockOrder ? lockOrder.orderNo : '无'}`,
        memberId: member.account,
        passed: lockOrder === null,
    });
}
