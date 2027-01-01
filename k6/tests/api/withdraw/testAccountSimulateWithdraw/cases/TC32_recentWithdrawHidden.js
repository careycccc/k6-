/**
 * TC32 —— 基本信息「最近3次提现」
 *
 * 对应 TESTCASES.md 分组六 TC32。
 *
 * 场景：后台查看测试账号本人详情的基本信息区。
 * 预期：不显示这笔测试提现(哪怕是这个会员本人最近的提现)(验收标准14)。
 *
 * 字段来源(2026-12-31接口搜索子代理交叉确认)：GetUserDetail 响应的
 * userDepositWithdrawInfo 子对象里 lastWithdrawTime/secondLastWithdrawTime/
 * thirdLastWithdrawTime 三个字段。判定逻辑：这是全新测试账号的第一笔提现，如果
 * "最近一次提现"字段显示了一个接近刚提交时间(submitTime)的时间戳，说明这笔测试
 * 提现被显示出来了(不符合预期)；如果字段为0/null/undefined，或是远早于submitTime
 * 的历史值(理论上不该有，因为是全新账号)，说明没有显示(符合预期)。
 *
 * 提交后立刻查，不等待订单变Pass——需求是"隐藏最近3次提现"，不应该区分订单当前
 * 处于Wait还是Pass状态。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC32_recentWithdrawHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, getUserDetail, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC32-基本信息最近3次提现不显示';
const scenario = '后台查看测试账号本人详情的基本信息区';
const expected = '不显示这笔测试提现(哪怕是这个会员本人最近的提现)(验收标准14)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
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

    const detail = getUserDetail(adminToken, member.userId, true);
    if (!detail) {
        assertCase({ caseName, scenario, expected, actual: '查GetUserDetail失败，无法继续', memberId: member.account, passed: null });
        return;
    }
    const info = detail.userDepositWithdrawInfo || {};
    const lastTs = Number(info.lastWithdrawTime) || 0;
    const shownThisOrder = lastTs > 0 && Math.abs(lastTs - submitTime) < 15000;

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；GetUserDetail.userDepositWithdrawInfo.lastWithdrawTime=${lastTs}；提交时间submitTime=${submitTime}；是否显示了这笔测试提现=${shownThisOrder}`,
        memberId: member.account,
        passed: !shownThisOrder,
    });
}
