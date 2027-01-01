/**
 * TC05 —— 测试账号打码量校验一致
 *
 * 对应 TESTCASES.md 分组一 TC5。
 *
 * 场景：测试账号走"正常充值"(有打码量,amountOfCode=1,非免打码)后立即提现，打码量未清0。
 * 预期：和正式账号一样被拦截(打码量归零逻辑保持现状，对测试账号不生效，这不是本需求
 * 新增规则)。
 *
 * 2027-01-01 用户提供真实抓包补充前置条件+独立证据(原实现隐含假设后台"打码量开关"
 * 本来就是开的，没有主动确认，也没有展示"剩余打码量"这个能独立证明"打码量确实不足"
 * 的硬数据，只看提现被拦截的msgCode，无法排除"恰好被别的规则拦截"这种假阳性)：
 *   1. 先查 /api/RechargeWithdrawSetting/Get 确认 isNeedWithdrawAmountCode(提现是否
 *      需要打码量)开关状态，value1="1"=已开启；若是"0"则调用
 *      /api/RechargeWithdrawSetting/UpdateSetting 主动打开，保证本用例的前提条件成立。
 *   2. 充值(带打码量)后，用已有接口 getWithdrawBasicInfo 取 amountCoding 字段(剩余
 *      未打码的打码量，真实字段名，见 withdraw.test.js 现有引用)作为独立证据：
 *      >0 表示确实还有打码量未满足，才能支撑"提现被拦截是因为打码量不足"这个结论；
 *      若=0(充值打码量倍数配置变化等原因导致这次充值反而打码量已清零)，则前提条件不
 *      成立，如实标注 passed:null，不强行判定。
 *
 * 2027-01-01 补充：这个开关是全局/租户级配置，TC05b(超限额/超每日次数场景)需要的目标
 * 状态和这里相反(TC05要求开启，TC05b要求关闭)，两条用例如果随意顺序单独跑会互相践踏
 * 对方的前提条件——所以本文件不再只"开启就不管"，改用try/finally：无论走到哪个分支
 * (包括提前return)，都会在finally里把开关恢复成本次运行前查到的原始状态，不会把为了
 * 测试临时打开的状态留在后台。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC05_betAmountCheck.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { setWithdrawAmountCodeRequired } from '../../rechargeWithdrawSetting.js';
import { addFrontBankCard, getBankCode } from '../../addWalletApi.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import { manualRecharge } from '../../../recharge/manualRecharge.js';
import {
    loginAdmin, createFreshTestAccount, doWithdrawApply, getCategoryId, pickWithdrawAmount,
    WITHDRAW_PASSWORD, WITHDRAW_TYPE, RECHARGE_AMOUNT, ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC5-打码量校验一致';
const scenario = '测试账号走"正常充值"(有打码量,amountOfCode=1,非免打码)后立即提现，打码量未清0';
const expected = '和正式账号一样被拦截(打码量归零逻辑保持现状，对测试账号不生效，这不是本需求新增规则)';

export default function () {
    const adminToken = loginAdmin();

    const switchResult = setWithdrawAmountCodeRequired(adminToken, true);
    if (!switchResult.ok) {
        assertCase({ caseName, scenario, expected, actual: '查询/开启"提现是否需要打码量"开关(IsNeedWithdrawAmountCode)失败，无法确认本用例前提条件是否成立', passed: null });
        return;
    }
    const switchNote = switchResult.wasAlreadyDesired ? '打码量开关本来就是开启状态' : '打码量开关原本关闭，已主动开启';

    try {
        const member = createFreshTestAccount(adminToken);
        if (!member.ok) {
            assertCase({ caseName, scenario, expected, actual: `${switchNote}；创建测试账号失败，无法继续`, passed: null });
            return;
        }

        manualRecharge(adminToken, member.userId, RECHARGE_AMOUNT, 1, 'TC5 top-up with code', 3, false);
        sleep(2);
        const bal = getAccountBalance(member.token);
        if (!bal || bal.balance < 200) {
            assertCase({ caseName, scenario, expected, actual: `${switchNote}；充值(带打码量)后余额仍不足(${bal && bal.balance})，无法继续`, memberId: member.account, passed: null });
            return;
        }

        const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
        if (pwdRes && pwdRes.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
            assertCase({ caseName, scenario, expected, actual: `${switchNote}；设密码本身仍报5061(入口未放开)`, memberId: member.account, passed: null });
            return;
        }

        const bankCode = getBankCode(adminToken, '1', false) || undefined;
        addFrontBankCard(member.token, bankCode);

        const basicInfo = getWithdrawBasicInfo(member.token);
        const amountCoding = basicInfo ? Number(basicInfo.amountCoding) : null;
        if (!basicInfo || !(amountCoding > 0)) {
            assertCase({
                caseName, scenario, expected,
                actual: `${switchNote}；充值后查剩余打码量amountCoding=${amountCoding}，不满足">0"的前提条件(可能是本次充值倍数配置刚好清零，不是bug)，无法验证"打码量不足应被拦截"`,
                memberId: member.account,
                passed: null,
            });
            return;
        }

        const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
        const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
        const amount = pickWithdrawAmount(basicInfo, bal.balance);
        const res = doWithdrawApply(member.token, amount, walletId, categoryId, WITHDRAW_TYPE);
        const msgCode = res && res.msgCode;
        const pass = msgCode !== 0 && msgCode !== ACCOUNT_TYPE_BLOCKED_MSG_CODE;

        assertCase({
            caseName, scenario, expected,
            actual: `${switchNote}；充值后剩余打码量amountCoding=${amountCoding}(独立证据，确认前提条件"打码量不足"成立)；提现申请msgCode=${msgCode} msg=${res && res.msg}`,
            memberId: member.account,
            passed: pass,
        });
    } finally {
        if (!switchResult.wasAlreadyDesired) {
            try {
                const restored = setWithdrawAmountCodeRequired(adminToken, switchResult.previousValue === '1');
                console.log(`[TC5] 恢复打码量开关为运行前状态(value1=${switchResult.previousValue}): ${restored.ok ? '成功' : '失败'}`);
            } catch (e) {
                console.error(`[TC5] 恢复打码量开关异常: ${e.message}`);
            }
        }
    }
}
