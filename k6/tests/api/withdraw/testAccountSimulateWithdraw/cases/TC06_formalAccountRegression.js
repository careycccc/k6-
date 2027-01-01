/**
 * TC06 —— 正式账号不受影响(回归)
 *
 * 对应 TESTCASES.md 分组一 TC6。
 *
 * 场景：正式账号(userType:0)完整走一遍提现(申请→处理中→人工确认通过)。
 * 预期：行为与改造前完全一致，不受本次改造影响(验收标准1后半句)。
 *
 * 这条用例不依赖"测试账号模拟出款"功能是否开发，始终执行，用正式会员而非测试账号。
 *
 * 注意：锁定/审核提现订单这一步，默认集团路由账号(GROUP_ADMIN_TEST/carey_jd_11_12)
 * 对这个模块没有操作权限(msgCode=2 "No operation permission"，2026-12-31实测确认，
 * 和 libs/http/groupRouting.js 第126-129行记录的已知现象完全一致)。单独换一个
 * forceTenant=true的商户自己后台token，只给这一步用，前面的查询/充值不受影响(集团
 * 账号对那些模块有权限，已实测跑通，不用全部换)。这个修复(2026-12-31)尚未经过实跑
 * 验证，手动跑这条用例时请重点核对这一步的真实结果。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC06_formalAccountRegression.js
 */
import { sleep } from 'k6';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { assertCase } from '../../../../../libs/testAssert.js';
import { phoneRegister } from '../../../login/register.test.js';
import { generateRandomPhone } from '../../../../utils/accountGenerator.js';
import { getWithdrawBasicInfo, getUserWithdrawWallet, setWithdrawPassword } from '../../withdrawApi.js';
import { runBackendWithdrawApproval } from '../../backendWithdrawApi.js';
import { addFrontBankCard, getBankCode } from '../../addWalletApi.js';
import {
    loginAdmin, loginMerchantAdmin, ensureSufficientBalance, doWithdrawApply, getCategoryId, pickWithdrawAmount,
    MEMBER_PASSWORD, WITHDRAW_PASSWORD, WITHDRAW_TYPE, RECHARGE_AMOUNT,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC6-正式账号不受影响(回归)';
const scenario = '正式账号完整走一遍提现(申请→处理中→人工确认通过)';
const expected = '行为与改造前完全一致，不受本次改造影响(验收标准1后半句)';

export default function () {
    const adminToken = loginAdmin();

    const phone = generateRandomPhone('91');
    const regRes = phoneRegister(phone, {}, MEMBER_PASSWORD, '');
    const token = regRes && regRes.data && regRes.data.token;
    if (!token) {
        assertCase({ caseName, scenario, expected, actual: '正式会员注册失败，无法继续', passed: null });
        return;
    }

    let userId = null;
    for (let i = 0; i <= 4; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account: phone, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false });
        userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) break;
        sleep(2);
    }
    if (!userId) {
        assertCase({ caseName, scenario, expected, actual: `反查不到正式会员userId: ${phone}`, passed: null });
        return;
    }

    if (!ensureSufficientBalance(adminToken, userId, token, RECHARGE_AMOUNT)) {
        assertCase({ caseName, scenario, expected, actual: '正式会员充值失败，无法继续', memberId: phone, passed: null });
        return;
    }
    setWithdrawPassword(token, WITHDRAW_PASSWORD);
    const bankCode = getBankCode(adminToken, '1', false) || undefined;
    addFrontBankCard(token, bankCode);

    const basicInfo = getWithdrawBasicInfo(token);
    const walletId = getUserWithdrawWallet(token, WITHDRAW_TYPE);
    const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
    const amount = pickWithdrawAmount(basicInfo, RECHARGE_AMOUNT);
    const applyRes = doWithdrawApply(token, amount, walletId, categoryId, WITHDRAW_TYPE);
    if (!applyRes || applyRes.msgCode !== 0) {
        assertCase({ caseName, scenario, expected, actual: `提现申请失败: msgCode=${applyRes && applyRes.msgCode} msg=${applyRes && applyRes.msg}`, memberId: phone, passed: false });
        return;
    }
    sleep(2);
    const merchantAdminToken = loginMerchantAdmin();
    const approvalOk = runBackendWithdrawApproval(merchantAdminToken, userId, WITHDRAW_TYPE, amount, true);

    assertCase({ caseName, scenario, expected, actual: `提交成功,后台审核流程runBackendWithdrawApproval返回=${approvalOk}`, memberId: phone, passed: approvalOk === true });
}
