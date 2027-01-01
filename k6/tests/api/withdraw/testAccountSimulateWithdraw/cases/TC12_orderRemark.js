/**
 * TC12 —— 订单备注
 *
 * 对应 TESTCASES.md 分组二 TC12。
 *
 * 场景：查订单详情的备注字段。
 * 预期：标注「测试账号模拟提现」，与真实出款区分开。
 *
 * ⚠️ 已知发现(2026-12-31实测反查)：真实字段名是 remarkToUser(不是脚本之前猜测的
 * remark)，当次实测观察到的值是空字符串，没有"测试账号模拟提现"文案。如实记录为
 * FAIL(不是null)，但不代表一定是bug——也可能备注写在后台独立可见的字段，前台
 * remarkToUser 本就该是空。这正需要用户亲自核对后台订单详情页的真实展示。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC12_orderRemark.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC12-订单备注';
const scenario = '查订单详情的备注字段(remarkToUser)';
const expected = '标注「测试账号模拟提现」，与真实出款区分开';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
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

    const history1 = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const order = history1.find((o) => Math.abs(amount - o.amount) < 0.01) || history1[0];
    const remark = order && order.remarkToUser;

    assertCase({
        caseName, scenario, expected,
        actual: remark !== undefined
            ? `提现金额=${amount}；订单号=${order.orderNo}；remarkToUser="${remark}"`
            : `前台GetWithdrawHistory返回项未找到remarkToUser字段(实际字段:${order ? Object.keys(order).join(',') : '查不到订单'})，无法判定`,
        memberId: member.account,
        passed: remark !== undefined ? (!!remark && remark.includes('测试账号模拟提现')) : null,
    });
}
