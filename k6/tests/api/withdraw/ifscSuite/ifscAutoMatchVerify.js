/**
 * 印度银行卡绑定 IFSC 自动校验规则验证
 *
 * 需求背景（2026-11-27，经多轮真实抓包反复校正确认的规则；2026-11-28 再次
 * 更正——见下方"2026-11-28 更正"说明）：
 *   会员提交银行卡绑定时填的 ifscCode，后端会用其前4位银行代码去查
 *   "商户自己的"银行字典（/api/Bankdictionary/GetPageList）里名称匹配的记录：
 *     - 完全没命中 → 按前端/会员提交的值原样保存，不做任何自动纠正。
 *     - 命中（不管是唯一命中还是命中多条）且该银行启用(state=1) → 不管
 *       前端/会员提交了什么 bankCode，强制用字典记录的银行名覆盖保存
 *       （防篡改/自动纠正）。命中几条不影响这条规则——哪怕命中多条（同一
 *       IFSC前4位可能被多家印度合作社银行/农村银行borrow），只要银行本身
 *       是启用状态，照样纠正。
 *     - 命中但该银行被禁用(state=0) → 按提交值原样保存，不纠正（唯一命中
 *       的情况见TC4；暂未遇到过"多条命中但全部禁用"的真实数据，未单独测）。
 *
 * 2026-11-28 更正：TC3最初（2026-11-27）把"命中多条仍被纠正"当成一个后端
 * 实现缺陷来验证，预期是"应该按提交值原样保存"——这是对需求的误解（以为
 * "唯一/多条/无命中"是三个互斥分支）。用户确认实际业务规则是：只要IFSC
 * 能匹配上字典（不管命中1条还是多条），银行本身状态正常就应该纠正——
 * "命中多条"从来不是一个需要单独豁免的例外。TC3已改成按更正后的规则验证
 * （命中多条+银行启用 → 应该被纠正），之前写的"根因排查"分析和据此整理的
 * 反馈文案都已过时，不代表真实缺陷，不要再据此反馈给后端。
 *
 * 这套规则有3个入口会真正触发：
 *   1) 会员前台首次绑卡 /api/Withdraw/AddUserWithdrawWallet
 *   2) 后台直接编辑 /api/Users/UpdateUserWallet（本脚本新增验证点，之前
 *      从未测过是否也套用同一规则——实测会）
 *   3) 会员自助工单「修改IFSC自动化」/api/WorkOrder/Submit
 *      formId=200010, workOrderTypeId=11——2026-11-27 多次复测，提交始终
 *      返回成功，但ifscCode是否真正持久化**不稳定**：固定sleep(2)秒回查，
 *      4次里2次未生效、1次生效、另1次（见下方TC8）在和UpdateUserWallet
 *      并发时也观察到工单侧没有生效。像是工单提交触发的是异步处理，生效
 *      时机不固定，不是"完全没做"也不是"立即同步生效"。见 TC5，已改成
 *      轮询多次（最多等12秒）再判断，比固定sleep一次更接近真实情况。
 * 另外还验证会员工单「修改银行名称自动化」formId=200405, workOrderTypeId=12
 * 与本规则冲突时的"静默纠正"现象——用户反复强调的"工单冲突"场景：如果会员
 * 提交工单把银行名从X手动改成Y，但卡的IFSC明确对应银行X，规则重新计算后
 * 是否会把银行名又打回X。
 *
 * 2026-11-27 TC5确认后端已实现后，补上用户要求的 TC8：工单改IFSC(入口3) 和
 * 后台 UpdateUserWallet(入口2) 几乎同时对同一张钱包提交不同的IFSC，验证
 * 最终以哪个为准、有没有竞态导致 bankName/ifscCode 数据不一致（比如ifscCode
 * 来自A请求但bankName来自B请求的半套写入）。k6单VU下用 http.batch 手工构造
 * 两个已签名请求同时发出，模拟真正并发（不能用现成的 signAndPost/tenantRequest
 * 封装，它们是同步阻塞的，会变成顺序请求而不是并发）。
 *
 * 测试矩阵（TC1-TC5有明确预设对错；TC6/TC7/TC8 是探索性发现点，只如实记录
 * 现象，不预设对错，参照 walletUniquenessVerify.js 的风格）：
 *   TC1  唯一命中且启用       → 应强制纠正为字典银行名（忽略提交的bankCode）
 *   TC1b 前缀有效但支行不存在 → 探索性，不预设对错：验证能否绑定成功，以及
 *        绑定成功时是否仍然按前缀强制纠正（说明系统只校验前4位，不要求完整
 *        IFSC是真实存在的支行）
 *   TC2 IFSC前缀完全无命中   → 应按提交的bankCode原样保存
 *   TC3 IFSC前缀命中多条且银行启用 → 应强制纠正为字典银行名（和TC1同一条
 *       规则，只是命中条数不同——验证"命中几条"不影响是否纠正这个结论，
 *       2026-11-28更正：之前误以为这条应该原样保存）
 *   TC4 唯一命中但银行被禁用 → 应按提交的bankCode原样保存（测完恢复银行状态）
 *   TC5 工单改IFSC(typeId=11) 2x2矩阵：(真实/虚假IFSC)×(命中/不命中字典)
 *       4个子用例a/b/c/d，复用TC1绑定好的会员+钱包连续提交（2026-11-28用户
 *       要求补充，之前只测了真实+命中这一种组合）。c)虚假IFSC+命中前4位
 *       结论：也会被纠正，和TC1b/TC1一致（2026-11-28曾误判c)不会被纠正，
 *       根因是lib/bankDictionaryApi.js的findFakeIfscForPrefix()构造出来的
 *       "虚假IFSC"本身格式就不合法——已修复，见下方TC5函数内注释）
 *   TC6 后台 UpdateUserWallet 2x2矩阵，结构同TC5，但UpdateUserWallet会显式
 *       提交bankCode，所以"不命中"时的预期是bankName=提交的bankCode对应
 *       银行名（不是"维持原值"）——承接TC5跑完的会员+钱包继续改，同样不
 *       新注册会员。c)同样也会被纠正，结论和TC5c一致
 *   TC7 工单改银行名(typeId=12) 与本规则冲突时是否出现"静默纠正打回原银行"
 *   TC8 工单改IFSC 与 后台UpdateUserWallet改IFSC 并发操作同一钱包（无预设
 *       对错，如实记录最终谁生效/是否出现不一致）
 *
 * 唯一/多条/无命中的判定不能硬编码猜测（SBIN 常被误认为"唯一"，但
 * 2026-11-27 实测商户3004字典里 "STATE BANK OF INDIA" 真实存在2条记录，属于
 * "多条命中"）——必须每次运行时现查字典、动态分类，见 lib/bankDictionaryApi.js
 * 的 classifyPrefixes()。
 *
 * 用户明确要求：测试用的IFSC必须用 Razorpay 公开查询接口
 * （https://ifsc.razorpay.com/<CODE>）校验真实性，不能凭空编造分行号去跑
 * "应该匹配成功"的用例；"应该匹配不到/无关"的用例则可以、也应该故意用
 * Razorpay确认"不存在"的分行号。见 lib/bankDictionaryApi.js 的 checkIfscReal /
 * findRealIfscForPrefix / findFakeIfscForPrefix（已内置2026-11-27用户截图
 * 实锤确认过的真实样例 KKBK0000268 / 不存在样例 KKBK0000266）。
 *
 * 每个会员账号都是现场 phoneRegister 注册的全新账号（见 lib/ifscCommon.js
 * 的 registerFreshMember），不依赖任何预先采集的账号池，保证测试独立、
 * 可重复运行、不受历史测试数据污染。
 *
 * 2026-11-28 用户要求明确"一个会员一个用例"的约束 + 报告需要能按会员维度
 * 追溯：TC1/TC1b/TC2/TC3/TC4/TC7/TC8 每条用例内部都各自独立调用一次
 * registerFreshMember，严格保证一条用例只用一个全新会员，不会跨用例复用
 * 同一个会员账号。结果汇总（lib/ifscCommon.js 的 createResultRecorder）
 * 现在每条记录都带上实际使用的会员手机号，summarize() 打印的汇总行格式
 * 固定为「用例名 | 会员=手机号 | 结果(✅/❌/📋) | 说明（不符合预期时这里
 * 就是原因：期望值vs实际值的对比）」。少数用例因为依赖的前置TC没跑通，
 * 或者还没走到注册会员那一步就提前return（比如字典里找不到满足条件的
 * 前缀），这几条汇总里"会员"会显示"无"，是正常现象，不代表漏传。
 *
 * 2026-11-28 补充例外：TC5(工单改IFSC)的a/b/c/d 和 TC6(后台UpdateUserWallet)
 * 的a/b/c/d 这8个子用例是刻意的例外——不新注册会员，而是复用TC1已经绑定
 * 成功的会员+钱包（TC5四步连续提交完后把最终钱包状态交给TC6接着改），
 * 因为这8个子用例共同的前置条件就是"已经绑定过银行卡的会员"，没必要为
 * 每个组合重复注册+重复发验证码。所以汇总里会看到TC1/TC5a~d/TC6a~d这
 * 9行的"会员"手机号完全相同——这是设计如此，不是漏传或bug。
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 ifscAutoMatchVerify.js
 */
import http from 'k6/http';
import { sleep, check } from 'k6';
import { tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { getTenantBaseUrl, buildBaseHeaders, signPayload } from '../../../../libs/http/primitives.js';
import { addFrontBankCardRaw, getFrontRealName } from '../addWalletApi.js';
import { randomDigits } from '../../../../libs/common/random.js';
import { SignatureUtil } from '../../../../libs/utils/signature.js';
import { getTimeRandom } from '../../../utils/utils.js';
import {
    getBankDictionaryList, classifyPrefixes, setBankState, buildIfsc, UNKNOWN_IFSC_PREFIX,
    checkIfscReal, findRealIfscForPrefix, findFakeIfscForPrefix
} from './lib/bankDictionaryApi.js';
import {
    NEUTRAL_BANK_CODE, setupAdminAndEnv, registerFreshMember, getUserId,
    getUserWithdrawWallets, fetchFormFieldList, buildFieldsByTypeCode, createResultRecorder
} from './lib/ifscCommon.js';
import { signAndPost } from '../../activity/workOrderSuite/lib/submitHelper.js';
import { sendToGetVerCode } from '../../login/SendVerifiyCode.test.js';
import { reportTestCase } from '../../../../libs/testcaseMarker.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'IfscAutoMatchVerify';
const tenantId = __ENV.TENANT_ID || '3004';

// ============================================================
// TC1 唯一命中且启用 → 应强制纠正为字典银行名
// ============================================================
function runTC1(adminToken, adminData, classification, rec) {
    const tag = 'TC1';
    console.log(`\n========== [${tag}] 唯一命中且启用 → 应强制纠正为字典银行名 ==========`);
    const uniqueEntries = Object.entries(classification.unique).filter(([, bankRec]) => bankRec.state === 1);
    if (uniqueEntries.length === 0) {
        console.warn(`[${tag}] ⏭️ 字典里没有找到"唯一命中且启用"的前缀，跳过`);
        rec(tag, null, '无可用的唯一命中且启用的前缀');
        return null;
    }
    const [prefix, bankRecord] = uniqueEntries[0];
    const expectedBankName = bankRecord.name;
    console.log(`[${tag}] 选用前缀=${prefix} → 唯一命中银行="${expectedBankName}"(code=${bankRecord.code}, state=${bankRecord.state})`);

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, false, '注册会员失败'); return null; }

    const verifiedIfsc = findRealIfscForPrefix(prefix);
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    console.log(`[${tag}] 使用IFSC=${ifsc}（${verifiedIfsc ? 'Razorpay确认真实存在' : '⚠️未能确认真实性，格式合法但是随机分行码'}）`);
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { rec(tag, false, `绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return null; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: 提交bankCode=${NEUTRAL_BANK_CODE}+IFSC前缀${prefix}后，bankName应被强制纠正为"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const tc1Detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    rec(tag, pass, tc1Detail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `唯一命中且启用(前缀${prefix})`,
        expected: `应强制纠正bankName为字典银行名"${expectedBankName}"`,
        actual: tc1Detail,
        memberId: member.phone,
        passed: pass
    });

    if (!pass || !wallet) return null;
    return { prefix, bankRecord, expectedBankName, verifiedIfsc: verifiedIfsc || ifsc, member, wallet };
}

// ============================================================
// TC1b（探索性，不预设对错）前缀有效但Razorpay确认支行不存在 → 能否绑定成功，
// 以及绑定成功时是否仍按前缀强制纠正
// ============================================================
function runTC1b(adminToken, adminData, tc1Result, rec) {
    const tag = 'TC1b';
    console.log(`\n========== [${tag}](探索性) 前缀有效但支行不存在 → 能否绑定？是否仍强制纠正？ ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的前缀，TC1未成功，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功');
        return;
    }
    const { prefix, expectedBankName } = tc1Result;
    const fakeIfsc = findFakeIfscForPrefix(prefix);
    const realCheck = checkIfscReal(fakeIfsc);
    console.log(`[${tag}] 使用IFSC=${fakeIfsc}，Razorpay校验结果: ${realCheck.exists ? '⚠️意外存在' : '确认不存在(Not Found)'}`);

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, null, '注册会员失败'); return; }
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, fakeIfsc);
    if (!bindRes.ok) {
        rec(tag, null, `前缀${prefix}+不存在的支行 → 绑定被拒绝: ${JSON.stringify(bindRes)}`, member.phone);
        return;
    }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const corrected = actualBankName === expectedBankName;
    const tc1bDetail = `前缀${prefix}+不存在的支行(${fakeIfsc}) → 绑定成功，实际bankName="${actualBankName}"；` +
        (corrected ? '📋现象=仍被强制纠正（系统只校验前4位，不要求完整IFSC是真实支行）'
            : '📋现象=未被纠正（按提交值保存，说明系统对"支行是否真实存在"这一维度也有影响）');
    rec(tag, null, tc1bDetail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `前缀有效但支行不存在(前缀${prefix})`,
        expected: '探索性验证，无预设对错：观察系统是否只校验前4位',
        actual: tc1bDetail,
        memberId: member.phone,
        passed: null
    });
}

// ============================================================
// TC2 IFSC前缀完全无命中 → 应按提交的bankCode原样保存
// ============================================================
function runTC2(adminToken, adminData, classification, dictList, rec) {
    const tag = 'TC2';
    console.log(`\n========== [${tag}] 完全无命中 → 应按提交值原样保存 ==========`);
    const prefix = classification.none.length > 0 ? classification.none[0] : UNKNOWN_IFSC_PREFIX;
    console.log(`[${tag}] 选用前缀=${prefix}（字典里判定为完全无命中）`);

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, false, '注册会员失败'); return; }

    const ifsc = buildIfsc(prefix);
    const realCheck = checkIfscReal(ifsc);
    console.log(`[${tag}] 使用IFSC=${ifsc}，Razorpay校验结果: ${realCheck.exists ? '⚠️意外存在(' + realCheck.bank + ')' : '确认不存在(Not Found)，和"字典里无命中"是两个独立维度，这里只是顺带确认它也不是真实支行'}`);
    const submittedBankRecord = dictList.find((r) => r.code === NEUTRAL_BANK_CODE);
    const expectedBankName = submittedBankRecord ? submittedBankRecord.name : null;
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { rec(tag, false, `绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: IFSC前缀${prefix}完全无命中时，bankName应保持为提交的bankCode对应银行"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const tc2Detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC前缀=${prefix}(无命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    rec(tag, pass, tc2Detail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `IFSC前缀完全无命中(前缀${prefix})`,
        expected: `应按提交bankCode原样保存，bankName="${expectedBankName}"`,
        actual: tc2Detail,
        memberId: member.phone,
        passed: pass
    });
}

// ============================================================
// TC3 IFSC前缀命中多条且银行启用 → 应强制纠正为字典银行名
//
// 2026-11-28 更正（之前的版本把这条测反了）：
//   2026-11-27最初以为"命中多条仍被纠正"是bug，预期应该"按提交值原样
//   保存"——当时还专门做了对照实验（禁用SBIN对应的2条记录后bankName确实
//   变成不纠正，恢复后又变回纠正），证明了后端是"命中数>=1就纠正"的
//   二分类逻辑，但误把这个结论当成"缺陷"来报。用户确认实际业务规则本来
//   就是这样：只要IFSC能匹配上字典（不管命中1条还是多条），银行本身状态
//   正常就应该纠正，"命中多条"根本不是一个需要豁免的例外。之前那版的
//   "根因排查"注释和据此整理的反馈文案已经过时，不代表真实缺陷。
//   本TC现在按更正后的预期验证：命中多条+银行启用 → 也应该被纠正，
//   跟TC1（唯一命中+启用）走的是完全同一条规则，只是命中条数不同——
//   用来确认"命中几条"确实不影响是否纠正这个结论。
// ============================================================
function runTC3(adminToken, adminData, classification, rec) {
    const tag = 'TC3';
    console.log(`\n========== [${tag}] 命中多条且银行启用 → 应强制纠正为字典银行名 ==========`);
    const multiEntries = Object.entries(classification.multi).filter(([, bankRecords]) => bankRecords.some((r) => r.state === 1));
    if (multiEntries.length === 0) {
        console.warn(`[${tag}] ⏭️ 字典里没有找到"命中多条且至少一条启用"的前缀，跳过`);
        rec(tag, null, '无可用的多条命中且启用的前缀');
        return;
    }
    const [prefix, bankRecords] = multiEntries[0];
    const enabledRecord = bankRecords.find((r) => r.state === 1) || bankRecords[0];
    const expectedBankName = enabledRecord.name;
    console.log(`[${tag}] 选用前缀=${prefix}（命中${bankRecords.length}条: ${bankRecords.map((r) => r.code).join(',')}） → 期望纠正为"${expectedBankName}"`);

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, false, '注册会员失败'); return; }

    const verifiedIfsc = findRealIfscForPrefix(prefix);
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    console.log(`[${tag}] 使用IFSC=${ifsc}（${verifiedIfsc ? 'Razorpay确认真实存在' : '⚠️未能确认真实性，格式合法但是随机分行码'}）`);
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { rec(tag, false, `绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: 提交bankCode=${NEUTRAL_BANK_CODE}+IFSC前缀${prefix}(命中多条)后，bankName应被强制纠正为"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const tc3Detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}，多条命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    rec(tag, pass, tc3Detail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `IFSC前缀命中多条且银行启用(前缀${prefix})`,
        expected: `应强制纠正bankName为字典银行名"${expectedBankName}"（命中几条不影响）`,
        actual: tc3Detail,
        memberId: member.phone,
        passed: pass
    });
}

// ============================================================
// TC4 唯一命中但银行被禁用 → 应按提交值原样保存（测完恢复银行状态）
// ============================================================
function runTC4(adminToken, adminData, tc1Result, rec) {
    const tag = 'TC4';
    console.log(`\n========== [${tag}] 唯一命中但该银行被禁用 → 应按提交值原样保存 ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，TC1未成功，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功');
        return;
    }
    const { prefix, bankRecord, verifiedIfsc } = tc1Result;
    console.log(`[${tag}] 临时禁用银行 code=${bankRecord.code}("${bankRecord.name}")`);
    const disableOk = setBankState(adminToken, bankRecord.code, 0, true);
    if (!disableOk) { rec(tag, false, '禁用银行失败，中止本TC'); return; }
    sleep(2);

    let pass = null;
    let detail = '';
    let memberPhone = null;
    try {
        const member = registerFreshMember(adminData, tag);
        if (!member) {
            pass = false; detail = '注册会员失败';
        } else {
            memberPhone = member.phone;
            const ifsc = verifiedIfsc || buildIfsc(prefix);
            const cardNo = randomDigits(18, true);
            const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
            if (!bindRes.ok) {
                pass = false; detail = `绑卡失败: ${JSON.stringify(bindRes)}`;
            } else {
                sleep(2);
                const wallets = getUserWithdrawWallets(member.token);
                const wallet = wallets.find((w) => w.accountNo === cardNo);
                const actualBankName = wallet && wallet.bankName;
                pass = check(null, {
                    [`${tag}: 银行已禁用后，IFSC前缀${prefix}不应再被强制纠正为已禁用银行"${bankRecord.name}"`]: () => actualBankName !== bankRecord.name
                });
                detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC前缀=${prefix}(对应银行已禁用) → 实际bankName="${actualBankName}"（不应是已禁用的"${bankRecord.name}"）`;
            }
        }
    } finally {
        console.log(`[${tag}] 恢复银行 code=${bankRecord.code} 为启用状态(state=1)，避免影响其他测试`);
        setBankState(adminToken, bankRecord.code, 1, true);
    }
    rec(tag, pass, detail, memberPhone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `唯一命中但该银行被禁用(前缀${tc1Result ? tc1Result.prefix : '?'})`,
        expected: '应按提交bankCode原样保存，不应纠正为已禁用的银行',
        actual: detail,
        memberId: memberPhone,
        passed: pass
    });
}

// ============================================================
// TC5 工单改IFSC(typeId=11, formId=200010) 2x2矩阵验证：
// (真实存在的IFSC / 虚假编造的IFSC) × (命中字典前4位 / 不命中)
//
// 2026-11-28 用户要求补充：工单的IFSC字段可以自由填任意值，"是否纠正
// bankName"只取决于"前4位是否命中字典"，跟"后6位分行号是否真的存在
// (Razorpay能否查到)"是两个独立维度——之前（2026-11-27）只测了"真实+
// 命中"这一种组合，覆盖不够，这4种组合都要测：
//   a) 真实IFSC + 命中       → 应强制纠正为字典银行名
//   b) 真实IFSC + 不命中     → 不应纠正，提交应该成功
//   c) 虚假IFSC + 命中前4位  → 也应强制纠正（命中判断只看前4位，不关心
//      后6位分行号是否真实存在——呼应TC1b已经验证过的同一个结论）
//   d) 虚假IFSC + 不命中     → 不应纠正，且不应因为是编造的分行号就被
//      拒绝（格式合法就该放行，"真实性"只影响命中判断，不影响提交本身）
//
// 2026-11-28 曾经误报过"c)在工单入口上不会被纠正、跟前台不一致"这个结论
// （两次重跑复现，看起来证据很扎实），后来发现是测试代码自己的bug：
// lib/bankDictionaryApi.js 的 findFakeIfscForPrefix() 构造"虚假IFSC"时写成
// `${prefix}9ZZZZZ`——第5位是'9'不是IFSC规定固定的'0'，而且总长度只有10位
// （少了1位分行码），根本不是"格式合法但分行不存在"的值，是"格式本身
// 就不合法"的值。用户看代码时直接指出了这个问题。修复成 `${prefix}0ZZZZZZ`
// （第5位固定'0'，总长11位，分行码部分仍是编的、Razorpay查不到）后重跑，
// c) 和 a) 一样会被纠正——跟TC1b、TC1结论一致，工单入口和前台入口在这一点
// 上没有不一致。之前那版"入口不一致"的发现和相关注释是错的，已撤回。
//
// 工单表单（formId=200010）只有 IFSC 字段，没有 bankCode 字段——跟前台
// 绑卡/后台UpdateUserWallet不一样，"不命中"时没有"提交的bankCode"可以
// 作为落点，预期是bankName维持这次提交之前的值不变（TC6后台入口的"不
// 命中"预期不同，因为UpdateUserWallet会显式提交bankCode，见TC6注释）。
//
// 复用TC1已经绑定成功的会员+钱包做起点，不新注册会员——这4个子用例
// 共同的前置条件就是"已经绑定过银行卡的会员"，没必要为每个组合重复
// 注册+重复绑卡+重复发验证码，在同一个钱包上连续提交a→b→c→d即可（用户
// 明确要求"工单/后台改钱包类用例放最后执行，复用前面的账号"）。
// ============================================================
function runTC5(adminToken, adminData, tc1Result, classification, rec) {
    const tag = 'TC5';
    console.log(`\n========== [${tag}] 工单改IFSC 2x2矩阵：真实/虚假 × 命中/不命中 ==========`);
    if (!tc1Result || !tc1Result.member || !tc1Result.wallet) {
        console.warn(`[${tag}] ⏭️ 依赖TC1绑定好的会员+钱包，TC1未成功，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功（没有可复用的已绑定会员+钱包）');
        return null;
    }
    const { member } = tc1Result;
    let currentWallet = tc1Result.wallet;

    const fields = fetchFormFieldList(200010, member.token);
    if (fields.length === 0) {
        rec(tag, null, 'GetFormFieldList(200010) 返回为空，跳过', member.phone);
        return { member, wallet: currentWallet };
    }

    const uniqueEnabled = Object.entries(classification.unique).filter(([, r]) => r.state === 1);
    const pickUnique = (idx) => (uniqueEnabled.length > 0 ? uniqueEnabled[idx % uniqueEnabled.length] : null);
    const noHitPrefix = classification.none.length > 0 ? classification.none[0] : null;

    const submitOnce = (subTag, newIfsc, label, expectCorrected, correctedBankName) => {
        const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
        if (!verifyCode) { rec(subTag, null, '获取验证码失败，跳过', member.phone); return; }
        const beforeBankName = currentWallet.bankName;
        const formFields = buildFieldsByTypeCode(fields, {
            BankAccountNumber: `${currentWallet.walletId}|${currentWallet.accountNo}`,
            IFSC: newIfsc,
            PhoneEmailCaptcha: verifyCode
        });
        const submitRes = signAndPost({ formId: 200010, workOrderTypeId: 11, formFields }, '/api/WorkOrder/Submit', true, member.token, subTag);
        if (!submitRes || submitRes.code !== 0) { rec(subTag, false, `工单提交失败: ${JSON.stringify(submitRes)}`, member.phone); return; }

        const expectedBankName = expectCorrected ? correctedBankName : beforeBankName;
        // 轮询等待"ifscCode"和"bankName"两个字段都达到期望值才算settled，不是只
        // 等ifscCode更新就提前判定——如果bankName纠正是比ifscCode写入更慢的单独
        // 异步步骤，只等ifscCode会提前把"还没纠正完"误判成"不会纠正"
        const maxAttempts = 6;
        let walletAfter = null;
        let settled = false;
        for (let i = 0; i < maxAttempts; i++) {
            sleep(2);
            const wallets = getUserWithdrawWallets(member.token);
            walletAfter = wallets.find((w) => w.walletId === currentWallet.walletId);
            if (walletAfter && walletAfter.ifscCode === newIfsc && walletAfter.bankName === expectedBankName) { settled = true; break; }
        }
        const actualIfsc = walletAfter && walletAfter.ifscCode;
        const actualBankName = walletAfter && walletAfter.bankName;
        const pass = check(null, {
            [`${subTag}: ${label}`]: () => actualIfsc === newIfsc && actualBankName === expectedBankName
        });
        const tc5Detail = `${label} → 提交IFSC=${newIfsc} → ifscCode="${actualIfsc}" bankName="${actualBankName}"（期望ifscCode="${newIfsc}" bankName="${expectedBankName}"，提交前bankName="${beforeBankName}"）；轮询最多${maxAttempts}次(每次2秒)${settled ? '内达到期望值' : '后仍未达到期望值'}`;
        rec(subTag, pass, tc5Detail, member.phone);
        reportTestCase({
            caseName: `IFSC自动校验-${subTag}`,
            scenario: `工单改IFSC(入口3)：${label}`,
            expected: `ifscCode应为"${newIfsc}"，bankName应为"${expectedBankName}"`,
            actual: tc5Detail,
            memberId: member.phone,
            passed: pass
        });
        if (walletAfter) currentWallet = walletAfter;
        sleep(1);
    };

    // a) 真实IFSC + 命中 → 应纠正
    const entryA = pickUnique(1);
    if (entryA) {
        const [prefixA, bankA] = entryA;
        const ifscA = findRealIfscForPrefix(prefixA) || buildIfsc(prefixA);
        submitOnce(`${tag}a`, ifscA, `真实IFSC+命中(${prefixA})应纠正为"${bankA.name}"`, true, bankA.name);
    } else {
        rec(`${tag}a`, null, '无可用的唯一命中且启用前缀', member.phone);
    }

    // b) 真实IFSC + 不命中 → 不应纠正，bankName维持提交前的值
    if (noHitPrefix) {
        const ifscB = findRealIfscForPrefix(noHitPrefix);
        if (ifscB) {
            submitOnce(`${tag}b`, ifscB, `真实IFSC+不命中(${noHitPrefix})不应纠正`, false, null);
        } else {
            rec(`${tag}b`, null, `前缀${noHitPrefix}在Razorpay上没查到可用的真实IFSC，跳过`, member.phone);
        }
    } else {
        rec(`${tag}b`, null, '字典里没有完全无命中的前缀，跳过', member.phone);
    }

    // c) 虚假IFSC + 命中前4位 → 也应纠正（验证"分行是否真实存在"不影响命中判断）
    const entryC = pickUnique(2);
    if (entryC) {
        const [prefixC, bankC] = entryC;
        const fakeIfscC = findFakeIfscForPrefix(prefixC);
        submitOnce(`${tag}c`, fakeIfscC, `虚假IFSC+命中前4位(${prefixC})也应纠正为"${bankC.name}"`, true, bankC.name);
    } else {
        rec(`${tag}c`, null, '无可用的唯一命中且启用前缀', member.phone);
    }

    // d) 虚假IFSC + 不命中 → 不应纠正，且不应因为是编造的分行号被拒绝
    const fakeIfscD = buildIfsc(UNKNOWN_IFSC_PREFIX);
    submitOnce(`${tag}d`, fakeIfscD, `虚假IFSC+不命中(${UNKNOWN_IFSC_PREFIX})不应纠正，提交应成功`, false, null);

    return { member, wallet: currentWallet };
}

// ============================================================
// TC6 后台 UpdateUserWallet 2x2矩阵验证：(真实/虚假IFSC) × (命中/不命中)
//
// 2026-11-28 用户要求补充，结构和TC5相同，但有一个关键差异：
// UpdateUserWallet会显式提交bankCode字段，所以"不命中"时的预期不是
// "维持改之前的值"，而是"纠正成提交的bankCode对应的银行名"——这跟
// TC2(前台首次绑卡的"无命中"场景)走的是同一条规则，只是换了个入口。
//   a) 真实IFSC + 命中       → 应纠正为字典银行名(忽略提交的bankCode)
//   b) 真实IFSC + 不命中     → bankName应等于提交的bankCode对应银行名
//   c) 虚假IFSC + 命中前4位  → 也应纠正为字典银行名
//   d) 虚假IFSC + 不命中     → bankName应等于提交的bankCode对应银行名，
//      且修改应该成功（不应因为分行号是编造的就被后台拒绝）
//
// 2026-11-28 曾经误报过c)在这个入口上也不会被纠正（跟TC5c结论一样），
// 根因和TC5c完全一样：findFakeIfscForPrefix()构造的"虚假IFSC"格式本身
// 不合法（第5位写成'9'而不是固定的'0'，总长度还少了1位）——用户看代码
// 时直接指出来的。修复后重跑，c) 和 a) 一样会被正确纠正——工单改IFSC和
// 后台UpdateUserWallet这两个入口在这一点上没有不一致，之前那版发现已撤回。
//
// 承接TC5跑完之后留下的会员+钱包继续改（同一个"已绑定银行卡的用户"），
// 不再重新注册——用户明确要求"工单和后台系统更改的用例放最后执行，
// 复用前面的账号"，TC5/TC6这8个子用例共用同一个会员。
// ============================================================
function runTC6(adminToken, adminData, tc5Result, classification, dictList, rec) {
    const tag = 'TC6';
    console.log(`\n========== [${tag}] 后台 UpdateUserWallet 2x2矩阵：真实/虚假 × 命中/不命中 ==========`);
    if (!tc5Result || !tc5Result.member || !tc5Result.wallet) {
        console.warn(`[${tag}] ⏭️ 依赖TC5留下的会员+钱包，跳过`);
        rec(tag, null, '依赖TC5但没有可复用的会员+钱包');
        return;
    }
    const { member } = tc5Result;
    let currentWallet = tc5Result.wallet;
    const userId = getUserId(adminToken, member.phone);
    if (!userId) { rec(tag, null, '查不到userId', member.phone); return; }

    const uniqueEnabled = Object.entries(classification.unique).filter(([, r]) => r.state === 1);
    const pickUnique = (idx) => (uniqueEnabled.length > 0 ? uniqueEnabled[idx % uniqueEnabled.length] : null);
    const noHitPrefix = classification.none.length > 0 ? classification.none[0] : null;
    const neutralRecord = dictList.find((r) => r.code === NEUTRAL_BANK_CODE);
    const neutralBankName = neutralRecord ? neutralRecord.name : null;

    const submitOnce = (subTag, newIfsc, label, expectCorrected, correctedBankName) => {
        const updatePayload = {
            bankCode: NEUTRAL_BANK_CODE,
            cardNo: currentWallet.accountNo,
            mobileNo: randomDigits(10, true),
            ifscCode: newIfsc,
            realName: getFrontRealName(member.token) || 'Test User',
            networkType: 0,
            id: currentWallet.walletId,
            userId,
            walletType: 1
        };
        const updateRes = tenantRequest('/api/Users/UpdateUserWallet', updatePayload, { token: adminToken, isDesk: false, forceTenant: true });
        if (!updateRes || updateRes.msgCode !== 0) {
            rec(subTag, false, `UpdateUserWallet调用失败: ${JSON.stringify(updateRes)}`, member.phone);
            return;
        }
        const expectedBankName = expectCorrected ? correctedBankName : neutralBankName;
        // 轮询等待(不是单次sleep(2)就判定)——理由同TC5：避免"纠正"是比写入ifscCode
        // 更慢的单独异步步骤时被提前误判成"不会纠正"
        const maxAttempts = 6;
        let walletAfter = null;
        let settled = false;
        for (let i = 0; i < maxAttempts; i++) {
            sleep(2);
            const wallets = getUserWithdrawWallets(member.token);
            walletAfter = wallets.find((w) => w.walletId === currentWallet.walletId);
            if (walletAfter && walletAfter.ifscCode === newIfsc && walletAfter.bankName === expectedBankName) { settled = true; break; }
        }
        const actualIfsc = walletAfter && walletAfter.ifscCode;
        const actualBankName = walletAfter && walletAfter.bankName;
        const pass = check(null, {
            [`${subTag}: ${label}`]: () => actualIfsc === newIfsc && actualBankName === expectedBankName
        });
        const tc6Detail = `${label} → 提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${newIfsc} → ifscCode="${actualIfsc}" bankName="${actualBankName}"（期望bankName="${expectedBankName}"）；轮询最多${maxAttempts}次(每次2秒)${settled ? '内达到期望值' : '后仍未达到期望值'}`;
        rec(subTag, pass, tc6Detail, member.phone);
        reportTestCase({
            caseName: `IFSC自动校验-${subTag}`,
            scenario: `后台UpdateUserWallet(入口2)：${label}`,
            expected: `ifscCode应为"${newIfsc}"，bankName应为"${expectedBankName}"`,
            actual: tc6Detail,
            memberId: member.phone,
            passed: pass
        });
        if (walletAfter) currentWallet = walletAfter;
        sleep(1);
    };

    // a) 真实IFSC + 命中 → 应纠正为字典银行名
    const entryA = pickUnique(3);
    if (entryA) {
        const [prefixA, bankA] = entryA;
        const ifscA = findRealIfscForPrefix(prefixA) || buildIfsc(prefixA);
        submitOnce(`${tag}a`, ifscA, `真实IFSC+命中(${prefixA})应纠正为"${bankA.name}"`, true, bankA.name);
    } else {
        rec(`${tag}a`, null, '无可用的唯一命中且启用前缀', member.phone);
    }

    // b) 真实IFSC + 不命中 → bankName应等于提交的bankCode对应银行名
    if (noHitPrefix) {
        const ifscB = findRealIfscForPrefix(noHitPrefix);
        if (ifscB) {
            submitOnce(`${tag}b`, ifscB, `真实IFSC+不命中(${noHitPrefix})应保持为提交的bankCode对应银行"${neutralBankName}"`, false, null);
        } else {
            rec(`${tag}b`, null, `前缀${noHitPrefix}在Razorpay上没查到可用的真实IFSC，跳过`, member.phone);
        }
    } else {
        rec(`${tag}b`, null, '字典里没有完全无命中的前缀，跳过', member.phone);
    }

    // c) 虚假IFSC + 命中前4位 → 也应纠正为字典银行名
    const entryC = pickUnique(4);
    if (entryC) {
        const [prefixC, bankC] = entryC;
        const fakeIfscC = findFakeIfscForPrefix(prefixC);
        submitOnce(`${tag}c`, fakeIfscC, `虚假IFSC+命中前4位(${prefixC})也应纠正为"${bankC.name}"`, true, bankC.name);
    } else {
        rec(`${tag}c`, null, '无可用的唯一命中且启用前缀', member.phone);
    }

    // d) 虚假IFSC + 不命中 → bankName应等于提交的bankCode对应银行名，修改应成功
    const fakeIfscD = buildIfsc(UNKNOWN_IFSC_PREFIX);
    submitOnce(`${tag}d`, fakeIfscD, `虚假IFSC+不命中(${UNKNOWN_IFSC_PREFIX})应保持为提交的bankCode对应银行"${neutralBankName}"，修改应成功`, false, null);
}

// ============================================================
// TC7 工单改银行名(typeId=12, formId=200405) 与规则冲突 → 是否"静默纠正打回原银行"
// 2026-11-27 多次复测，固定sleep(2)后立即回查，这条的结果也不总是一样：有时
// 看到"静默纠正打回原银行X"，有时看到"工单生效、改成了Y"。结合TC5确认过的
// "工单处理疑似异步、生效时机不固定"这个结论，这条很可能也受同样的时序影响，
// 不是真正的"规则不稳定"，而是"查得早还是查得晚"决定了看到的是中间态还是
// 最终态。暂不像TC5那样改成轮询（范围留给下次专门针对这条深入时再做），这里
// 先如实记录"结果会变"这个现象，不预设对错。
// ============================================================
function runTC7(adminToken, adminData, tc1Result, dictList, rec) {
    const tag = 'TC7';
    console.log(`\n========== [${tag}] 工单改银行名称(typeId=12) 与IFSC规则是否冲突（静默纠正） ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功');
        return;
    }
    const { prefix, bankRecord, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, false, '注册会员失败'); return; }

    // 先绑一张卡，IFSC用TC1的唯一命中前缀，预期bankName强制纠正为银行X(expectedBankName)
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { rec(tag, false, `初次绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);
    let wallets = getUserWithdrawWallets(member.token);
    let wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { rec(tag, false, '绑卡后查不到钱包', member.phone); return; }
    console.log(`[${tag}] 初次绑卡后 bankName="${wallet.bankName}"（期望="${expectedBankName}"）`);

    // 找另一家明确不同的、启用中的银行Y，用于"修改银行名称"工单
    const anotherBank = dictList.find((r) => r.code !== bankRecord.code && r.name !== bankRecord.name && r.state === 1);
    if (!anotherBank) { rec(tag, null, '字典里找不到另一家可用于工单改名的银行', member.phone); return; }
    console.log(`[${tag}] 提交"修改银行名称"工单，把银行名改成另一家："${anotherBank.name}"(code=${anotherBank.code})`);

    const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
    if (!verifyCode) { rec(tag, null, '获取验证码失败，跳过', member.phone); return; }

    const fields = fetchFormFieldList(200405, member.token);
    if (fields.length === 0) { rec(tag, null, 'GetFormFieldList(200405) 返回为空，跳过', member.phone); return; }

    const formFields = buildFieldsByTypeCode(fields, {
        BankName: `${anotherBank.code}|${anotherBank.name}`,
        BankAccountNumber: `${wallet.walletId}|${wallet.accountNo}`,
        PhoneEmailCaptcha: verifyCode
    });
    const submitRes = signAndPost({ formId: 200405, workOrderTypeId: 12, formFields }, '/api/WorkOrder/Submit', true, member.token, tag);
    if (!submitRes || submitRes.code !== 0) { rec(tag, false, `工单提交失败: ${JSON.stringify(submitRes)}`, member.phone); return; }
    console.log(`[${tag}] ✅ 工单提交成功，立即回查`);
    sleep(2);

    wallets = getUserWithdrawWallets(member.token);
    wallet = wallets.find((w) => w.walletId === wallet.walletId);
    const actualBankName = wallet && wallet.bankName;
    const stillX = actualBankName === expectedBankName;
    const becameY = actualBankName === anotherBank.name;
    const phenomenon = stillX
        ? '📋现象=依然是原银行X（复现"静默纠正打回原银行"）'
        : becameY
            ? '📋现象=已改成Y（工单生效，未被IFSC规则覆盖）'
            : '📋现象=既不是X也不是Y，需要人工核查';
    const tc7Detail = `工单改名提交目标="${anotherBank.name}" → 回查实际bankName="${actualBankName}"；${phenomenon}`;
    rec(tag, null, tc7Detail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `工单改银行名称(typeId=12) 与IFSC自动纠正规则是否冲突`,
        expected: '探索性验证，无预设对错：如实记录是否出现"静默纠正打回原银行"',
        actual: tc7Detail,
        memberId: member.phone,
        passed: null
    });
}

/** 容错JSON解析：http.batch拿到的原始响应体可能解析失败，不应让整个TC8崩掉 */
function tryParseJson(text) {
    try { return JSON.parse(text); } catch (e) { return { parseError: true, raw: String(text).slice(0, 200) }; }
}

// ============================================================
// TC8（用户2026-11-27要求，TC5确认后端已实现后补上）工单改IFSC(入口3) 与
// 后台UpdateUserWallet改IFSC(入口2) 几乎同时操作同一张钱包，最终以哪个为准、
// 有没有竞态导致 bankName/ifscCode 数据不一致。
//
// k6单VU下没有真正的多线程，signAndPost/tenantRequest 都是同步阻塞调用，
// 顺序执行两次等于"先后"不是"并发"——这里手工复刻它们各自的签名逻辑（工单
// 走 SignatureUtil.signRequest 的"先签简单字段再追加数组字段"规则，
// UpdateUserWallet 走 signPayload，两套签名分别和 signAndPost/tenantRequest
// 内部实现保持一致，已在 TC5/TC6 验证过各自单独生效），拼出两个已签名的
// 原始请求，用 http.batch 真正同时发出去。
// ============================================================
function runTC8(adminToken, adminData, classification, rec) {
    const tag = 'TC8';
    console.log(`\n========== [${tag}] 工单改IFSC + 后台UpdateUserWallet 几乎同时操作同一钱包 ==========`);
    const uniqueEnabled = Object.entries(classification.unique).filter(([, bankRec]) => bankRec.state === 1);
    if (uniqueEnabled.length < 2) {
        console.warn(`[${tag}] ⏭️ 字典里"唯一命中且启用"的前缀不足2个，无法构造两个不同的目标银行，跳过`);
        rec(tag, null, '可用的唯一命中且启用前缀少于2个');
        return;
    }
    const [prefixA, bankA] = uniqueEnabled[0];
    const [prefixB, bankB] = uniqueEnabled[1];
    console.log(`[${tag}] 工单(入口3)目标前缀A=${prefixA}→"${bankA.name}"  后台UpdateUserWallet(入口2)目标前缀B=${prefixB}→"${bankB.name}"`);

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, null, '注册会员失败'); return; }
    const userId = getUserId(adminToken, member.phone);
    if (!userId) { rec(tag, null, '查不到userId', member.phone); return; }

    const cardNo = randomDigits(18, true);
    const initialIfsc = buildIfsc(UNKNOWN_IFSC_PREFIX);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, initialIfsc);
    if (!bindRes.ok) { rec(tag, null, `初次绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);
    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { rec(tag, null, '绑卡后查不到钱包', member.phone); return; }
    console.log(`[${tag}] 初次绑卡(无关银行) bankName="${wallet.bankName}" ifscCode="${wallet.ifscCode}"`);

    // 验证码/表单字段定义必须在并发发起前串行拿到（短信发送+查询本身有延迟，
    // 不能和下面的并发请求混在一起）
    const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
    if (!verifyCode) { rec(tag, null, '获取验证码失败，跳过', member.phone); return; }
    const fields = fetchFormFieldList(200010, member.token);
    if (fields.length === 0) { rec(tag, null, 'GetFormFieldList(200010) 返回为空，跳过', member.phone); return; }

    const ifscA = findRealIfscForPrefix(prefixA) || buildIfsc(prefixA);
    const ifscB = findRealIfscForPrefix(prefixB) || buildIfsc(prefixB);

    // 构造工单请求（复刻 signAndPost 的签名步骤：先签简单字段，再追加数组字段）
    const formFields = buildFieldsByTypeCode(fields, {
        BankAccountNumber: `${wallet.walletId}|${wallet.accountNo}`,
        IFSC: ifscA,
        PhoneEmailCaptcha: verifyCode
    });
    const timeData = getTimeRandom();
    const workOrderSigned = SignatureUtil.signRequest({
        random: timeData.random, language: timeData.language, signature: '', timestamp: timeData.timestamp,
        formId: 200010, workOrderTypeId: 11
    }, '');
    Object.assign(workOrderSigned, { formFields });
    const frontBaseUrl = getTenantBaseUrl(true, adminData.tenantId);
    const workOrderReq = {
        method: 'POST',
        url: `${frontBaseUrl}/api/WorkOrder/Submit`,
        body: JSON.stringify(workOrderSigned),
        params: { headers: buildBaseHeaders(frontBaseUrl, member.token) }
    };

    // 构造后台 UpdateUserWallet 请求（和 TC6 用的是同一套签名方式：signPayload）。
    // signPayload 本身不会自动补 random/timestamp/language，必须照 tenantRequest.js
    // 的做法先用 getTimeRandom() 生成好塞进去再签名——否则会报 msgCode=6
    // "The parameter Random is not a valid 12 digit number"（2026-11-27 实测踩坑；
    // 顺带发现 bankDictionaryEdgeCasesVerify.js 的 rawPost() 同样缺了这一步，导致
    // 它的 B09a/B09b"篡改签名应被拒绝"测试其实一直是被这个缺陷挡住的，不是真的在
    // 验证签名篡改——这是另一个独立问题，留给维护 rawPost 时一并修）
    const updateTimeData = getTimeRandom();
    const updatePayload = {
        random: updateTimeData.random,
        language: updateTimeData.language,
        timestamp: updateTimeData.timestamp,
        bankCode: bankB.code === NEUTRAL_BANK_CODE ? 'INR10150' : NEUTRAL_BANK_CODE,
        cardNo: wallet.accountNo,
        mobileNo: randomDigits(10, true),
        ifscCode: ifscB,
        realName: getFrontRealName(member.token) || 'Test User',
        networkType: 0,
        id: wallet.walletId,
        userId,
        walletType: 1
    };
    const updateSigned = signPayload(updatePayload);
    const adminBaseUrl = getTenantBaseUrl(false, adminData.tenantId);
    const updateReq = {
        method: 'POST',
        url: `${adminBaseUrl}/api/Users/UpdateUserWallet`,
        body: JSON.stringify(updateSigned),
        params: { headers: buildBaseHeaders(adminBaseUrl, adminToken) }
    };

    console.log(`[${tag}] 并发发起：工单提交IFSC=${ifscA}(目标"${bankA.name}") + 后台UpdateUserWallet提交IFSC=${ifscB}(目标"${bankB.name}")`);
    let responses;
    try {
        responses = http.batch([workOrderReq, updateReq]);
    } catch (e) {
        rec(tag, null, `http.batch并发请求异常: ${e.message}`, member.phone);
        return;
    }
    const workOrderResp = tryParseJson(responses[0].body);
    const updateResp = tryParseJson(responses[1].body);
    console.log(`[${tag}] 工单响应=${JSON.stringify(workOrderResp)}`);
    console.log(`[${tag}] UpdateUserWallet响应=${JSON.stringify(updateResp)}`);

    sleep(3);
    const walletsAfter = getUserWithdrawWallets(member.token);
    const walletAfter = walletsAfter.find((w) => w.walletId === wallet.walletId);
    const finalBankName = walletAfter && walletAfter.bankName;
    const finalIfsc = walletAfter && walletAfter.ifscCode;
    const consistentWithA = finalBankName === bankA.name && finalIfsc === ifscA;
    const consistentWithB = finalBankName === bankB.name && finalIfsc === ifscB;
    const phenomenon = consistentWithA
        ? `📋现象=最终以工单(入口3)为准，bankName/ifscCode一致指向"${bankA.name}"`
        : consistentWithB
            ? `📋现象=最终以后台UpdateUserWallet(入口2)为准，bankName/ifscCode一致指向"${bankB.name}"`
            : `⚠️现象=既不完全是A也不完全是B（finalIfsc="${finalIfsc}" finalBankName="${finalBankName}"），疑似竞态导致bankName和ifscCode分别来自两次不同写入，数据不一致`;
    const tc8Detail = `工单提交IFSC=${ifscA}(目标"${bankA.name}")并发后台UpdateUserWallet提交IFSC=${ifscB}(目标"${bankB.name}") → 最终ifscCode="${finalIfsc}" bankName="${finalBankName}"；${phenomenon}`;
    rec(tag, null, tc8Detail, member.phone);
    reportTestCase({
        caseName: `IFSC自动校验-${tag}`,
        scenario: `工单改IFSC(入口3) 与 后台UpdateUserWallet(入口2) 并发操作同一钱包`,
        expected: '探索性验证，无预设对错：如实记录最终以哪个为准/是否出现竞态不一致',
        actual: tc8Detail,
        memberId: member.phone,
        passed: null
    });
}

// ============================================================
// setup / default
// ============================================================
export function setup() {
    const { adminToken, adminData } = setupAdminAndEnv(tenantId, TAG);
    const dictList = getBankDictionaryList(adminToken, true);
    const classification = classifyPrefixes(dictList);
    return { adminToken, adminData, dictList, classification };
}

export default function (data) {
    const { adminToken, adminData, dictList, classification } = data;
    const { rec, summarize } = createResultRecorder();

    console.log(`\n################ IFSC自动校验规则验证 租户=${tenantId} ################`);

    const tc1Result = runTC1(adminToken, adminData, classification, rec);
    sleep(1);
    runTC1b(adminToken, adminData, tc1Result, rec);
    sleep(1);
    runTC2(adminToken, adminData, classification, dictList, rec);
    sleep(1);
    runTC3(adminToken, adminData, classification, rec);
    sleep(1);
    runTC4(adminToken, adminData, tc1Result, rec);
    sleep(1);

    // 工单改IFSC(TC5) / 后台直接改钱包(TC6)：复用TC1绑定好的会员+钱包连续
    // 提交，不新注册会员——用户明确要求这两组用例放最后执行、复用前面的账号
    const tc5Result = runTC5(adminToken, adminData, tc1Result, classification, rec);
    sleep(1);
    runTC6(adminToken, adminData, tc5Result, classification, dictList, rec);
    sleep(1);
    runTC7(adminToken, adminData, tc1Result, dictList, rec);
    sleep(1);
    runTC8(adminToken, adminData, classification, rec);

    summarize();
}
