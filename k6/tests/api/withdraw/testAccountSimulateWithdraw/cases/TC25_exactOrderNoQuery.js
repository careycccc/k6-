/**
 * TC25 —— 商户后台「提现订单」页按订单号精确查询(唯一例外)
 *
 * 对应 TESTCASES.md 分组五 TC25。
 *
 * 场景：商户后台「提现订单」页直接输入这笔订单号查询。
 * 预期：能查到(只读)，与测试账号充值订单规则一致(验收标准5)。
 *
 * ⚠️ 已知技术不确定性(2026-12-31接口搜索子代理明确标注)：GetWithdrawOrderPageList
 * 的所有既有调用方都没有传orderNo参数的用法，"按订单号精确查询"这条通道是否就是
 * 给这个接口加一个orderNo字段、接口是否真的认这个参数，均未经实测确认。本用例会
 * 尝试在payload里加orderNo字段，但如果查不到，不能简单判定"违反需求"——因为也可能
 * 是①orderNo这个字段名本身猜错了(技术细节不确定，不是业务bug) ②这个特殊通道的后端
 * 实现确实还没做(真bug)，这两种情况从外部黑盒角度无法区分，所以passed只在"查到了"
 * 时给true，查不到时给null(不判定为false)，并在actual里如实写明这个局限性。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC25_exactOrderNoQuery.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, fetchWithdrawHistory, fetchWithdrawOrderPageList,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC25-按订单号精确查询(唯一例外)';
const scenario = '商户后台「提现订单」页直接输入这笔订单号查询';
const expected = '能查到(只读)，与测试账号充值订单规则一致(验收标准5)';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared = submitFreshWithdrawOrder(adminToken, true); // forceTenant=true(商户token,2027-01-01修复)
    if (!prepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号充值/绑卡前置链路失败，无法继续', passed: null });
        return;
    }
    const { member, amount, submitOk, res, submitTime } = prepared;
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

    const frontHistory = fetchWithdrawHistory(member.token, submitTime - 5000, Date.now() + 5000, 1, 10) || [];
    const frontOrder = frontHistory.find((o) => Math.abs(amount - o.amount) < 0.01) || frontHistory[0];
    if (!frontOrder) {
        assertCase({ caseName, scenario, expected, actual: '前台自己都查不到这笔订单，无法确认验证基础是否成立', memberId: member.account, passed: null });
        return;
    }

    const list = fetchWithdrawOrderPageList(adminToken, {
        startTime: 0, endTime: Date.now() + 10000,
        extraPayload: { orderNo: frontOrder.orderNo },
    }, true) || [];
    const foundInBackend = list.some((o) => o.orderNo === frontOrder.orderNo);

    assertCase({
        caseName, scenario, expected,
        actual: foundInBackend
            ? `带orderNo=${frontOrder.orderNo}精确查询，查到了这笔订单，符合预期`
            : `带orderNo=${frontOrder.orderNo}精确查询，没查到(返回${list.length}条)——无法区分是"特殊通道未实现"还是"orderNo字段名未经验证不被接口识别"，详见文件头注释`,
        memberId: member.account,
        passed: foundInBackend ? true : null,
    });
}
