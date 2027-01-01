/**
 * TC40 —— 商户后台顶部待处理提现数量
 *
 * 对应 TESTCASES.md 分组七 TC40（对应验收标准8、15、16；TESTCASES.md"开放问题"第4条）。
 *
 * 场景：测试账号订单处于"处理中"的2~3分钟窗口内，查商户后台顶部数字。
 * 预期：不计入这笔订单(避免运营看到数字增多却在列表里找不到，误判漏单)。
 *
 * ⚠️ 占位/待对接：TESTCASES.md"开放问题"第4条明确写着"顶部待处理提现数量具体来自
 * 哪个接口(首页看板/角标接口)？"——2026-12-31接口搜索子代理没有在代码库里找到任何
 * 现成封装调用过这个角标接口。
 *
 * 之所以不拿 fetchWithdrawOrderPageList({withdrawState:'Wait'}) 查到的totalCount去
 * 冒充这个角标数字：那只是重复验证TC23"列表看不到测试账号订单"这条已知规则，而不是
 * 验证TC40这条新规则点——顶部角标很可能是独立的统计/缓存接口，和列表走不走同一数据
 * 源完全未知，用列表totalCount代替会产出看似"通过"实则张冠李戴的误导性结论(断言
 * 需要独立数据源原则)。所以本文件先占位，需要开发对接确认真实的角标接口路径后补充。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC40_merchantPendingCountExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC40-商户后台顶部待处理提现数量不计入测试账号';
const scenario = '测试账号订单处于"处理中"的2~3分钟窗口内，查商户后台顶部数字';
const expected = '不计入这笔订单(避免运营看到数字增多却在列表里找不到，误判漏单)';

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

    // TODO: "顶部待处理提现数量"角标接口路径未知，见文件头注释(TESTCASES.md开放问题第4条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交处于处理中状态，但商户后台顶部待处理提现角标对应的接口路径未知(TESTCASES.md开放问题第4条，2026-12-31接口搜索未找到现成封装)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
