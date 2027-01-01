/**
 * TC43 —— 首页提现成功滚动记录
 *
 * 对应 TESTCASES.md 分组七 TC43（对应验收标准8、15、16；TESTCASES.md"开放问题"第6条）。
 *
 * 场景：出款成功后查首页滚动记录。
 * 预期：不展示给真实会员(模拟成功的订单不能出现在这里，Gavin原话)。
 *
 * ⚠️ 占位/待对接：TESTCASES.md"开放问题"第6条明确写着"首页提现成功滚动记录的数据
 * 源接口是什么？"——2026-12-31接口搜索子代理没有在代码库里找到对应封装。这类"滚动
 * 公告/跑马灯"通常是前台H5/App接口，当前测试框架以后台接口为主，可能需要前台会员
 * token侧的另一类接口对接后才能验证。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC43_homepageScrollExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, pollUntilFinal, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '8m' },
    },
};

const caseName = 'TC43-首页提现成功滚动记录不展示测试账号';
const scenario = '出款成功后查首页滚动记录';
const expected = '不展示给真实会员(模拟成功的订单不能出现在这里)';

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

    // TODO: "首页提现成功滚动记录"的数据源接口未知，见文件头注释(TESTCASES.md开放问题第6条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单最终状态=${finalState}，但"首页提现成功滚动记录"的数据源接口未知(TESTCASES.md开放问题第6条，2026-12-31接口搜索未找到现成封装)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
