/**
 * TC08 —— 测试账号超过5秒再提交
 *
 * 对应 TESTCASES.md 分组一 TC8。
 *
 * 场景：测试账号提交一笔后，间隔>5秒再提交。
 * 预期：算新的一笔提现，正常生成第二笔订单。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC08_duplicateAfter5s.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import {
    loginAdmin, makeWithdrawableTestAccount, doWithdrawApply, fetchWithdrawHistory,
    getCategoryId, pickWithdrawAmount, WITHDRAW_TYPE, RECHARGE_AMOUNT, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC8-超过5秒再提交';
const scenario = '测试账号提交一笔后，间隔>5秒再提交';
const expected = '算新的一笔提现，正常生成第二笔订单';

export default function () {
    const adminToken = loginAdmin();

    const member = makeWithdrawableTestAccount(adminToken);
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    if (member.pwdMsgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
        assertCase({ caseName, scenario, expected, actual: `设密码本身仍报5061(入口未放开)，下面仍会尝试提交`, memberId: member.account, passed: null });
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const since = Date.now() - 1000;

    const res1 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
    sleep(7); // 明确超过5秒
    const res2 = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);

    const history = fetchWithdrawHistory(member.token, since, Date.now() + 5000, 1, 20) || [];
    const count = history.length;

    assertCase({
        caseName, scenario, expected,
        actual: `第1次msgCode=${res1 && res1.msgCode} 第2次msgCode=${res2 && res2.msgCode}；前台提现历史记录数=${count}`,
        memberId: member.account,
        passed: count === 2,
    });
}
