/**
 * TC27 —— 「提现出款」页按订单号查询
 *
 * 对应 TESTCASES.md 分组五 TC27。
 *
 * 场景：「提现出款」页输入同一订单号查询。
 * 预期：查不到(验收标准5)。
 *
 * ⚠️ 占位/待对接(2026-12-31接口搜索子代理明确标注)：代码库里没有找到独立于
 * GetWithdrawLockPageList(TC26用的"提现锁定"页)/GetCanWithdrawChannelByOrder的
 * 专门"提现出款"页列表接口，子代理只能猜测复用其中之一，未经实测验证。为避免
 * 凭空编造一个接口路径去发请求产出误导性的"通过"或"失败"结果(可能恰好命中
 * GetWithdrawLockPageList的查询逻辑而误判这就是"提现出款页")，本文件先占位，
 * 留出完整的用例骨架和断言意图，接口路径确认后只需要替换下面TODO标注的那一行。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC27_payoutPageHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC27-提现出款页按订单号查不到';
const scenario = '「提现出款」页输入同一订单号查询';
const expected = '查不到(验收标准5)';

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

    const frontHistory = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const frontOrder = frontHistory.find((o) => Math.abs(amount - o.amount) < 0.01) || frontHistory[0];

    // TODO: "提现出款"页的独立查询接口路径未知(见文件头注释)，开发对接确认后替换
    // 这里改为真实调用，目前先占位不执行任何可能命中错误接口的请求。
    assertCase({
        caseName, scenario, expected,
        actual: `前台确认订单存在(orderNo=${frontOrder ? frontOrder.orderNo : '未知'})，但"提现出款"页的独立查询接口路径未知(2026-12-31接口搜索未找到，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
