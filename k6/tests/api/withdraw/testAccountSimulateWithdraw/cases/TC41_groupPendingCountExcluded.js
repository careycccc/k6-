/**
 * TC41 —— 集团后台顶部待处理提现数量
 *
 * 对应 TESTCASES.md 分组七 TC41（对应验收标准8、15、16；TESTCASES.md"开放问题"第4条）。
 *
 * 场景：同TC40，查集团后台顶部数字。
 * 预期：不计入。
 *
 * ⚠️ 占位/待对接：与TC40同一个"开放问题"——角标接口路径未知，详见TC40文件头注释。
 * 本用例用集团视角登录(loginAdmin)，与TC40(商户视角)区分开，保持"每条用例独立"的
 * 架构原则，不互相依赖。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC41_groupPendingCountExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC41-集团后台顶部待处理提现数量不计入测试账号';
const scenario = '测试账号订单处于"处理中"的2~3分钟窗口内，查集团后台顶部数字';
const expected = '不计入';

export default function () {
    // 提交提现需要走商户视角的会员资金链路；查角标本身预期用集团token(loginAdmin)，
    // 但角标接口未知暂无法真正发起查询，这里仍用loginMerchantAdmin完成提交提现这一步，
    // 与TC40保持一致的账号准备方式。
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

    // 集团视角登录，为将来补上真实角标接口时预留(目前仅登录，不发起查询)。
    loginAdmin();

    // TODO: "顶部待处理提现数量"角标接口路径未知，见TC40文件头注释(TESTCASES.md开放问题第4条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交处于处理中状态，但集团后台顶部待处理提现角标对应的接口路径未知(TESTCASES.md开放问题第4条，2026-12-31接口搜索未找到现成封装)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
