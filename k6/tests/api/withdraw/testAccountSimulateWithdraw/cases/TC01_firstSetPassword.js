/**
 * TC01 —— 测试账号首次设置提现密码(入口探测，决定性用例)
 *
 * 对应 TESTCASES.md 分组一 TC1。需求来源 saas-dev#1「测试账号提现模拟出款成功」。
 *
 * 场景：全新测试账号(userType:1,未设过提现密码)，调用设置提现密码接口。
 * 预期：成功，不再报5061(账号类型限制)；规则与正式账号一致(Jay已确认)。
 *
 * 这是整组用例里最关键的一条——它的结果决定"测试账号提现模拟出款"这个功能当前到底
 * 开发到什么程度。本文件本身不依赖其它用例，直接执行，如实记录真实结果。
 *
 * 2027-01-01 曾短暂改成走 /api/Home/ForgetPassword(忘记密码流程)，用户随后确认那个
 * 接口改的其实是登录密码、不是提现密码，是看错了抓包，已撤回。现维持原实现：真正的
 * "设置提现密码"接口就是 /api/User/SetWithdrawPassword(withdrawApi.js 的
 * setWithdrawPassword)。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC01_firstSetPassword.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { setWithdrawPassword } from '../../withdrawApi.js';
import { loginAdmin, createFreshTestAccount, WITHDRAW_PASSWORD, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC1-测试账号首次设置提现密码';
const scenario = '全新测试账号(userType:1,未设过提现密码)，调用设置提现密码接口';
const expected = '成功，不再报5061；规则与正式账号一致(Jay已确认)';

export default function () {
    const adminToken = loginAdmin();

    const member = createFreshTestAccount(adminToken);
    if (!member.ok) {
        assertCase({ caseName, scenario, expected, actual: '创建测试账号本身失败，无法继续验证', passed: null });
        return;
    }

    const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
    const msgCode = pwdRes && pwdRes.msgCode;
    const unlocked = msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({
        caseName, scenario, expected,
        actual: `msgCode=${msgCode} msg=${pwdRes && pwdRes.msg}`,
        memberId: member.account,
        passed: unlocked,
    });
}
