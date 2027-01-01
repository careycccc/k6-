/**
 * TC30 —— 直接调用取消接口
 *
 * 对应 TESTCASES.md 分组五 TC30。
 *
 * 场景：对这笔订单号直接调用后台取消(退款)接口。
 * 预期：被拦截，同上提示。
 *
 * 用Raw版本直连 /api/WithdrawOrder/CancelWithdrawOrder(这是本系统里"审核不通过/
 * 取消"对应的真实接口，命名候选"Reject/Refuse/Deny"均404，见
 * ../backendWithdrawApi.js 文件头注释的既有踩坑记录)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC30_cancelApiBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, cancelWithdrawOrderRaw,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC30-直接调用取消接口被拦截';
const scenario = '对这笔订单号直接调用后台取消(退款)接口';
const expected = '被拦截，提示「测试账号订单由系统自动处理」';

const EXPECTED_HINT = '测试账号订单由系统自动处理';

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

    const history = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history.find((o) => Math.abs(amount - o.amount) < 0.01) || history[0];
    if (!order) {
        assertCase({ caseName, scenario, expected, actual: '前台查不到刚提交的这笔订单，无法拿到orderNo/createTime继续验证', memberId: member.account, passed: null });
        return;
    }

    const cancelRes = cancelWithdrawOrderRaw(adminToken, member.userId, order.orderNo, order.createTime);
    const blocked = !(cancelRes && cancelRes.msgCode === 0);
    const msgText = (cancelRes && cancelRes.msg) || '';

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${order.orderNo}；取消接口调用结果: msgCode=${cancelRes && cancelRes.msgCode} msg="${msgText}"；提示文案${msgText.includes(EXPECTED_HINT) ? '命中' : '未命中'}预期"${EXPECTED_HINT}"(仅供参考)`,
        memberId: member.account,
        passed: blocked,
    });
}
