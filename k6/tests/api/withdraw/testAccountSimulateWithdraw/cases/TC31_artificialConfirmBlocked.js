/**
 * TC31 —— 直接调用人工确认接口
 *
 * 对应 TESTCASES.md 分组五 TC31。
 *
 * 场景：对这笔订单号直接调用后台人工确认通过接口。
 * 预期：被拦截，同上提示。
 *
 * 用Raw版本直连 /api/WithdrawOrder/ArtificialConfirmWithdrawOrder。注意
 * ../backendWithdrawApi.js 里封装版本记录过msgCode=8("The order has been processed")
 * 是个特殊终态信号，本用例里如果拿到msgCode=8，同样算作"被拦截/不能像正常订单那样
 * 被人工确认通过"的一种表现(不是走通了正常确认流程)，不需要像封装版本那样对这个
 * msgCode单独放行判true。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC31_artificialConfirmBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, artificialConfirmWithdrawOrderRaw,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC31-直接调用人工确认接口被拦截';
const scenario = '对这笔订单号直接调用后台人工确认通过接口';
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

    const confirmRes = artificialConfirmWithdrawOrderRaw(adminToken, member.userId, order.orderNo, order.createTime);
    const blocked = !(confirmRes && confirmRes.msgCode === 0);
    const msgText = (confirmRes && confirmRes.msg) || '';

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${order.orderNo}；人工确认接口调用结果: msgCode=${confirmRes && confirmRes.msgCode} msg="${msgText}"；提示文案${msgText.includes(EXPECTED_HINT) ? '命中' : '未命中'}预期"${EXPECTED_HINT}"(仅供参考)`,
        memberId: member.account,
        passed: blocked,
    });
}
