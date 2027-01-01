/**
 * TC14 —— 不进人工审核/出款员工操作台
 *
 * 对应 TESTCASES.md 分组二 TC14。
 *
 * 场景：提交后查人工审核队列(独立数据源接口 GetWithdrawLockPageList)。
 * 预期：这笔订单不出现在任何人工处理队列里(验收标准3、5)。
 *
 * 先用前台确认这笔订单确实存在，再确认它不出现在后台待审核队列里；避免"过滤条件
 * 太精确导致误判"的假阳性。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC14_notInManualQueue.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { getWithdrawLockPageList } from '../../backendWithdrawApi.js';
import { loginAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, WITHDRAW_TYPE, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC14-不进人工审核/出款员工操作台';
const scenario = '提交后查人工审核队列(GetWithdrawLockPageList)';
const expected = '这笔订单不出现在任何人工处理队列里(验收标准3、5)';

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
    const orderExistsFront = !!order;

    const lockOrder = getWithdrawLockPageList(adminToken, member.userId, WITHDRAW_TYPE, amount, amount, false);

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；前台订单号=${order ? order.orderNo : '查不到'}(可凭此去后台「提现订单」页核实存在)；前台确认订单存在=${orderExistsFront}；后台待审核队列查到的同金额订单=${lockOrder ? lockOrder.orderNo : '无'}`,
        memberId: member.account,
        passed: orderExistsFront ? lockOrder === null : null,
    });
}
