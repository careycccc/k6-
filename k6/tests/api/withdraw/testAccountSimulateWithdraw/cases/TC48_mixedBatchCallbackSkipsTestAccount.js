/**
 * TC48 —— 混合批量回调
 *
 * 对应 TESTCASES.md 分组八 TC48（对应验收标准16；TESTCASES.md"开放问题"第3条——
 * 已于2027-01-01由用户提供真实接口解决，见下方接口说明）。
 *
 * 场景：批量手工回调操作里混入1笔测试账号订单 + N笔真实订单。
 * 预期：跳过测试账号那笔，其余真实订单照常处理成功。
 *
 * 2027-01-01 接口已对接：
 *   - 提交批量回调：POST /api/WithdrawOrder/SubmitArtificialBatchHandleWithdrawOrder
 *     payload {operationTypye:'4', orderNoList:[...]}（operationTypye拼写是真实字段
 *     名，不是笔误，用户抓包确认）。响应只是{"code":0,"msg":"Succeed","msgCode":0}
 *     这类"提交请求本身成功"的确认，不代表逐笔订单处理结果。
 *   - 查处理结果：POST /api/WithdrawOrder/GetPageListArtificialBatchHandleLog
 *     payload {startTime,endTime,pageNo,pageSize,orderBy}。同一orderNo可能有多条
 *     历史记录（操作历史日志表，不是订单状态机），所以按"本次提交时刻之后"过滤，
 *     不是只看orderNo有没有出现过。
 *   本次用N=1（1笔正式账号订单）验证核心机制：混合提交后，正式账号订单应该出现
 *   在本次时间窗口的log里（照常处理），测试账号订单不应该出现（被跳过）。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC48_mixedBatchCallbackSkipsTestAccount.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder, submitFreshWithdrawOrderFormal,
    submitArtificialBatchHandleWithdrawOrderRaw, getArtificialBatchHandleLogRaw,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '4m' },
    },
};

const caseName = 'TC48-混合批量回调跳过测试账号';
const scenario = '批量手工回调操作里混入1笔测试账号订单 + N笔真实订单';
const expected = '跳过测试账号那笔，其余真实订单照常处理成功';

const OPERATION_TYPE = '4';

export default function () {
    const adminToken = loginMerchantAdmin();

    const testPrepared = submitFreshWithdrawOrder(adminToken, true);
    if (!testPrepared) {
        assertCase({ caseName, scenario, expected, actual: '测试账号前置链路(创建/充值/绑卡)失败，无法继续', passed: null });
        return;
    }
    if (!testPrepared.submitOk) {
        const blockedByEntry = testPrepared.res && testPrepared.res.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE;
        assertCase({
            caseName, scenario, expected,
            actual: `测试账号提现申请失败: msgCode=${testPrepared.res && testPrepared.res.msgCode} msg=${testPrepared.res && testPrepared.res.msg}${blockedByEntry ? '(入口未放开)' : ''}`,
            memberId: testPrepared.member.account,
            passed: null,
        });
        return;
    }
    if (!testPrepared.orderNo) {
        assertCase({ caseName, scenario, expected, actual: '测试账号订单提交成功但反查不到orderNo，无法继续', memberId: testPrepared.member.account, passed: null });
        return;
    }

    const formalPrepared = submitFreshWithdrawOrderFormal(adminToken, true);
    if (!formalPrepared) {
        assertCase({ caseName, scenario, expected, actual: '正式账号前置链路(注册/充值/绑卡)失败，无法继续', passed: null });
        return;
    }
    if (!formalPrepared.submitOk) {
        assertCase({
            caseName, scenario, expected,
            actual: `正式账号提现申请失败: msgCode=${formalPrepared.res && formalPrepared.res.msgCode} msg=${formalPrepared.res && formalPrepared.res.msg}`,
            memberId: formalPrepared.member.account,
            passed: null,
        });
        return;
    }
    if (!formalPrepared.orderNo) {
        assertCase({ caseName, scenario, expected, actual: '正式账号订单提交成功但反查不到orderNo，无法继续', memberId: formalPrepared.member.account, passed: null });
        return;
    }

    const testOrderNo = testPrepared.orderNo;
    const formalOrderNo = formalPrepared.orderNo;
    const batchStartTime = Date.now();

    const batchRes = submitArtificialBatchHandleWithdrawOrderRaw(adminToken, [testOrderNo, formalOrderNo], OPERATION_TYPE, true);
    const batchSubmitOk = batchRes && batchRes.msgCode === 0;
    if (!batchSubmitOk) {
        assertCase({
            caseName, scenario, expected,
            actual: `批量回调接口调用失败: msgCode=${batchRes && batchRes.msgCode} msg=${batchRes && batchRes.msg}；测试账号订单=${testOrderNo}，正式账号订单=${formalOrderNo}`,
            memberId: `测试${testPrepared.member.account}+正式${formalPrepared.member.account}`,
            passed: null,
        });
        return;
    }

    let formalRecord = null;
    let testRecord = null;
    for (let i = 0; i < 4; i++) {
        sleep(3);
        const logRes = getArtificialBatchHandleLogRaw(adminToken, batchStartTime - 2000, Date.now() + 5000, 1, 50, true);
        const list = (logRes && logRes.data && logRes.data.list) || [];
        formalRecord = formalRecord || list.find((r) => r.orderNo === formalOrderNo && r.createTime >= batchStartTime);
        testRecord = testRecord || list.find((r) => r.orderNo === testOrderNo && r.createTime >= batchStartTime);
        if (formalRecord) break;
    }

    const formalProcessed = !!formalRecord;
    const testSkipped = !testRecord;
    const passed = formalProcessed && testSkipped;

    assertCase({
        caseName, scenario, expected,
        actual: `测试账号订单=${testOrderNo}(${testRecord ? `⚠️意外出现在log里,operationResult=${testRecord.operationResult}` : '未出现在本次时间窗口log里,符合"跳过"预期'})；正式账号订单=${formalOrderNo}(${formalRecord ? `出现在log里,operationResult=${formalRecord.operationResult},operationType=${formalRecord.operationType}` : '⚠️未出现在log里,不符合"照常处理"预期'})；批量回调提交响应: msgCode=${batchRes.msgCode} msg="${batchRes.msg}"`,
        memberId: `测试${testPrepared.member.account}+正式${formalPrepared.member.account}`,
        passed,
    });
}
