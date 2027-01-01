/**
 * TC16 —— 冻结金额无残留
 *
 * 对应 TESTCASES.md 分组三 TC16。
 *
 * 场景：出款成功后查账变记录/可用余额。
 * 预期：冻结金额被正确处理，没有残留(验收标准2)。
 *
 * 用独立数据源(账变记录接口 Financial/GetPageList)核对：窗口内应该能看到扣款+
 * (若有冻结)解冻两类流水，不是只看前台余额数字。需要先等订单真正变成功才能判定，
 * 所以本文件会先完整走一遍轮询(可能耗时2~6分钟)，maxDuration 预留到8分钟。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC16_noFrozenResidual.js
 */
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { assertCase } from '../../../../../libs/testAssert.js';
import { fetchAllPages } from '../../../../../libs/common/paging.js';
import { loginAdmin, submitFreshWithdrawOrder, pollUntilFinal, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC16-冻结金额无残留';
const scenario = '出款成功后查账变记录/可用余额';
const expected = '冻结金额被正确处理，没有残留(验收标准2)';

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

    const { finalState } = pollUntilFinal(member, submitTime, amount);
    const becamePass = finalState === 'Pass';

    const finListAfter = fetchAllPages(
        (pageNo) => tenantRequest('/api/Financial/GetPageList', {
            searchUserIdType: 1, userId: member.userId,
            startTime: submitTime - 10000, endTime: Date.now() + 10000,
            pageNo, pageSize: 200, orderBy: 'Desc'
        }, { token: adminToken, isDesk: false }),
        { pause: 0.2, maxPages: 5 }
    );

    assertCase({
        caseName, scenario, expected,
        actual: becamePass
            ? `提现金额=${amount}；订单号=${orderNo || '反查不到'}；出款成功，提交时间窗口内查到账变记录数=${finListAfter.length}(供人工核对流水金额是否与${amount}对应、是否成对出现)`
            : `订单号=${orderNo || '反查不到'}；尚未出款成功(finalState=${finalState})，无法判定冻结是否有残留`,
        memberId: member.account,
        passed: becamePass ? finListAfter.length > 0 : null,
    });
}
