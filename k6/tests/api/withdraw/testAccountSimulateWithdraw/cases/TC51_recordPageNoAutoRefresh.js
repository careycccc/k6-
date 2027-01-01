/**
 * TC51 —— 提现记录页不定时刷新
 *
 * 对应 TESTCASES.md 分组九 TC51（对应验收标准12、13）。
 *
 * 场景：订单处于处理中状态时，停留在提现记录页不动。
 * 预期：状态不会自己变(系统改成成功后不会实时推送到当前停留的页面)。
 *
 * ⚠️ 占位/不适合纯接口脚本验证：这条验证的是"页面停留不操作时前端不会自己刷新"
 * 这个纯前端行为——k6脚本每次调接口本身就是一次"主动查询"，没有"停留页面不动"这个
 * 语义的对应物，任何接口调用序列都无法证明"页面没有被推送刷新"(这是前端WebSocket/
 * 轮询策略的问题，不是后端返回值能体现的)。需要走浏览器交互驱动，打开记录页后完全
 * 不做任何操作观察若干分钟，确认UI上的状态文案没有自己变化，才能真正验证。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC51_recordPageNoAutoRefresh.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC51-提现记录页不定时刷新';
const scenario = '订单处于处理中状态时，停留在提现记录页不动';
const expected = '状态不会自己变(系统改成成功后不会实时推送到当前停留的页面)';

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

    // TODO: "页面停留不操作时不自动刷新"是纯前端行为，接口调用序列本身无法验证，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交处于处理中状态，但"停留页面不操作时状态不会自己变"属于纯前端行为(k6接口调用本身就是主动查询，无法验证"没有被推送刷新")，需要走浏览器交互驱动观察后补充`,
        memberId: member.account,
        passed: null,
    });
}
