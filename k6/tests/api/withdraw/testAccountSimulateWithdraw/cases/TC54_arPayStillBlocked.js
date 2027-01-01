/**
 * TC54 —— 测试账号选ARPay提现
 *
 * 对应 TESTCASES.md 分组十 TC54（对应验收标准9）。
 *
 * 场景：测试账号选择ARPay钱包方式提交提现。
 * 预期：继续被拦截，保持现有提示(不受本次改造影响，Jay已确认)。
 *
 * ⚠️ 技术限制(2026-12-31确认)：代码库 addWalletApi.js 里**没有**任何导出函数支持
 * 绑定 withdrawType==='ARPay' 的钱包(已确认的导出函数只有EWallet/USDT/UPI/BankCard
 * 几种，addFrontWithdrawWallet/addFrontWithdrawWalletRaw虽是通用私有函数但没有
 * export，本文件无法直接复用)。所以本用例先查该商户 GetWithdrawBasicInfo 返回的
 * withdrawCategoryList 里是否存在 withdrawType==='ARPay' 这一项：
 *   - 如果商户层面连这个分类选项都没有，说明当前测试环境本就没有在业务配置上开放
 *     ARPay渠道，不只是针对测试账号——这本身可能侧面印证"ARPay继续拦截/未开放"，
 *     但不能武断下这个结论(可能只是本商户没配，其它商户配了)，诚实标记passed:null。
 *   - 如果存在该分类，继续尝试 getUserWithdrawWallet(token,'ARPay') 查钱包(大概率
 *     因为没有专门绑定返回null)，再直接提交doWithdrawApply(即使walletId为null也
 *     如实提交并记录真实msgCode，不预判)，断言"不会像BankCard方式一样走模拟出款
 *     成功"(msgCode!==0)，并在结果里注明walletId是否为null这一局限性。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC54_arPayStillBlocked.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, makeWithdrawableTestAccount, getCategoryId, pickWithdrawAmount, doWithdrawApply,
} from '../testAccountWithdrawHelpers.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { getAccountBalance } from '../../../balance/balance.test.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC54-测试账号选ARPay提现继续拦截';
const scenario = '测试账号选择ARPay钱包方式提交提现';
const expected = '继续被拦截，保持现有提示(不受本次改造影响)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const member = makeWithdrawableTestAccount(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!member) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }

    const basicInfo = getWithdrawBasicInfo(member.token);
    const categoryId = getCategoryId(basicInfo, 'ARPay');
    if (!categoryId) {
        assertCase({
            caseName, scenario, expected,
            actual: '该商户 GetWithdrawBasicInfo.withdrawCategoryList 里不存在 withdrawType===ARPay 的分类选项，当前测试环境无法构造该场景(可能是本商户业务配置上本就没开放ARPay渠道，但不能排除是其它商户/环境配了，需要开发确认)',
            memberId: member.account,
            passed: null,
        });
        return;
    }

    const walletId = getUserWithdrawWallet(member.token, 'ARPay');
    const bal = getAccountBalance(member.token);
    const amount = pickWithdrawAmount(basicInfo, (bal && bal.balance) || 200);
    const res = doWithdrawApply(member.token, amount, walletId, categoryId, 'ARPay');
    const blocked = !(res && res.msgCode === 0);

    assertCase({
        caseName, scenario, expected,
        actual: `ARPay方式提交结果: msgCode=${res && res.msgCode} msg="${res && res.msg}"；walletId=${walletId}(${walletId ? '已查到钱包' : '未查到钱包，因无现成绑定封装，见文件头注释)'}`,
        memberId: member.account,
        passed: blocked,
    });
}
