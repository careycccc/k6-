/**
 * TC33 —— 审核概况「最近3笔提现」
 *
 * 对应 TESTCASES.md 分组六 TC33。
 *
 * 场景：查看审核概况区。
 * 预期：不显示。
 *
 * ⚠️ 已知技术不确定性(2026-12-31接口搜索子代理明确标注)：代码库里没有发现独立于
 * TC32用的 userDepositWithdrawInfo 的"审核概况"专用子对象/接口——子代理只能猜测
 * 后台UI上"基本信息"区和"审核概况"区复用的是同一组GetUserDetail字段(只是前端展示
 * 位置不同)，这个猜测未经实测验证。本文件按"猜测两者同源"的假设去验证同一个字段，
 * 但passed结果不能直接当作"审核概况"本身的独立证据——如果后台UI的"审核概况"区
 * 实际走的是另一个独立接口，本用例的结果就不能代表TC33，需要开发对接确认后修正。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC33_auditOverviewRecentHidden.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, getUserDetail, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC33-审核概况最近3笔提现不显示';
const scenario = '查看审核概况区(字段来源未经验证，见文件头注释)';
const expected = '不显示';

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
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；按"审核概况与基本信息同源"假设复用lastWithdrawTime字段检查：值=${lastTs}，是否显示这笔=${shownThisOrder}(该假设本身未经验证，若后台走独立接口需要开发确认后重新验证)`,
        memberId: member.account,
        passed: shownThisOrder ? false : null,
    });
}
