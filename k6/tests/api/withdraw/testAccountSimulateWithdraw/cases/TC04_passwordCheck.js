/**
 * TC04 —— 测试账号提现密码校验一致
 *
 * 对应 TESTCASES.md 分组一 TC4。
 *
 * 场景：已设密码+已充值绑卡的测试账号，提现时故意传错提现密码。
 * 预期：和正式账号一样被拦截，且拦截原因不应是5061。
 *
 * ⚠️ 已知疑点(2026-12-31第三轮实跑记录)：之前跑这条用例时观察到故意传错密码仍然
 * msgCode=0(提交成功)，密码校验疑似缺失，原因尚未查明——这正是需要用户亲自跑一次、
 * 核对后台提现密码配置/传参方式是否符合预期的用例。如实记录真实返回，不代为判断。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC04_passwordCheck.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import {
    loginAdmin, makeWithdrawableTestAccount, doWithdrawApply, getCategoryId, pickWithdrawAmount,
    WITHDRAW_PASSWORD, WITHDRAW_TYPE, RECHARGE_AMOUNT, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC4-提现密码校验一致';
const scenario = '已设密码+已充值绑卡的测试账号，提现时故意传错提现密码';
const expected = '和正式账号一样被拦截，且拦截原因不应是5061';

export default function () {
    const adminToken = loginAdmin();

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    if (member.pwdMsgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({
            caseName, scenario, expected,
            actual: `设密码本身仍报5061(入口未放开)，下面仍会尝试用错密码提交，但结果不代表密码校验本身是否生效`,
            memberId: member.account,
            passed: null,
        });
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const wrongPassword = WITHDRAW_PASSWORD === '654321' ? '112233' : '654321';
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE, wrongPassword);
    const msgCode = res && res.msgCode;
    const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

    assertCase({
        caseName, scenario, expected,
        actual: `设密码msgCode=${member.pwdMsgCode}；故意传错密码(${wrongPassword})提交后 msgCode=${msgCode} msg=${res && res.msg}`,
        memberId: member.account,
        passed: pass,
    });
}
