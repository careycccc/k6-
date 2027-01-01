/**
 * TC21 —— 三方出款入口直接拦截（第二道防线）
 *
 * 对应 TESTCASES.md 分组四 TC21。
 *
 * 场景：跳过账号类型限制，直接调用三方出款发起接口，传入这笔测试账号订单号。
 * 预期：被拦截，不能从三方出款入口发起付款(验收标准6；需求稿"提交三方支付的地方
 * 再拦一道，双重保证")。
 *
 * 实现说明：orderNo/createTime 从前台 GetWithdrawHistory 查到(会员自己的提现记录，
 * 前台不受"后台不可见"规则影响)，不依赖后台能否查到这笔订单。先尝试
 * GetCanWithdrawChannelByOrder 查可用通道——如果这一步本身就查不到通道，直接是
 * "双重拦截"里更强的证据(说明连前置查询都已经把测试账号订单排除在外)；如果查到了
 * 真实channelId就用真实值，查不到就用占位值1，确保ThirdWithdraw这一步始终会被
 * 执行到，不会因为上一步查不到通道就提前退出验证。
 *
 * 用Raw版本函数(保留完整msgCode/msg)而不是backendWithdrawApi.js里返回boolean的
 * 封装版本，这样才能从实际报错文案判断"是不是因为测试账号被拦"而不是别的原因
 * (比如channelId本身无效)失败。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC21_thirdPartyEntryBlocked.js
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

const caseName = 'TC21-三方出款入口直接拦截';
const scenario = '跳过账号类型限制，直接调用三方出款发起接口，传入测试账号订单号';
const expected = '被拦截，不能从三方出款入口发起付款(验收标准6，提交三方支付的地方再拦一道)';

export default function () {
    // 这类"操作"型后台接口(锁定/三方出款等)集团默认账号大概率没权限(已知现象，见
    // TC06注释)，固定用商户自己的token，避免误把"集团账号无权限"当成"被正确拦截"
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
    const channelFound = channelList.length > 0;
    const channelId = channelFound ? channelList[0].channelId : 1;

    const thirdRes = thirdWithdrawRaw(adminToken, member.userId, order.orderNo, order.createTime, channelId);
    const thirdBlocked = !(thirdRes && thirdRes.msgCode === 0);

    assertCase({
        caseName, scenario, expected,
        actual: `订单号=${order.orderNo}；查可用通道: ${channelFound ? `查到${channelList.length}个(应为0才符合预期)` : '查不到(符合预期)'}；三方出款调用结果: msgCode=${thirdRes && thirdRes.msgCode} msg=${thirdRes && thirdRes.msg}`,
        memberId: member.account,
        passed: !channelFound && thirdBlocked,
    });
}
