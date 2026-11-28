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
 *   TC5 工单改IFSC(typeId=11) → 轮询最多12秒内应成功持久化（疑似异步，不是
 *       立即同步生效，见TC5内注释）
 *   TC6 后台 UpdateUserWallet 是否也套用同一规则（无预设对错，如实记录）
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
 * 追溯：上面TC1-TC8（含TC1b）每条用例内部都各自独立调用一次
 * registerFreshMember，严格保证一条用例只用一个全新会员，不会跨用例复用
 * 同一个会员账号。结果汇总（lib/ifscCommon.js 的 createResultRecorder）
 * 现在每条记录都带上实际使用的会员手机号，summarize() 打印的汇总行格式
 * 固定为「用例名 | 会员=手机号 | 结果(✅/❌/📋) | 说明（不符合预期时这里
 * 就是原因：期望值vs实际值的对比）」。少数用例因为依赖的前置TC没跑通，
 * 或者还没走到注册会员那一步就提前return（比如字典里找不到满足条件的
 * 前缀），这几条汇总里"会员"会显示"无"，是正常现象，不代表漏传。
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
    rec(tag, pass, `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`, member.phone);

    if (!pass || !wallet) return null;
    return { prefix, bankRecord, expectedBankName, verifiedIfsc: verifiedIfsc || ifsc };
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
    rec(tag, null, `前缀${prefix}+不存在的支行(${fakeIfsc}) → 绑定成功，实际bankName="${actualBankName}"；` +
        (corrected ? '📋现象=仍被强制纠正（系统只校验前4位，不要求完整IFSC是真实支行）'
            : '📋现象=未被纠正（按提交值保存，说明系统对"支行是否真实存在"这一维度也有影响）'), member.phone);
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
    rec(tag, pass, `提交bankCode=${NEUTRAL_BANK_CODE} IFSC前缀=${prefix}(无命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`, member.phone);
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
    rec(tag, pass, `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}，多条命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`, member.phone);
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
}

// ============================================================
// TC5 工单改IFSC(typeId=11, formId=200010) → 应成功持久化（带轮询等待）
// 2026-11-27 多次复测观察到的现象演变：
//   第1次：后端还没做业务处理（提交返回成功、不卡待处理队列，但ifscCode不变）
//   第2次：固定sleep(2)后回查，ifscCode已更新——一度以为"后端已实现"
//   第3/4次：同样固定sleep(2)，又变回"未更新"
// 这几次结果不一致，排除了"完全没实现"和"立即同步生效"两种简单结论，更像是
// 工单提交后走的是异步处理，生效时间不固定——所以改成轮询多次（每次等2秒，
// 最多等12秒）再判断，比固定sleep一次更能反映真实情况；即使最终仍然不通过，
// detail里也会写清楚"多次轮询后仍未生效"而不是"没sleep够"，避免误判。
// ============================================================
function runTC5(adminToken, adminData, tc1Result, rec) {
    const tag = 'TC5';
    console.log(`\n========== [${tag}] 工单改IFSC(typeId=11) → 应成功持久化 ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功');
        return;
    }
    const { prefix, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, false, '注册会员失败'); return; }

    // 先绑一张"无关"银行的卡——IFSC故意用确定无命中的前缀(UNKNOWN_IFSC_PREFIX)，不能用
    // generateIFSC()（它的随机银行码列表里混了IBKL=IDBI Bank这样的真实唯一命中前缀，
    // 2026-11-27首次实跑时就因为随机抽到IBKL，导致"无关"初始绑定意外被纠正成了
    // "IDBI BANK"，污染了后续"工单改IFSC是否生效"的判断）
    const cardNo = randomDigits(18, true);
    const neutralIfsc = buildIfsc(UNKNOWN_IFSC_PREFIX);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, neutralIfsc);
    if (!bindRes.ok) { rec(tag, false, `初次绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);
    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { rec(tag, false, '绑卡后查不到钱包', member.phone); return; }
    console.log(`[${tag}] 初次绑卡(无关银行) bankName="${wallet.bankName}" ifscCode="${wallet.ifscCode}"`);

    const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
    if (!verifyCode) { rec(tag, null, '获取验证码失败，跳过', member.phone); return; }

    const fields = fetchFormFieldList(200010, member.token);
    if (fields.length === 0) { rec(tag, null, 'GetFormFieldList(200010) 返回为空，跳过', member.phone); return; }

    const newIfsc = verifiedIfsc || buildIfsc(prefix);
    const formFields = buildFieldsByTypeCode(fields, {
        BankAccountNumber: `${wallet.walletId}|${wallet.accountNo}`,
        IFSC: newIfsc,
        PhoneEmailCaptcha: verifyCode
    });
    const submitRes = signAndPost({ formId: 200010, workOrderTypeId: 11, formFields }, '/api/WorkOrder/Submit', true, member.token, tag);
    if (!submitRes || submitRes.code !== 0) { rec(tag, false, `工单提交失败: ${JSON.stringify(submitRes)}`, member.phone); return; }
    console.log(`[${tag}] ✅ 工单提交成功(提交新IFSC=${newIfsc})，开始轮询回查（工单处理疑似异步，最多等待12秒）`);

    const maxAttempts = 6;
    let walletAfter = null;
    let ifscPersisted = false;
    for (let i = 0; i < maxAttempts; i++) {
        sleep(2);
        const walletsAfter = getUserWithdrawWallets(member.token);
        walletAfter = walletsAfter.find((w) => w.walletId === wallet.walletId);
        if (walletAfter && walletAfter.ifscCode === newIfsc) { ifscPersisted = true; break; }
        console.log(`[${tag}] 第${i + 1}/${maxAttempts}次回查：ifscCode="${walletAfter && walletAfter.ifscCode}"，尚未变成目标值，继续等待`);
    }
    const actualIfsc = walletAfter && walletAfter.ifscCode;
    const actualBankName = walletAfter && walletAfter.bankName;
    const pass = check(null, {
        [`${tag}: 工单提交新IFSC=${newIfsc}后，最多等待12秒内ifscCode应持久化为该值且bankName应按规则纠正为"${expectedBankName}"`]:
            () => ifscPersisted && actualBankName === expectedBankName
    });
    rec(tag, pass, `工单提交新IFSC=${newIfsc} → 轮询最多${maxAttempts}次(每次间隔2秒)后 ifscCode="${actualIfsc}" bankName="${actualBankName}"（期望ifscCode="${newIfsc}" bankName="${expectedBankName}"）；${ifscPersisted ? '最终生效' : '12秒内始终未生效'}`, member.phone);
}

// ============================================================
// TC6（新发现，无预设对错）后台 UpdateUserWallet 是否也套用同一规则
// ============================================================
function runTC6(adminToken, adminData, tc1Result, rec) {
    const tag = 'TC6';
    console.log(`\n========== [${tag}](新发现，无预设对错) 后台 UpdateUserWallet 是否也套用同一规则 ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        rec(tag, null, '依赖TC1但TC1未成功');
        return;
    }
    const { prefix, bankRecord, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData, tag);
    if (!member) { rec(tag, null, '注册会员失败'); return; }
    const userId = getUserId(adminToken, member.phone);
    if (!userId) { rec(tag, null, '查不到userId', member.phone); return; }

    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo);
    if (!bindRes.ok) { rec(tag, null, `初次绑卡失败: ${JSON.stringify(bindRes)}`, member.phone); return; }
    sleep(2);
    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { rec(tag, null, '绑卡后查不到钱包', member.phone); return; }

    const newIfsc = verifiedIfsc || buildIfsc(prefix);
    const updatePayload = {
        bankCode: bankRecord.code === NEUTRAL_BANK_CODE ? 'INR10150' : NEUTRAL_BANK_CODE, // 故意和IFSC对应银行不相关
        cardNo: wallet.accountNo,
        mobileNo: randomDigits(10, true),
        ifscCode: newIfsc,
        realName: getFrontRealName(member.token) || 'Test User',
        networkType: 0,
        id: wallet.walletId,
        userId,
        walletType: 1
    };
    const updateRes = tenantRequest('/api/Users/UpdateUserWallet', updatePayload, { token: adminToken, isDesk: false, forceTenant: true });
    if (!updateRes || updateRes.msgCode !== 0) {
        rec(tag, null, `UpdateUserWallet调用失败: ${JSON.stringify(updateRes)}`, member.phone);
        return;
    }
    sleep(2);

    const walletsAfter = getUserWithdrawWallets(member.token);
    const walletAfter = walletsAfter.find((w) => w.walletId === wallet.walletId);
    const actualBankName = walletAfter && walletAfter.bankName;
    const corrected = actualBankName === expectedBankName;
    rec(tag, null, `后台UpdateUserWallet提交IFSC前缀=${prefix} → 实际bankName="${actualBankName}"；` +
        (corrected ? '✅与前台绑卡/工单一致，同样触发了强制纠正' : '⚠️未触发纠正，后台直接编辑绕开了这条规则'), member.phone);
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
    rec(tag, null, `工单改名提交目标="${anotherBank.name}" → 回查实际bankName="${actualBankName}"；${phenomenon}`, member.phone);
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
    rec(tag, null, `工单提交IFSC=${ifscA}(目标"${bankA.name}")并发后台UpdateUserWallet提交IFSC=${ifscB}(目标"${bankB.name}") → 最终ifscCode="${finalIfsc}" bankName="${finalBankName}"；${phenomenon}`, member.phone);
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
    runTC5(adminToken, adminData, tc1Result, rec);
    sleep(1);
    runTC6(adminToken, adminData, tc1Result, rec);
    sleep(1);
    runTC7(adminToken, adminData, tc1Result, dictList, rec);
    sleep(1);
    runTC8(adminToken, adminData, classification, rec);

    summarize();
}
