/**
 * TC24 —— 集团后台提现相关列表
 *
 * 对应 TESTCASES.md 分组五 TC24。
 *
 * 场景：集团后台查任何提现订单列表。
 * 预期：同样看不到(验收标准5)。
 *
 * 与TC23几乎相同，唯一区别是forceTenant=false走集团路由(符合
 * backend-group-routing-default的"默认false=集团路由"约定)，验证"集团维度"这条
 * 单独的可见性规则，不复用同一个登录态/同一笔订单。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC24_groupListHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, fetchWithdrawOrderPageList,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC24-集团后台提现列表看不到';
const scenario = '集团后台查任何提现订单列表';
const expected = '同样看不到(验收标准5)';

export default function () {
    // 这条用例本身就是在验证"集团后台"，所以固定用集团路由token(loginAdmin默认
    // forceTenant=false)，而不是loginMerchantAdmin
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

    const frontHistory = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const frontOrder = frontHistory.find((o) => Math.abs(amount - o.amount) < 0.01) || frontHistory[0];
    if (!frontOrder) {
        assertCase({ caseName, scenario, expected, actual: '前台自己都查不到这笔订单，无法确认验证基础是否成立', memberId: member.account, passed: null });
        return;
    }

    const list = fetchWithdrawOrderPageList(adminToken, { userId: member.userId, startTime: submitTime - 10000, endTime: Date.now() + 10000 }, false) || [];
    const foundInBackend = list.some((o) => o.orderNo === frontOrder.orderNo);

    assertCase({
        caseName, scenario, expected,
        actual: `前台确认订单存在(orderNo=${frontOrder.orderNo})；集团后台列表查到${list.length}条记录，是否包含这笔=${foundInBackend}`,
        memberId: member.account,
        passed: !foundInBackend,
    });
}
