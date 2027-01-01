/**
 * TC45 —— 提现订单导出（按订单号查询后导出，重点易漏场景）P0
 *
 * 对应 TESTCASES.md 分组七 TC45（对应验收标准8、15、16）。
 *
 * 场景：先按订单号精确查到这笔测试订单(TC25场景)，再点导出。
 * 预期：仍然**不**导出(验收标准15原话："填订单号导出时，不导出测试账号订单"——即使
 * 页面上能查到，导出接口要单独过滤，这是和TC25容易混淆、需要单独断言的点)。
 *
 * ⚠️ 占位/待对接：与TC44同一个技术缺口——导出接口路径/参数未知。本用例专门强调的是
 * 一个业务逻辑陷阱：TC25已验证"按订单号查到了"(查询层面能看到)，但TC45要验证的是
 * "导出层面依然看不到/过滤掉"——这是两个独立的断言点，即便导出接口补上了，也不能
 * 简单复用TC25的"查到即通过"逻辑，必须专门校验导出结果列表里没有这笔订单。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC45_exportByOrderNoStillExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, fetchWithdrawOrderPageList,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC45-按订单号查询后导出仍不含测试账号';
const scenario = '先按订单号精确查到这笔测试订单，再点导出';
const expected = '仍然不导出(即使页面上能查到，导出接口要单独过滤)';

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
        assertCase({ caseName, scenario, expected, actual: '前台查不到刚提交的这笔订单，无法拿到orderNo继续验证', memberId: member.account, passed: null });
        return;
    }

    // 先按订单号精确查询(与TC25同一思路)，确认页面层面能查到这笔订单。
    const found = fetchWithdrawOrderPageList(adminToken, { userId: member.userId, extraPayload: { orderNo: order.orderNo } }, true);

    // TODO: 导出接口路径/参数未知，见文件头注释——即使TC25/本步骤查询层面能查到，
    // "点导出"这个动作本身对应的接口仍未知，无法验证"导出结果是否仍过滤掉这笔订单"。
    assertCase({
        caseName, scenario, expected,
        actual: `按订单号精确查询(查询层面)找到${found.length}条记录；但"导出"动作对应的接口路径/参数未知(2026-12-31接口搜索未找到现成封装，详见文件头注释)，无法验证导出结果列表是否仍过滤掉这笔订单，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
