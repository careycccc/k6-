/**
 * TC55 —— 测试账号邀请转盘提现
 *
 * 对应 TESTCASES.md 分组十 TC55（对应验收标准9）。
 *
 * 场景：测试账号从邀请转盘入口发起提现。
 * 预期：保持现状继续拦截(Jay已确认，不是本次改造范围)。
 *
 * 用 inviteTurntableApi.js 现成的 clickWheelWithdrawToExternalWallet 函数(调用
 * /api/Activity/SumitInvitedWheelWithdraw，字段顺序严格字母序：walletId/
 * withdrawCategoryId/withdrawPassword/withdrawType，函数内部已原样保留这个踩坑
 * 顺序)。复用 makeWithdrawableTestAccount 绑定的BankCard钱包信息去发起，因为这条
 * 用例关注的是"邀请转盘这个入口本身"是否拦截测试账号，不是具体某种提现方式——不
 * 像TC54(ARPay)需要专门的渠道配置，邀请转盘提现用常规已绑定的渠道即可验证入口
 * 层面的拦截。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC55_inviteWheelWithdrawStillBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, makeWithdrawableTestAccount, getCategoryId, pickWithdrawAmount,
    WITHDRAW_TYPE, WITHDRAW_PASSWORD,
} from '../testAccountWithdrawHelpers.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import { clickWheelWithdrawToExternalWallet } from '../../../activity/inviteTurntable/inviteTurntableApi.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC55-测试账号邀请转盘提现继续拦截';
const scenario = '测试账号从邀请转盘入口发起提现';
const expected = '保持现状继续拦截(不是本次改造范围)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const member = makeWithdrawableTestAccount(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const bal = getAccountBalance(member.token);
    const amount = pickWithdrawAmount(basicInfo, (bal && bal.balance) || 200);

    const wheelRes = clickWheelWithdrawToExternalWallet(amount, member.token, walletId, WITHDRAW_TYPE, categoryId, WITHDRAW_PASSWORD);
    const blocked = !(wheelRes && wheelRes.success);

    assertCase({
        caseName, scenario, expected,
        actual: `邀请转盘提现调用结果: success=${wheelRes && wheelRes.success} code=${wheelRes && wheelRes.code} msgCode=${wheelRes && wheelRes.msgCode} msg="${wheelRes && wheelRes.msg}"`,
        memberId: member.account,
        passed: blocked,
    });
}
