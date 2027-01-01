/**
 * TC49 —— 全测试订单批量回调
 *
 * 对应 TESTCASES.md 分组八 TC49（对应验收标准16；TESTCASES.md"开放问题"第3条）。
 *
 * 场景：批量手工回调操作里全部是测试账号订单。
 * 预期：不处理任何订单，提示「测试账号订单由系统自动处理」。
 *
 * ⚠️ 占位/待对接：与TC48同一个技术缺口——批量回调接口路径/参数结构未知，详见TC48
 * 文件头注释(TESTCASES.md开放问题第3条)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC49_allTestAccountBatchCallbackBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC49-全测试订单批量回调不处理';
const scenario = '批量手工回调操作里全部是测试账号订单';
const expected = '不处理任何订单，提示「测试账号订单由系统自动处理」';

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

    // TODO: 批量手工回调接口路径/参数结构未知，见文件头注释(TESTCASES.md开放问题第3条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；测试账号订单已提交，但"批量手工回调"对应的接口路径/参数结构未知(TESTCASES.md开放问题第3条，2026-12-31接口搜索未找到批量版本的回调/确认接口)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
