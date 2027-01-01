/**
 * TC44 —— 提现订单导出（常规）P0
 *
 * 对应 TESTCASES.md 分组七 TC44（对应验收标准8、15、16）。
 *
 * 场景：商户后台「提现订单」页不带订单号筛选，直接导出。
 * 预期：不包含测试账号订单。
 *
 * ⚠️ 占位/待对接：代码库里 GetWithdrawOrderPageList 相关的既有调用方均为"查询/分页"
 * 场景，没有发现任何调用过"导出"动作对应的接口(通常后台系统的导出要么是同一个列表
 * 接口加个 export:true/isExport 之类的参数，要么是完全独立的 /api/.../Export 接口，
 * 两种可能在本次2026-12-31接口搜索中均未找到实证)。为避免凭空臆造参数名或接口路径，
 * 本文件先占位，需要开发对接确认真实的导出接口后补充。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC44_exportRegularExcluded.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC44-提现订单常规导出不包含测试账号';
const scenario = '商户后台「提现订单」页不带订单号筛选，直接导出';
const expected = '不包含测试账号订单';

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

    // TODO: 提现订单导出接口路径/参数未知，见文件头注释。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；订单已提交，但「提现订单」常规导出对应的接口路径/参数未知(2026-12-31接口搜索未找到现成封装，详见文件头注释)，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
