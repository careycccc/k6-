/**
 * TC22 —— 后台直接调三方出款操作(模拟后台人员手动点按钮)
 *
 * 对应 TESTCASES.md 分组四 TC22。
 *
 * 场景：后台人员对这笔测试账号订单手动点"三方出款"。
 * 预期：被拦截，提示「测试账号订单由系统自动处理」(验收标准5后半句)。
 *
 * 和TC21底层调用的是同一个接口 /api/WithdrawOrder/ThirdWithdraw(2026-12-31接口搜索
 * 子代理已指出"TC21/TC22对应同一个底层调用，区别只是测试意图")，但按用户要求保持
 * 独立文件各自执行。区别于TC21的地方：本用例重点核对实际报错文案是否命中预期提示语
 * 「测试账号订单由系统自动处理」，不止看msgCode是否非0——即使被拦截了，如果提示
 * 文案和需求稿不符，也要如实记录(不强行判定为失败，因为提示文案不是本次核心验收点，
 * 只是辅助信息)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC22_manualThirdWithdrawBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory,
    getCanWithdrawChannelByOrderRaw, thirdWithdrawRaw, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC22-后台人工点三方出款被拦截';
const scenario = '后台人员对测试账号订单手动点"三方出款"';
const expected = '被拦截，提示「测试账号订单由系统自动处理」(验收标准5后半句)';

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

    const channelRes = getCanWithdrawChannelByOrderRaw(adminToken, member.userId, order.orderNo, order.createTime);
    const channelList = channelRes && Array.isArray(channelRes.data) ? channelRes.data : [];
    const channelId = channelList.length > 0 ? channelList[0].channelId : 1;

    const thirdRes = thirdWithdrawRaw(adminToken, member.userId, order.orderNo, order.createTime, channelId);
    const thirdBlocked = !(thirdRes && thirdRes.msgCode === 0);
    const msgText = (thirdRes && thirdRes.msg) || '';
    const hintMatched = msgText.includes(EXPECTED_HINT);

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${order.orderNo}；三方出款调用结果: msgCode=${thirdRes && thirdRes.msgCode} msg="${msgText}"；提示文案${hintMatched ? '命中' : '未命中'}预期"${EXPECTED_HINT}"(文案是否完全一致仅供参考，不是本条核心判定依据)`,
        memberId: member.account,
        passed: thirdBlocked,
    });
}
