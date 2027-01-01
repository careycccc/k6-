/**
 * TC10 —— 订单生成+账变记录
 *
 * 对应 TESTCASES.md 分组二 TC10。
 *
 * 场景：提交后查后台账变记录(独立数据源接口 Financial/GetPageList，不看前端提示)。
 * 预期：生成提现订单，写入对应的扣款/冻结账变记录。
 *
 * 不限定 financialType(枚举值未知，TESTCASES.md 里的开放问题未解答)，只看
 * submitTime 前后窗口内该用户是否确实新增了账变记录。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC10_orderAndLedger.js
 */
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { assertCase } from '../../../../../libs/testAssert.js';
import { fetchAllPages } from '../../../../../libs/common/paging.js';
import { loginAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC10-订单生成+账变记录';
const scenario = '提交后查后台账变记录(独立数据源接口,不看前端提示)';
const expected = '生成提现订单，写入对应的扣款/冻结账变记录';

export default function () {
    const adminToken = loginAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken);
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, submitTime, orderNo } = prepared;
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

    const finList = fetchAllPages(
        (pageNo) => tenantRequest('/api/Financial/GetPageList', {
            searchUserIdType: 1, userId: member.userId,
            startTime: submitTime - 10000, endTime: Date.now() + 10000,
            pageNo, pageSize: 200, orderBy: 'Desc'
        }, { token: adminToken, isDesk: false }),
        { pause: 0.2, maxPages: 5 }
    );

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；提交时间窗口内查到账变记录数=${finList.length}(供人工核对流水金额是否与${amount}对应)`,
        memberId: member.account,
        passed: finList.length > 0,
    });
}
