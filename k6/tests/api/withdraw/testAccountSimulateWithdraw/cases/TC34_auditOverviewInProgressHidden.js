/**
 * TC34 —— 审核概况「当前进行中的提现」
 *
 * 对应 TESTCASES.md 分组六 TC34。
 *
 * 场景：在订单还处于"处理中"的2～3分钟窗口内查看审核概况区。
 * 预期：不显示(即使此时订单确实"进行中")。
 *
 * ⚠️ 占位/待对接(2026-12-31接口搜索子代理明确标注)：代码库里没有发现
 * GetUserDetail响应里有专门对应"当前进行中的提现"的字段——accountFundsRsp.
 * freezeAmount(TC36用)体现的是"冻结金额"这个数值，不等于"当前进行中的提现"这个
 * 列表/卡片展示项，两者语义不同，不能直接拿freezeAmount去断言这条用例。为避免
 * 凭空猜测一个字段去产出误导性结论，本文件先占位。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC34_auditOverviewInProgressHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC34-审核概况当前进行中的提现不显示';
const scenario = '在订单处于"处理中"的2~3分钟窗口内查看审核概况区';
const expected = '不显示(即使此时订单确实"进行中")';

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

    // TODO: "当前进行中的提现"对应的GetUserDetail字段(或独立接口)未知，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交处于处理中状态，但"审核概况-当前进行中的提现"对应的字段/接口未知(2026-12-31接口搜索未找到专门字段，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
