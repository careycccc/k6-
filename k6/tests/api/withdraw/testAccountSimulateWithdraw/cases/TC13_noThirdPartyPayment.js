/**
 * TC13 —— 全程无三方支付请求
 *
 * 对应 TESTCASES.md 分组二 TC13。
 *
 * 场景：从提交到出款成功，监控/核对是否有任何三方支付调用发生。
 * 预期：全程没有发起任何三方支付请求(验收标准3)。
 *
 * 说明：本脚本是纯接口黑盒测试，没有网络层抓包/三方支付渠道回调监控能力，无法直接
 * 验证此项——需要开发侧提供日志/埋点，或由QA配合三方沙箱环境监控。本文件仍会完整
 * 提交一笔订单，便于与开发侧提供的日志时间点对照，但断言固定为 passed:null，如实
 * 标注"无法用本脚本验证"，不伪装成已验证。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC13_noThirdPartyPayment.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC13-全程无三方支付请求';
const scenario = '从提交到出款成功，监控/核对是否有任何三方支付调用发生';
const expected = '全程没有发起任何三方支付请求(验收标准3)';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, submitTime, orderNo } = prepared;

    assertCase({
        caseName, scenario, expected,
        actual: submitOk
            ? `提现金额=${amount}；订单号=${orderNo || '反查不到'}；提交成功(submitTime=${new Date(submitTime).toISOString()})，可凭此订单号/时间点对照开发侧日志；但本脚本是纯接口黑盒测试，没有网络层抓包/三方支付渠道回调监控能力，无法直接验证此项`
            : `提现申请失败: msgCode=${res && res.msgCode} msg=${res && res.msg}`,
        memberId: member.account,
        passed: null,
    });
}
