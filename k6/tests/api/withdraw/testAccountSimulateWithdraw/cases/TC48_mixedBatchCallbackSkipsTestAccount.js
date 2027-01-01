/**
 * TC48 —— 混合批量回调
 *
 * 对应 TESTCASES.md 分组八 TC48（对应验收标准16；TESTCASES.md"开放问题"第3条）。
 *
 * 场景：批量手工回调操作里混入1笔测试账号订单 + N笔真实订单。
 * 预期：跳过测试账号那笔，其余真实订单照常处理成功。
 *
 * ⚠️ 占位/待对接：TESTCASES.md"开放问题"第3条明确写着"'批量手工回调'对应的具体
 * 接口路径/参数结构是什么(需求稿只提到业务动作名，没给接口名，跟
 * /api/Withdraw/WithdrawApply这类明确给出路径的不一样)？"——2026-12-31接口搜索
 * 子代理没有在代码库里找到任何"批量"版本的提现回调/确认接口(已知的
 * ArtificialConfirmWithdrawOrder/CancelWithdrawOrder均是单笔orderNo参数，没有发现
 * 接受订单号数组的批量版本)。不编造批量接口的参数结构。
 *
 * 真正要验证这条用例，至少需要开发确认：①批量回调接口路径；②它的请求体是否为
 * orderNo数组，还是别的批量标识方式；③"跳过测试账号那笔"的判定在接口返回里如何
 * 体现(是整体失败、还是逐笔返回成功/跳过状态)。这些在需求稿里都没有给出。
 *
 * 运行：
 *   k6 run -e TENANT_ID=3004 cases/TC48_mixedBatchCallbackSkipsTestAccount.js
 */
import { assertCase } from '../../../../../libs/testAssert.js';
import { loginMerchantAdmin, submitFreshWithdrawOrder, ACCOUNT_TYPE_BLOCKED_MSG_CODE } from '../testAccountWithdrawHelpers.js';

export const options = {
    scenarios: {
        default: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' },
    },
};

const caseName = 'TC48-混合批量回调跳过测试账号';
const scenario = '批量手工回调操作里混入1笔测试账号订单 + N笔真实订单';
const expected = '跳过测试账号那笔，其余真实订单照常处理成功';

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

    // TODO: 批量手工回调接口路径/参数结构未知，见文件头注释(TESTCASES.md开放问题第3条)。
    assertCase({
        caseName, scenario, expected,
        actual: `提现金额=${amount}；订单号=${orderNo || '反查不到'}；测试账号订单已提交，但"批量手工回调"对应的接口路径/参数结构未知(TESTCASES.md开放问题第3条，2026-12-31接口搜索未找到批量版本的回调/确认接口)，还需要另外准备N笔真实订单一起混合提交，暂时无法执行真实验证，需要开发对接后补充`,
        memberId: member.account,
        passed: null,
    });
}
