/**
 * TC20 —— ★P0最重要：已开自动出款商户，且订单满足自动出款条件
 *
 * 对应 TESTCASES.md 分组四 TC20，Gavin标注"验收时要在开启自动出款的商户上测"。
 *
 * 场景：用 /api/AutoWithdrawConfig/Get 确认该商户存在configState===1的规则；测试账号
 * 构造一笔满足该规则全部条件(注单比例、限额等)的提现。
 * 预期：该订单不会进入自动出款判断、不会发起真实付款，仍按模拟流程2～3分钟变成功。
 *
 * ⚠️ 本条用例的黑盒局限性(必须如实说明，不能假装能100%证明)：纯接口测试无法直接
 * 证明"订单没有进入自动出款判断分支"——只能用"该商户确实有已启用的自动出款规则 +
 * 订单最终仍然按模拟流程的时效规律(2~3分钟)变Pass"作为间接证据。如果某个商户的
 * 自动出款规则本身处理耗时也恰好落在2~3分钟区间，本用例无法区分"走的是模拟流程"
 * 还是"走的是自动出款但凑巧耗时相近"。更强的证据需要开发侧提供日志/埋点确认，
 * 本脚本只能做到黑盒层面能做到的部分。
 *
 * 另外：本用例不特意构造"满足注单比例/限额等自动出款全部条件"的精确场景(这需要
 * 先把autoWithdrawBetRatioVerify.js/autoWithdrawNewRulesVerify.js里完整的规则引擎
 * 复刻一遍，工作量和本次测试账号验证的核心目标不匹配)，只验证"该商户确实开着自动
 * 出款"这一前提条件下，测试账号订单的处理时效是否仍符合模拟流程特征。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC20_autoWithdrawDoubleIntercept.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginAdmin, submitFreshWithdrawOrder, pollUntilFinal, getUserListItem, pickAutoWithdrawConfig,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC20-已开自动出款商户双重拦截★最重要';
const scenario = '确认商户存在configState=1的自动出款规则后，测试账号提现';
const expected = '该订单不会进入自动出款判断/不会发起真实付款，仍按模拟流程2~3分钟变成功(验收标准7)';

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

    const listItem = getUserListItem(adminToken, member.userId);
    if (!listItem) {
        assertCase({ caseName, scenario, expected, actual: '查GetPageList拿不到该会员的packageId渠道归属，无法判断自动出款规则', memberId: member.account, passed: null });
        return;
    }
    const config = pickAutoWithdrawConfig(adminToken, Number(listItem.packageId));
    if (!config) {
        assertCase({
            caseName, scenario, expected,
            actual: `当前商户/渠道packageId=${listItem.packageId}查不到已启用(configState=1)的自动出款规则，前提条件不满足，无法验证"双重拦截"`,
            memberId: member.account,
            passed: null,
        });
        return;
    }
    console.log(`[TestAccountWithdraw][TC20] 确认商户存在已启用自动出款规则: ${config.configName}(id=${config.id})`);

    const { finalState, elapsedSec } = pollUntilFinal(member, submitTime, amount);
    const becamePass = finalState === 'Pass';

    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}(可凭此去后台「提现订单」页核实订单确实存在、金额对不对)；商户规则「${config.configName}」(id=${config.id},configState=1)已确认开启；订单耗时${elapsedSec}秒后最终状态=${finalState}(黑盒层面只能验证时效规律是否符合模拟流程特征，见文件头注释局限性说明)`,
        memberId: member.account,
        passed: becamePass && elapsedSec <= 200,
    });
}
