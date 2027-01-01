/**
 * TC02 —— 测试账号提交提现
 *
 * 对应 TESTCASES.md 分组一 TC2。
 *
 * 场景：已设密码/已充值/已绑卡的测试账号，正常发起提现。
 * 预期：成功受理，不再报5061(验收标准1)。
 *
 * 前置的"设密码"这一步如果本身就报5061(账号类型限制未放开)，说明入口尚未放开，
 * 本用例核心验证点(提交提现本身)在这种情况下大概率也会被同一限制拦住；如实记录
 * 两步各自的真实 msgCode，不预判、不跳过。
 *
 * 2027-01-01 用户反馈"只有msgCode=0看不出到底提现了多少、怎么证明真的成功了"，
 * 补充了三类可独立核实的证据(都是用户自己能拿去后台/对账核实的硬数据，不是接口
 * 自己说"成功"就算数)：
 *   ①提现金额本身；
 *   ②提交前后余额对比(balBefore/balAfter)，算出实际扣减额跟应扣金额(amount)是否一致；
 *   ③提交后反查一次真实订单(fetchWithdrawHistory)，拿到orderNo+订单状态+订单金额——
 *     这个订单号可以直接拿去后台「提现订单」页按订单号精确查询，肉眼核实这笔订单
 *     确实存在、金额对不对。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC02_submitWithdraw.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import {
    loginAdmin, makeWithdrawableTestAccount, doWithdrawApply, getCategoryId, pickWithdrawAmount,
    fetchWithdrawHistory,
    WITHDRAW_TYPE, RECHARGE_AMOUNT,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC2-测试账号提交提现';
const scenario = '已设密码的测试账号，正常发起提现';
const expected = '成功受理，不再报5061(验收标准1)';

export default function () {
    const adminToken = loginAdmin();

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const balBefore = getAccountBalance(member.token);
    const submitTime = Date.now();
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const msgCode = res && res.msgCode;

    // 只有提交真的成功(msgCode=0)才去反查余额/订单——提交本身失败时这两步没有意义，
    // 且会在"本应没扣款"的情况下反而让断言更难看懂。
    let evidence = '(提交失败，不反查余额/订单)';
    if (msgCode === 0) {
        const balAfter = getAccountBalance(member.token);
        const deducted = balBefore - balAfter;

        const history = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
        const order = history.find((o) => Math.abs(amount - o.amount) < 0.01) || history[0];
        const orderText = order
            ? `订单号=${order.orderNo} 订单状态=${order.withdrawState} 订单金额=${order.amount}(可凭此订单号去后台「提现订单」页按订单号精确查询核实)`
            : '提交成功但反查历史未查到对应订单(异常，需人工确认)';

        evidence = `提现金额=${amount}；提现前余额=${balBefore} 提现后余额=${balAfter} 实际扣减=${deducted}(应扣${amount}，${Math.abs(deducted - amount) < 0.01 ? '一致' : '不一致！'})；${orderText}`;
    }

    assertCase({
        caseName, scenario, expected,
        actual: `设密码msgCode=${member.pwdMsgCode}；提交提现msgCode=${msgCode} msg=${res && res.msg}；${evidence}`,
        memberId: member.account,
        passed: msgCode === 0,
    });
}
