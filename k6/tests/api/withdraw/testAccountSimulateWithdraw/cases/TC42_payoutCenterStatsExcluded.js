/**
 * TC42 —— 出款中心/提现成功统计/大额提现通知
 *
 * 对应 TESTCASES.md 分组七 TC42（对应验收标准8、15、16）。
 *
 * 场景：出款成功后查这几处统计/通知入口。
 * 预期：均不出现这笔测试账号订单。
 *
 * ⚠️ 占位/待对接：TESTCASES.md需求稿只提到业务动作名("出款中心""提现成功统计""大额
 * 提现通知")，没有给出任何接口路径线索(与TC40/41不同，这条连"开放问题"清单都没有
 * 专门列出，属于比"开放问题"列出的那7条更彻底未知的一类)。2026-12-31接口搜索子代理
 * 也没有在代码库里找到对应封装。这三个入口各自是否共用一套统计源也未知，不编造。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC42_payoutCenterStatsExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC42-出款中心提现成功统计大额提现通知均排除测试账号';
const scenario = '出款成功后查出款中心/提现成功统计/大额提现通知这几处统计入口';
const expected = '均不出现这笔测试账号订单';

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

    const { finalState } = pollUntilFinal(member, submitTime, amount);

    // TODO: "出款中心/提现成功统计/大额提现通知"三处的接口路径均未知，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单最终状态=${finalState}，但"出款中心/提现成功统计/大额提现通知"三处对应的接口路径均未知(2026-12-31接口搜索未找到现成封装，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
