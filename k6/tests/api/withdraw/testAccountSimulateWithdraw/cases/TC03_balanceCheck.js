/**
 * TC03 —— 测试账号余额校验一致
 *
 * 对应 TESTCASES.md 分组一 TC3。
 *
 * 场景：测试账号余额不足(0,未充值)时发起提现。
 * 预期：和正式账号一样被拦截(不因为是测试账号就放过余额校验)，且拦截原因不应是5061。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC03_balanceCheck.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import {
    loginAdmin, createFreshTestAccount, doWithdrawApply, getCategoryId,
    WITHDRAW_PASSWORD, WITHDRAW_TYPE, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC3-余额校验一致';
const scenario = '测试账号余额不足(0,未充值)时发起提现';
const expected = '和正式账号一样被拦截(不因为是测试账号就放过余额校验)，且拦截原因不应是5061';

export default function () {
    const adminToken = loginAdmin();

    const member = createFreshTestAccount(adminToken);
    if (!member.ok) {
        assertCase({ caseName, scenario, expected, actual: '创建测试账号失败，无法继续', passed: null });
        return;
    }

    const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
    if (pwdRes && pwdRes.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({
            caseName, scenario, expected,
            actual: `设密码本身仍报5061(入口未放开,msgCode=${pwdRes.msgCode})，无法继续验证余额校验`,
            memberId: member.account,
            passed: null,
        });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = (basicInfo && basicInfo.withdrawAmountList && basicInfo.withdrawAmountList[0]) || 200;
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    const msgCode = res && res.msgCode;
    const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({
        caseName, scenario, expected,
        actual: `msgCode=${msgCode} msg=${res && res.msg}`,
        memberId: member.account,
        passed: pass,
    });
}
