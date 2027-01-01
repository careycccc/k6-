/**
 * TC49 —— 全测试订单批量回调
 *
 * 对应 TESTCASES.md 分组八 TC49（对应验收标准16；TESTCASES.md"开放问题"第3条——
 * 已于2027-01-01由用户提供真实接口解决，接口说明详见TC48文件头注释）。
 *
 * 场景：批量手工回调操作里全部是测试账号订单。
 * 预期：不处理任何订单，提示「测试账号订单由系统自动处理」。
 *
 * ✅ 2027-01-01实跑已确认：提交接口在受理层面就直接拒绝整个请求——
 * msgCode=3075，msg原样就是「测试账号订单由系统自动处理」，和需求稿预期文案
 * 一字不差，不是只在前端界面展示。这个msgCode已提升为helpers里的常量
 * ALL_TEST_ACCOUNT_BATCH_BLOCKED_MSG_CODE，命中即直接判定符合预期(不需要再查
 * 处理日志——请求都没被受理，必然不会产生任何处理记录)。若实跑结果变成
 * msgCode=0(接口受理但不处理)，则退回去查GetPageListArtificialBatchHandleLog
 * 确认两笔订单确实没有新增处理记录，同TC21/TC22/TC29"业务结果优先、文案仅供
 * 参考"的判定方式。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC49_allTestAccountBatchCallbackBlocked.js
 */
import { sleep } from 'k6';
import { assertCase } from '../../../../../libs/testAssert.js';
import {
    loginMerchantAdmin, submitFreshWithdrawOrder,
    submitArtificialBatchHandleWithdrawOrderRaw, getArtificialBatchHandleLogRaw,
    ACCOUNT_TYPE_BLOCKED_MSG_CODE, ALL_TEST_ACCOUNT_BATCH_BLOCKED_MSG_CODE,
} from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '4m' },
    },
};

const caseName = 'TC49-全测试订单批量回调不处理';
const scenario = '批量手工回调操作里全部是测试账号订单';
const expected = '不处理任何订单，提示「测试账号订单由系统自动处理」';

const OPERATION_TYPE = '4';
const EXPECTED_HINT = '测试账号订单由系统自动处理';

export default function () {
    const adminToken = loginMerchantAdmin();

    const prepared1 = submitFreshWithdrawOrder(adminToken, true);
    if (!prepared1) {
        assertCase({ caseName, scenario, expected, actual: '第1个测试账号前置链路失败，无法继续', passed: null });
        return;
    }
    if (!prepared1.submitOk) {
        const blockedByEntry = prepared1.res && prepared1.res.msgCode === ACCOUNT_TYPE_BLOCKED_MSG_CODE;
        assertCase({
            caseName, scenario, expected,
            actual: `第1个测试账号提现申请失败: msgCode=${prepared1.res && prepared1.res.msgCode} msg=${prepared1.res && prepared1.res.msg}${blockedByEntry ? '(入口未放开)' : ''}`,
            memberId: prepared1.member.account,
            passed: null,
        });
        return;
    }
    if (!prepared1.orderNo) {
        assertCase({ caseName, scenario, expected, actual: '第1个测试账号订单提交成功但反查不到orderNo，无法继续', memberId: prepared1.member.account, passed: null });
        return;
    }

    const prepared2 = submitFreshWithdrawOrder(adminToken, true);
    if (!prepared2) {
        assertCase({ caseName, scenario, expected, actual: '第2个测试账号前置链路失败，无法继续', passed: null });
        return;
    }
    if (!prepared2.submitOk) {
        assertCase({
            caseName, scenario, expected,
            actual: `第2个测试账号提现申请失败: msgCode=${prepared2.res && prepared2.res.msgCode} msg=${prepared2.res && prepared2.res.msg}`,
            memberId: prepared2.member.account,
            passed: null,
        });
        return;
    }
    if (!prepared2.orderNo) {
        assertCase({ caseName, scenario, expected, actual: '第2个测试账号订单提交成功但反查不到orderNo，无法继续', memberId: prepared2.member.account, passed: null });
        return;
    }

    const orderNo1 = prepared1.orderNo;
    const orderNo2 = prepared2.orderNo;
    const batchStartTime = Date.now();

    const batchRes = submitArtificialBatchHandleWithdrawOrderRaw(adminToken, [orderNo1, orderNo2], OPERATION_TYPE, true);
    const msgText = (batchRes && batchRes.msg) || '';
    const hintMatched = msgText.includes(EXPECTED_HINT);

    // 情形一(2027-01-01实测确认)：提交接口直接在受理层面整体拒绝，命中这就是预期行为本身
    if (batchRes && batchRes.msgCode === ALL_TEST_ACCOUNT_BATCH_BLOCKED_MSG_CODE) {
        assertCase({
            caseName, scenario, expected,
            actual: `提交接口在受理层面直接整体拒绝: msgCode=${batchRes.msgCode} msg="${msgText}"；订单=${orderNo1},${orderNo2}；提示文案${hintMatched ? '命中' : '未命中'}预期"${EXPECTED_HINT}"`,
            memberId: `${prepared1.member.account}+${prepared2.member.account}`,
            passed: true,
        });
        return;
    }

    const batchSubmitOk = batchRes && batchRes.msgCode === 0;
    if (!batchSubmitOk) {
        assertCase({
            caseName, scenario, expected,
            actual: `批量回调接口调用失败(非预期的${ALL_TEST_ACCOUNT_BATCH_BLOCKED_MSG_CODE}整体拒绝，也非0受理成功): msgCode=${batchRes && batchRes.msgCode} msg=${batchRes && batchRes.msg}；订单=${orderNo1},${orderNo2}`,
            memberId: `${prepared1.member.account}+${prepared2.member.account}`,
            passed: null,
        });
        return;
    }

    // 情形二：接口受理成功(msgCode=0)但不处理——退回去查日志确认没有新增处理记录
    let record1 = null;
    let record2 = null;
    for (let i = 0; i < 4; i++) {
        sleep(3);
        const logRes = getArtificialBatchHandleLogRaw(adminToken, batchStartTime - 2000, Date.now() + 5000, 1, 50, true);
        const list = (logRes && logRes.data && logRes.data.list) || [];
        record1 = record1 || list.find((r) => r.orderNo === orderNo1 && r.createTime >= batchStartTime);
        record2 = record2 || list.find((r) => r.orderNo === orderNo2 && r.createTime >= batchStartTime);
    }

    const noneProcessed = !record1 && !record2;

    assertCase({
        caseName, scenario, expected,
        actual: `订单1=${orderNo1}(${record1 ? `⚠️意外出现在log里,operationResult=${record1.operationResult}` : '未出现在log里,符合"不处理"预期'})；订单2=${orderNo2}(${record2 ? `⚠️意外出现在log里,operationResult=${record2.operationResult}` : '未出现在log里,符合"不处理"预期'})；批量回调提交响应: msgCode=${batchRes.msgCode} msg="${msgText}"；提示文案${hintMatched ? '命中' : '未命中'}预期"${EXPECTED_HINT}"(仅供参考)`,
        memberId: `${prepared1.member.account}+${prepared2.member.account}`,
        passed: noneProcessed,
    });
}
