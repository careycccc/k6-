/**
 * TC5 扩展 —— 超限额 + 超每日提现次数校验一致
 *
 * 对应 TESTCASES.md 分组一 TC5（"限额/打码量/手续费/每日提现次数一致"，对应验收标准1）。
 * TC5这一行本来覆盖"超限额、打码量不足、超每日次数"三个子场景，已落地的
 * TC05_betAmountCheck.js只处理了"打码量不足"这一个分支，本文件补上遗漏的另外两个分支：
 * 超限额、超每日次数。
 *
 * 场景：把测试账号所在VIP等级的dayWithdrawAmount(日提现限额)/dayWithdrawCount(日提现
 * 次数限额)临时改小，依次验证：
 *   ① 提现一笔超过限额的金额 → 应该像正式账号一样被拦截；
 *   ② 提现一笔不超限额的金额(今日第1笔) → 应该成功；
 *   ③ 再提一笔(今日第2笔，但dayWithdrawCount=1当日名额已用完) → 应该因超次数被拦截。
 * 预期：均和正式账号一样被拦截/放行(验收标准1；不因为是测试账号就放过限额/次数校验)。
 *
 * 2027-01-01 用户提供真实抓包说明(含/api/VipLevel/Update真实payload示例、
 * /api/Withdraw/GetWithdrawBasicInfo真实响应)，以下几点是对用户原始方案的必要修正，
 * 不是照抄：
 *   1. 必须先关闭"提现是否需要打码量"(IsNeedWithdrawAmountCode)开关——否则打码量规则
 *      本身就会拦截提现，和超限额/超次数规则互相打架，验证不出到底是哪条规则在拦截。
 *      用新增的 setWithdrawAmountCodeRequired(adminToken, false) 实现，测完在finally
 *      里恢复成运行前的真实状态(不是固定恢复成某个值，因为TC05要求的目标状态和本文件
 *      相反，两条用例都必须遵守"恢复成自己进来前看到的样子")。
 *   2. 用户给的示例payload里 dayWithdrawAmount=9 这个数字是抓包时的历史真实值快照，
 *      不能直接照抄：该租户提现金额是固定档位制(isWithdrawAmountFixed=true，
 *      fixedWithdrawAmountList=[100,200,300,...])，且渠道本身有minAmount(约199)下限，
 *      9比任何合法档位都小，根本凑不出"不超限额但又合法"的金额。本文件改为动态选取：
 *      从该渠道合法档位(≥minAmount且≤余额)里取最小两档，把限额设成"介于两档之间"，
 *      才能真正构造出①超限额②不超限额两种对比，不是编造数字。若合法档位不足2个，
 *      如实标注passed:null，不强行判定。
 *   3. GetWithdrawBasicInfo响应里的userTodayWithdrawAmount/userTodayWithdrawCount，
 *      经withdraw.test.js现有判断逻辑(第125/134行：userTodayWithdrawCount===0才算
 *      "已用完"、todayWithdrawAmount直接当"本次可提现金额上限"用)交叉确认，其真实含义
 *      是"今日[剩余可]提现金额/次数上限的回显"(-1=无限制)，不是"已提现掉多少"的计数器。
 *      这与用户给的抓包样本(dayWithdrawAmount=9时查到userTodayWithdrawAmount=9.0，即
 *      "尚未提现过，剩余额度=配置上限")完全自洽，不是猜测。用这两个字段在①②③前后的
 *      变化做独立证据，而不是只看msgCode。
 *   4. 会员自己当前VIP等级，用已有且已验证过的前台接口封装
 *      ../../activity/signin/freeWeeklySuite/vipProgressHelper.js 的 getUserVipInfo()
 *      （/api/VipLevel/GetUserVipInfo），不是GetUserDetail——项目里没人在GetUserDetail
 *      响应里读到过vip等级字段，getUserVipInfo才是查"会员自己VIP等级"的专用接口。
 *
 * ⚠️ 这次改的是全局VIP等级配置 + 全局打码量开关，影响该租户下该VIP等级所有正式会员/
 * 全体会员。全程用try/finally包裹，无论测试走到哪个分支(包括提前return)，都会在
 * finally里把VIP等级配置和打码量开关改回运行前查到的原始状态，不会把测试用的临时值
 * 留在后台。如果finally里的恢复本身失败，会在console.error里明确提示"需要人工核实"，
 * 不会被吞掉。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC05b_overLimitAndDailyCountCheck.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import { setWithdrawPassword, getWithdrawBasicInfo, getUserWithdrawWallet } from '../../withdrawApi.js';
import { setWithdrawAmountCodeRequired } from '../../rechargeWithdrawSetting.js';
import { getVipLevelConfigRaw, updateVipLevel, findVipLevelConfig } from '../../vipLevelApi.js';
import { getUserVipInfo } from '../../../activity/signin/freeWeeklySuite/vipProgressHelper.js';
import { addFrontBankCard, getBankCode } from '../../addWalletApi.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import { manualRecharge } from '../../../recharge/manualRecharge.js';
import {
    loginAdmin, createFreshTestAccount, doWithdrawApply, getCategoryId,
    WITHDRAW_PASSWORD, WITHDRAW_TYPE, RECHARGE_AMOUNT, ACCOUNT_TYPE_BLOCKED_MSG_CODE, TENANT_ID,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '5m' },
    },
};

const caseName = 'TC5b-超限额与超每日次数校验一致';
const scenario = '测试账号先提超限额一笔(预期拦截)，再提一笔合法金额(预期成功,占用当日唯一1次名额)，再提一笔(预期因次数用完被拦截)';
const expected = '均和正式账号一样被拦截/放行(验收标准1；不因为是测试账号就放过限额/次数校验)';

export default function () {
    const adminToken = loginAdmin();

    const codeSwitch = setWithdrawAmountCodeRequired(adminToken, false);
    if (!codeSwitch.ok) {
        assertCase({ caseName, scenario, expected, actual: '查询/关闭"提现是否需要打码量"开关失败，无法确认本用例前提条件是否成立', passed: null });
        return;
    }

    let vipOriginalConfig = null;
    let vipLevel = null;

    try {
        const member = createFreshTestAccount(adminToken);
        if (!member.ok) {
            assertCase({ caseName, scenario, expected, actual: '创建测试账号失败，无法继续', passed: null });
            return;
        }

        manualRecharge(adminToken, member.userId, RECHARGE_AMOUNT, 0, 'TC5b top-up', 3, false);
        sleep(2);
        const bal = getAccountBalance(member.token);
        if (!bal || bal.balance < 1000) {
            assertCase({ caseName, scenario, expected, actual: `充值后余额仍不足(${bal && bal.balance})，无法继续`, memberId: member.account, passed: null });
            return;
        }

        const pwdRes = setWithdrawPassword(member.token, WITHDRAW_PASSWORD);
        if (pwdRes && pwdRes.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE) {
            assertCase({ caseName, scenario, expected, actual: '设密码本身仍报5061(入口未放开)', memberId: member.account, passed: null });
            return;
        }

        const bankCode = getBankCode(adminToken, '1', false) || undefined;
        addFrontBankCard(member.token, bankCode);

        const vipInfo = getUserVipInfo(member.token);
        vipLevel = vipInfo && vipInfo.level;
        if (vipLevel === null || vipLevel === undefined) {
            assertCase({ caseName, scenario, expected, actual: '查不到该测试账号的VIP等级(GetUserVipInfo)，无法继续', memberId: member.account, passed: null });
            return;
        }

        const configList = getVipLevelConfigRaw(adminToken, TENANT_ID);
        vipOriginalConfig = findVipLevelConfig(configList, vipLevel);
        if (!vipOriginalConfig) {
            assertCase({ caseName, scenario, expected, actual: `该租户VIP等级配置列表里查不到level=${vipLevel}这一级，无法继续`, memberId: member.account, passed: null });
            return;
        }

        const basicInfo = getWithdrawBasicInfo(member.token);
        const walletId = getUserWithdrawWallet(member.token, WITHDRAW_TYPE);
        const categoryId = getCategoryId(basicInfo, WITHDRAW_TYPE);
        const channel = basicInfo && (basicInfo.withdrawCategoryList || []).find((c) => c.withdrawType === WITHDRAW_TYPE);
        const minAmount = channel ? Number(channel.minAmount) : 0;

        let amountSmall = null;
        let amountBig = null;
        if (basicInfo && basicInfo.isWithdrawAmountFixed && Array.isArray(basicInfo.fixedWithdrawAmountList)) {
            const legalTiers = basicInfo.fixedWithdrawAmountList
                .map(Number)
                .filter((n) => n >= minAmount && n <= bal.balance)
                .sort((a, b) => a - b);
            if (legalTiers.length >= 2) {
                amountSmall = legalTiers[0];
                amountBig = legalTiers[1];
            }
        } else if (basicInfo) {
            amountSmall = Math.max(minAmount, 300);
            const maxAmount = channel ? Number(channel.maxAmount) : 999999;
            amountBig = Math.min(maxAmount, amountSmall + 500, bal.balance);
        }

        if (!amountSmall || !amountBig || amountSmall >= amountBig) {
            assertCase({
                caseName, scenario, expected,
                actual: `该渠道合法提现档位不足以构造"超限额/不超限额"两档对比(minAmount=${minAmount}, isWithdrawAmountFixed=${basicInfo && basicInfo.isWithdrawAmountFixed}, 固定档位=${JSON.stringify(basicInfo && basicInfo.fixedWithdrawAmountList)}, 余额=${bal.balance})，无法继续`,
                memberId: member.account,
                passed: null,
            });
            return;
        }

        const dayLimit = Math.floor((amountSmall + amountBig) / 2);

        const updated = updateVipLevel(adminToken, { ...vipOriginalConfig, dayWithdrawAmount: dayLimit, dayWithdrawCount: 1 });
        if (!updated) {
            assertCase({ caseName, scenario, expected, actual: `把VIP${vipLevel}等级的dayWithdrawAmount临时改为${dayLimit}/dayWithdrawCount改为1失败，无法继续`, memberId: member.account, passed: null });
            return;
        }
        sleep(1);

        // ① 超限额：提amountBig(大于dayLimit)，预期被拦截
        const basicInfoBeforeOver = getWithdrawBasicInfo(member.token);
        const res1 = doWithdrawApply(member.token, amountBig, walletId, categoryId, WITHDRAW_TYPE);
        const blocked1 = !(res1 && res1.msgCode === 0);
        sleep(6); // 避开"5秒内重复提交只生成一笔"的去重窗口，避免和TC7场景混淆

        // ② 不超限额：提amountSmall(≤dayLimit)，预期成功，占用当日唯一1次名额
        const res2 = doWithdrawApply(member.token, amountSmall, walletId, categoryId, WITHDRAW_TYPE);
        const ok2 = !!(res2 && res2.msgCode === 0);
        sleep(6);

        // ③ 超次数：再提一笔(今日第2笔，复用amountSmall金额)，预期因次数用完被拦截
        const basicInfoAfterSecond = getWithdrawBasicInfo(member.token);
        const res3 = doWithdrawApply(member.token, amountSmall, walletId, categoryId, WITHDRAW_TYPE);
        const blocked3 = !(res3 && res3.msgCode === 0);

        const allPass = blocked1 && ok2 && blocked3;

        assertCase({
            caseName, scenario, expected,
            actual: `VIP${vipLevel}等级临时设置dayWithdrawAmount=${dayLimit}/dayWithdrawCount=1；`
                + `①提现${amountBig}(超限额): msgCode=${res1 && res1.msgCode} msg="${res1 && res1.msg}" → ${blocked1 ? '已拦截' : '未拦截(异常)'}；`
                + `②提现${amountSmall}(不超限额,今日第1笔): msgCode=${res2 && res2.msgCode} msg="${res2 && res2.msg}" → ${ok2 ? '成功' : '失败(异常)'}；`
                + `③再提现${amountSmall}(今日第2笔,次数已用完): msgCode=${res3 && res3.msgCode} msg="${res3 && res3.msg}" → ${blocked3 ? '已拦截' : '未拦截(异常)'}；`
                + `改配置后①前回显今日剩余额度/次数=${basicInfoBeforeOver ? `${basicInfoBeforeOver.userTodayWithdrawAmount}/${basicInfoBeforeOver.userTodayWithdrawCount}` : '查询失败'}，`
                + `②成功后回显=${basicInfoAfterSecond ? `${basicInfoAfterSecond.userTodayWithdrawAmount}/${basicInfoAfterSecond.userTodayWithdrawCount}` : '查询失败'}(次数应已变为0，独立证据，可去后台「提现订单」/VIP等级配置页核实)`,
            memberId: member.account,
            passed: allPass,
        });
    } finally {
        try {
            if (vipOriginalConfig) {
                const restored = updateVipLevel(adminToken, vipOriginalConfig);
                console.log(`[TC5b] 恢复VIP${vipLevel}等级原始配置: ${restored ? '成功' : '失败！需要人工核实后台VIP等级配置'}`);
            }
        } catch (e) {
            console.error(`[TC5b] 恢复VIP等级配置异常: ${e.message}，需要人工核实后台VIP等级配置！`);
        }
        try {
            if (codeSwitch && codeSwitch.ok && !codeSwitch.wasAlreadyDesired) {
                const restoredSwitch = setWithdrawAmountCodeRequired(adminToken, codeSwitch.previousValue === '1');
                console.log(`[TC5b] 恢复打码量开关为运行前状态(value1=${codeSwitch.previousValue}): ${restoredSwitch.ok ? '成功' : '失败'}`);
            }
        } catch (e) {
            console.error(`[TC5b] 恢复打码量开关异常: ${e.message}`);
        }
    }
}
