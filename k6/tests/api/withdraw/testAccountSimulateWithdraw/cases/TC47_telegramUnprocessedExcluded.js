/**
 * TC47 —— Telegram报表未处理提现统计
 *
 * 对应 TESTCASES.md 分组七 TC47（对应验收标准16；TESTCASES.md"开放问题"第5条）。
 *
 * 场景：订单处于"处理中"窗口内，查Telegram报表的未处理提现笔数/金额。
 * 预期：不计入(Gavin原话：模拟订单在处理中的2~3分钟里会被算进未处理笔数和金额，
 * 需排除)。
 *
 * ⚠️ 占位/待对接：TESTCASES.md"开放问题"第5条明确写着"Telegram报表的'未处理提现
 * 统计'配置在哪、走哪个生成任务？"——这是一个定时生成任务驱动的报表(不是实时查询
 * 接口)，2026-12-31接口搜索子代理没有找到对应的生成任务触发接口或报表查询接口。k6
 * 框架本身也不适合直接验证Telegram消息内容，这条即使有接口大概率也需要额外接入
 * Telegram Bot API读取报表才能完整验证(类似本仓库Firebase推送验证工具链的思路，但
 * Telegram侧目前未知是否有现成对接)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC47_telegramUnprocessedExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC47-Telegram报表未处理提现统计不计入测试账号';
const scenario = '订单处于"处理中"窗口内，查Telegram报表的未处理提现笔数/金额';
const expected = '不计入';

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

    // TODO: Telegram报表未处理提现统计的生成任务/查询接口未知，见文件头注释(TESTCASES.md开放问题第5条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交处于处理中状态，但Telegram报表"未处理提现统计"的配置/生成任务/查询接口均未知(TESTCASES.md开放问题第5条，2026-12-31接口搜索未找到现成封装)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
