/**
 * TC50 —— 提交成功提示
 *
 * 对应 TESTCASES.md 分组九 TC50（对应验收标准12、13）。
 *
 * 场景：测试账号在H5提交提现。
 * 预期：成功提示与正式账号一致。
 *
 * ⚠️ 占位/不构成独立接口层验证点：这条验证的是前端(H5)弹出的提示文案/交互表现，
 * 不是某个独立的后端字段或数据。接口层面能验证的只是"提交请求本身成功"这件事——
 * 这与分组一TC2("成功受理，不再报5061")是同一个底层断言(doWithdrawApply返回
 * msgCode===0)，不构成TC50自己的独立验证点。真正要验证"提示文案与正式账号一致"，
 * 需要走betVerifyInteractive.js同类的内置浏览器交互驱动(TESTCASES.md"后续转自动化
 * 脚本的建议"里已点明H5行为大概率需要这种驱动方式)，不是纯接口脚本能覆盖的。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC50_submitSuccessPrompt.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC50-提交成功提示与正式账号一致';
const scenario = '测试账号在H5提交提现';
const expected = '成功提示与正式账号一致';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, orderNo } = prepared;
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

    // TODO: "成功提示文案"是H5前端交互表现，接口层面只能验证提交本身成功(与TC2重复)，
    // 不是TC50独立的验证点，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；提现提交接口返回成功(msgCode=${res && res.msgCode})，但"成功提示文案与正式账号一致"属于H5前端交互表现，接口层面无法单独验证(与TC2的接口层断言重复)，需要走浏览器交互驱动后补充`,
        memberId: member.account,
        passed: null,
    });
}
