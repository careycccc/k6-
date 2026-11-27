/**
 * 印度银行卡绑定 IFSC 自动校验规则验证
 *
 * 需求背景（2026-11-27，经多轮真实抓包反复校正确认的规则）：
 *   会员提交银行卡绑定时填的 ifscCode，后端会用其前4位银行代码去查
 *   "商户自己的"银行字典（/api/Bankdictionary/GetPageList）里名称匹配的记录：
 *     - 唯一命中且该银行启用(state=1) → 不管前端/会员提交了什么 bankCode，
 *       强制用这条字典记录的银行名覆盖保存（防篡改/自动纠正）。
 *     - 完全没命中 / 命中多条（同一IFSC前4位可能被多家印度合作社银行/农村
 *       银行borrow，字典里对应不止一家平台银行名）/ 唯一命中但该银行被禁用
 *       (state=0) → 这三种情况统一按前端/管理端提交的值原样保存，不做任何
 *       自动纠正。
 *
 * 这套规则目前有2个入口会真正触发（第3个入口目前后端还没实现）：
 *   1) 会员前台首次绑卡 /api/Withdraw/AddUserWithdrawWallet
 *   2) 后台直接编辑 /api/Users/UpdateUserWallet（本脚本新增验证点，之前
 *      从未测过是否也套用同一规则——实测会）
 *   3) 会员自助工单「修改IFSC自动化」/api/WorkOrder/Submit
 *      formId=200010, workOrderTypeId=11——2026-11-27 用户确认：这是后端
 *      尚未实现的功能，不是运行时bug。工单提交返回成功、也不会卡在待处理
 *      队列里（已用 pendingHelper.js 的 getPendingOrders/getProcessingOrders
 *      核实过全站当天待处理/处理中工单数=0），但对应的业务处理代码还没写，
 *      所以钱包的ifscCode字段实际不会变。见 TC5，按"已知未实现"记录，不算失败。
 * 另外还验证会员工单「修改银行名称自动化」formId=200405, workOrderTypeId=12
 * 与本规则冲突时的"静默纠正"现象——用户反复强调的"工单冲突"场景：如果会员
 * 提交工单把银行名从X手动改成Y，但卡的IFSC明确对应银行X，规则重新计算后
 * 是否会把银行名又打回X。
 *
 * 测试矩阵（TC1-TC4 有明确预设对错；TC5复核跨入口一致性；TC6/TC7 是新发现
 * 点，只如实记录现象，不预设对错，参照 walletUniquenessVerify.js 的风格）：
 *   TC1  唯一命中且启用       → 应强制纠正为字典银行名（忽略提交的bankCode）
 *   TC1b 前缀有效但支行不存在 → 探索性，不预设对错：验证能否绑定成功，以及
 *        绑定成功时是否仍然按前缀强制纠正（说明系统只校验前4位，不要求完整
 *        IFSC是真实存在的支行）
 *   TC2 IFSC前缀完全无命中   → 应按提交的bankCode原样保存
 *   TC3 IFSC前缀命中多条     → 应按提交的bankCode原样保存
 *   TC4 唯一命中但银行被禁用 → 应按提交的bankCode原样保存（测完恢复银行状态）
 *   TC5 工单改IFSC(typeId=11)——后端尚未实现，预期是"提交成功但IFSC不生效"
 *   TC6 后台 UpdateUserWallet 是否也套用同一规则（无预设对错，如实记录）
 *   TC7 工单改银行名(typeId=12) 与本规则冲突时是否出现"静默纠正打回原银行"
 *
 * 唯一/多条/无命中的判定不能硬编码猜测（SBIN 常被误认为"唯一"，但
 * 2026-11-27 实测商户3004字典里 "STATE BANK OF INDIA" 真实存在2条记录，属于
 * "多条命中"）——必须每次运行时现查字典、动态分类，见 bankDictionaryApi.js
 * 的 classifyPrefixes()。
 *
 * 用户明确要求：测试用的IFSC必须用 Razorpay 公开查询接口
 * （https://ifsc.razorpay.com/<CODE>）校验真实性，不能凭空编造分行号去跑
 * "应该匹配成功"的用例；"应该匹配不到/无关"的用例则可以、也应该故意用
 * Razorpay确认"不存在"的分行号。见 bankDictionaryApi.js 的 checkIfscReal /
 * findRealIfscForPrefix / findFakeIfscForPrefix（已内置2026-11-27用户截图
 * 实锤确认过的真实样例 KKBK0000268 / 不存在样例 KKBK0000266）。
 *
 * 每个会员账号都是现场 phoneRegister 注册的全新账号，不依赖任何预先采集的
 * 账号池，保证测试独立、可重复运行、不受历史测试数据污染。
 *
 * ★★★ 待办（等TC5的工单改IFSC后端实现之后再做）：
 * 用户 2026-11-27 要求：工单(typeId=11)改IFSC 和 后台 UpdateUserWallet 改IFSC
 * 并发/先后对同一张钱包操作时的行为——比如工单提交的同时/前后，后台管理员也
 * 对同一张钱包提交了不同的IFSC，最终以哪个为准、有没有竞态导致数据不一致。
 * 这个场景依赖TC5现在验证的工单改IFSC功能真正生效后才有意义去测，当前
 * 这个工单类型后端还没实现（见TC5），先占位在这里，不要忘记。
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 ifscAutoMatchVerify.js
 */
import { sleep, check } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { sendRequest } from '../common/request.js';
import { phoneRegister } from '../login/register.test.js';
import { generateRandomPhone } from '../../utils/accountGenerator.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';
import { addFrontBankCardRaw, getFrontRealName } from './addWalletApi.js';
import { randomDigits } from '../../../libs/common/random.js';
import {
    getBankDictionaryList, classifyPrefixes, setBankState, buildIfsc, UNKNOWN_IFSC_PREFIX,
    checkIfscReal, findRealIfscForPrefix, findFakeIfscForPrefix
} from './bankDictionaryApi.js';
import { signAndPost } from '../activity/workOrderSuite/lib/submitHelper.js';
import { sendToGetVerCode } from '../login/SendVerifiyCode.test.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'IfscAutoMatchVerify';
const tenantId = __ENV.TENANT_ID || '3004';

/** 和提交IFSC完全无关的"中性"银行码，用来模拟会员/前端提交的 bankCode */
const NEUTRAL_BANK_CODE = 'INR10125';

// ============================================================
// 公共小工具（风格照抄 walletUniquenessVerify.js / concurrentBindVerify.js）
// ============================================================

function registerFreshMember(adminData) {
    const countryCode = adminData.envConfig.COUNTRY_CODE || '91';
    const phone = generateRandomPhone(countryCode);
    const res = phoneRegister(phone, adminData, 'qwer1234', '');
    const token = res && res.data && res.data.token;
    if (!token) {
        console.error(`[${TAG}] ❌ 注册会员失败: ${phone} res=${JSON.stringify(res)}`);
        return null;
    }
    console.log(`[${TAG}] ✅ 新会员注册成功: ${phone}`);
    return { token, phone };
}

function getUserId(adminToken, account, retries = 4, forceTenant = true) {
    for (let i = 0; i <= retries; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false, forceTenant });
        const userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) return userId;
        console.warn(`[GetUserId] 账号${account}暂时查不到userId(第${i + 1}次)，2s后重试`);
        sleep(2);
    }
    return null;
}

function getUserWithdrawWallets(memberToken) {
    const res = sendRequest({ withdrawType: 'BankCard' }, '/api/Withdraw/GetUserWithdrawWallet', TAG, true, memberToken);
    return Array.isArray(res) ? res : [];
}

function fetchFormFieldList(formId, memberToken) {
    const res = sendRequest({ formId }, '/api/WorkOrder/GetFormFieldList', TAG, true, memberToken);
    return (res && res.formFields) || [];
}

/** 按 GetFormFieldList 返回的字段定义，把 {typeCode: value} 映射成 formFields 数组（只填有值的） */
function buildFieldsByTypeCode(fields, valuesByTypeCode) {
    const out = [];
    for (const f of fields) {
        if (Object.prototype.hasOwnProperty.call(valuesByTypeCode, f.typeCode)) {
            out.push({ typeCode: f.typeCode, fieldId: f.id, fieldValue: String(valuesByTypeCode[f.typeCode]) });
        }
    }
    return out;
}

// ============================================================
// TC1 唯一命中且启用 → 应强制纠正为字典银行名
// ============================================================
function runTC1(adminToken, adminData, classification, results) {
    const tag = 'TC1';
    console.log(`\n========== [${tag}] 唯一命中且启用 → 应强制纠正为字典银行名 ==========`);
    const uniqueEntries = Object.entries(classification.unique).filter(([, rec]) => rec.state === 1);
    if (uniqueEntries.length === 0) {
        console.warn(`[${tag}] ⏭️ 字典里没有找到"唯一命中且启用"的前缀，跳过`);
        results.push({ case: tag, pass: null, detail: '无可用的唯一命中且启用的前缀' });
        return null;
    }
    const [prefix, bankRecord] = uniqueEntries[0];
    const expectedBankName = bankRecord.name;
    console.log(`[${tag}] 选用前缀=${prefix} → 唯一命中银行="${expectedBankName}"(code=${bankRecord.code}, state=${bankRecord.state})`);

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: false, detail: '注册会员失败' }); return null; }

    const verifiedIfsc = findRealIfscForPrefix(prefix);
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    console.log(`[${tag}] 使用IFSC=${ifsc}（${verifiedIfsc ? 'Razorpay确认真实存在' : '⚠️未能确认真实性，格式合法但是随机分行码'}）`);
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { results.push({ case: tag, pass: false, detail: `绑卡失败: ${JSON.stringify(bindRes)}` }); return null; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: 提交bankCode=${NEUTRAL_BANK_CODE}+IFSC前缀${prefix}后，bankName应被强制纠正为"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    results.push({ case: tag, pass, detail });
    console.log(`[${tag}] ${pass ? '✅通过' : '❌不符合预期'}: ${detail}`);

    if (!pass || !wallet) return null;
    return { prefix, bankRecord, expectedBankName, verifiedIfsc: verifiedIfsc || ifsc };
}

// ============================================================
// TC1b（探索性，不预设对错）前缀有效但Razorpay确认支行不存在 → 能否绑定成功，
// 以及绑定成功时是否仍按前缀强制纠正
// ============================================================
function runTC1b(adminToken, adminData, tc1Result, results) {
    const tag = 'TC1b';
    console.log(`\n========== [${tag}](探索性) 前缀有效但支行不存在 → 能否绑定？是否仍强制纠正？ ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的前缀，TC1未成功，跳过`);
        results.push({ case: tag, pass: null, detail: '依赖TC1但TC1未成功' });
        return;
    }
    const { prefix, expectedBankName } = tc1Result;
    const fakeIfsc = findFakeIfscForPrefix(prefix);
    const realCheck = checkIfscReal(fakeIfsc);
    console.log(`[${tag}] 使用IFSC=${fakeIfsc}，Razorpay校验结果: ${realCheck.exists ? '⚠️意外存在' : '确认不存在(Not Found)'}`);

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: null, detail: '注册会员失败' }); return; }
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, fakeIfsc);
    if (!bindRes.ok) {
        results.push({ case: tag, pass: null, detail: `前缀${prefix}+不存在的支行 → 绑定被拒绝: ${JSON.stringify(bindRes)}` });
        console.log(`[${tag}] 📋 绑定被拒绝: ${JSON.stringify(bindRes)}`);
        return;
    }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const corrected = actualBankName === expectedBankName;
    const detail = `前缀${prefix}+不存在的支行(${fakeIfsc}) → 绑定成功，实际bankName="${actualBankName}"；` +
        (corrected ? '📋现象=仍被强制纠正（系统只校验前4位，不要求完整IFSC是真实支行）'
            : '📋现象=未被纠正（按提交值保存，说明系统对"支行是否真实存在"这一维度也有影响）');
    results.push({ case: tag, pass: null, detail });
    console.log(`[${tag}] ${detail}`);
}

// ============================================================
// TC2 IFSC前缀完全无命中 → 应按提交的bankCode原样保存
// ============================================================
function runTC2(adminToken, adminData, classification, dictList, results) {
    const tag = 'TC2';
    console.log(`\n========== [${tag}] 完全无命中 → 应按提交值原样保存 ==========`);
    const prefix = classification.none.length > 0 ? classification.none[0] : UNKNOWN_IFSC_PREFIX;
    console.log(`[${tag}] 选用前缀=${prefix}（字典里判定为完全无命中）`);

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: false, detail: '注册会员失败' }); return; }

    const ifsc = buildIfsc(prefix);
    const realCheck = checkIfscReal(ifsc);
    console.log(`[${tag}] 使用IFSC=${ifsc}，Razorpay校验结果: ${realCheck.exists ? '⚠️意外存在(' + realCheck.bank + ')' : '确认不存在(Not Found)，和"字典里无命中"是两个独立维度，这里只是顺带确认它也不是真实支行'}`);
    const submittedBankRecord = dictList.find((r) => r.code === NEUTRAL_BANK_CODE);
    const expectedBankName = submittedBankRecord ? submittedBankRecord.name : null;
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { results.push({ case: tag, pass: false, detail: `绑卡失败: ${JSON.stringify(bindRes)}` }); return; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: IFSC前缀${prefix}完全无命中时，bankName应保持为提交的bankCode对应银行"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC前缀=${prefix}(无命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    results.push({ case: tag, pass, detail });
    console.log(`[${tag}] ${pass ? '✅通过' : '❌不符合预期'}: ${detail}`);
}

// ============================================================
// TC3 IFSC前缀命中多条 → 应按提交的bankCode原样保存
// ============================================================
function runTC3(adminToken, adminData, classification, dictList, results) {
    const tag = 'TC3';
    console.log(`\n========== [${tag}] 命中多条 → 应按提交值原样保存 ==========`);
    const multiEntries = Object.entries(classification.multi);
    if (multiEntries.length === 0) {
        console.warn(`[${tag}] ⏭️ 字典里没有找到"命中多条"的前缀，跳过`);
        results.push({ case: tag, pass: null, detail: '无可用的多条命中前缀' });
        return;
    }
    const [prefix, bankRecords] = multiEntries[0];
    console.log(`[${tag}] 选用前缀=${prefix}（命中${bankRecords.length}条: ${bankRecords.map((r) => r.code).join(',')}）`);

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: false, detail: '注册会员失败' }); return; }

    const verifiedIfsc = findRealIfscForPrefix(prefix);
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    console.log(`[${tag}] 使用IFSC=${ifsc}（${verifiedIfsc ? 'Razorpay确认真实存在' : '⚠️未能确认真实性，格式合法但是随机分行码'}）`);
    const submittedBankRecord = dictList.find((r) => r.code === NEUTRAL_BANK_CODE);
    const expectedBankName = submittedBankRecord ? submittedBankRecord.name : null;
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { results.push({ case: tag, pass: false, detail: `绑卡失败: ${JSON.stringify(bindRes)}` }); return; }
    sleep(2);

    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    const actualBankName = wallet && wallet.bankName;
    const pass = check(null, {
        [`${tag}: IFSC前缀${prefix}命中多条时，bankName应保持为提交的bankCode对应银行"${expectedBankName}"`]: () => actualBankName === expectedBankName
    });
    const detail = `提交bankCode=${NEUTRAL_BANK_CODE} IFSC=${ifsc}(${verifiedIfsc ? '真实' : '未确认'}，多条命中) → 实际bankName="${actualBankName}"（期望"${expectedBankName}"）`;
    results.push({ case: tag, pass, detail });
    console.log(`[${tag}] ${pass ? '✅通过' : '❌不符合预期'}: ${detail}`);
}

// ============================================================
// TC4 唯一命中但银行被禁用 → 应按提交值原样保存（测完恢复银行状态）
// ============================================================
function runTC4(adminToken, adminData, tc1Result, results) {
    const tag = 'TC4';
    console.log(`\n========== [${tag}] 唯一命中但该银行被禁用 → 应按提交值原样保存 ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，TC1未成功，跳过`);
        results.push({ case: tag, pass: null, detail: '依赖TC1但TC1未成功' });
        return;
    }
    const { prefix, bankRecord, verifiedIfsc } = tc1Result;
    console.log(`[${tag}] 临时禁用银行 code=${bankRecord.code}("${bankRecord.name}")`);
    const disableOk = setBankState(adminToken, bankRecord.code, 0, true);
    if (!disableOk) { results.push({ case: tag, pass: false, detail: '禁用银行失败，中止本TC' }); return; }
    sleep(2);

    let pass = null;
    let detail = '';
    try {
        const member = registerFreshMember(adminData);
        if (!member) {
            pass = false; detail = '注册会员失败';
        } else {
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
    results.push({ case: tag, pass, detail });
    console.log(`[${tag}] ${pass ? '✅通过' : pass === false ? '❌不符合预期' : '📋'}: ${detail}`);
}

// ============================================================
// TC5（已知后端未实现，不算失败）工单改IFSC(typeId=11, formId=200010)
// 2026-11-27 用户确认：这个工单类型的实际业务处理后端还没做，提交会返回成功
// 且不会卡在待处理/处理中队列里（已用 getPendingOrders/getProcessingOrders
// 核实全站当天挂起工单数=0），但钱包的ifscCode实际不会被更新。这里按"记录
// 现象，不预设对错"处理，等后端排期实现后再把这条改回有明确预期的断言。
// ============================================================
function runTC5(adminToken, adminData, tc1Result, results) {
    const tag = 'TC5';
    console.log(`\n========== [${tag}](已知后端未实现，非bug) 工单改IFSC(typeId=11) ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        results.push({ case: tag, pass: null, detail: '依赖TC1但TC1未成功' });
        return;
    }
    const { prefix, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: false, detail: '注册会员失败' }); return; }

    // 先绑一张"无关"银行的卡——IFSC故意用确定无命中的前缀(UNKNOWN_IFSC_PREFIX)，不能用
    // generateIFSC()（它的随机银行码列表里混了IBKL=IDBI Bank这样的真实唯一命中前缀，
    // 2026-11-27首次实跑时就因为随机抽到IBKL，导致"无关"初始绑定意外被纠正成了
    // "IDBI BANK"，污染了后续"工单改IFSC是否生效"的判断）
    const cardNo = randomDigits(18, true);
    const neutralIfsc = buildIfsc(UNKNOWN_IFSC_PREFIX);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, neutralIfsc);
    if (!bindRes.ok) { results.push({ case: tag, pass: false, detail: `初次绑卡失败: ${JSON.stringify(bindRes)}` }); return; }
    sleep(2);
    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { results.push({ case: tag, pass: false, detail: '绑卡后查不到钱包' }); return; }
    console.log(`[${tag}] 初次绑卡(无关银行) bankName="${wallet.bankName}" ifscCode="${wallet.ifscCode}"`);

    const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
    if (!verifyCode) { results.push({ case: tag, pass: null, detail: '获取验证码失败，跳过' }); return; }

    const fields = fetchFormFieldList(200010, member.token);
    if (fields.length === 0) { results.push({ case: tag, pass: null, detail: 'GetFormFieldList(200010) 返回为空，跳过' }); return; }

    const newIfsc = verifiedIfsc || buildIfsc(prefix);
    const formFields = buildFieldsByTypeCode(fields, {
        BankAccountNumber: `${wallet.walletId}|${wallet.accountNo}`,
        IFSC: newIfsc,
        PhoneEmailCaptcha: verifyCode
    });
    const submitRes = signAndPost({ formId: 200010, workOrderTypeId: 11, formFields }, '/api/WorkOrder/Submit', true, member.token, tag);
    if (!submitRes || submitRes.code !== 0) { results.push({ case: tag, pass: false, detail: `工单提交失败: ${JSON.stringify(submitRes)}` }); return; }
    console.log(`[${tag}] ✅ 工单提交成功(提交新IFSC=${newIfsc})，立即回查`);
    sleep(2);

    const walletsAfter = getUserWithdrawWallets(member.token);
    const walletAfter = walletsAfter.find((w) => w.walletId === wallet.walletId);
    const actualBankName = walletAfter && walletAfter.bankName;
    const actualIfsc = walletAfter && walletAfter.ifscCode;
    const ifscPersisted = actualIfsc === newIfsc;
    const detail = `工单提交新IFSC=${newIfsc} → 回查ifscCode="${actualIfsc}"(${ifscPersisted ? '已持久化（后端已实现！可以把这条改回有明确预期的断言了）' : '未更新——符合"后端尚未实现"的已知现状'})，bankName="${actualBankName}"`;
    results.push({ case: tag, pass: null, detail });
    console.log(`[${tag}] 📋 ${detail}`);
}

// ============================================================
// TC6（新发现，无预设对错）后台 UpdateUserWallet 是否也套用同一规则
// ============================================================
function runTC6(adminToken, adminData, tc1Result, results) {
    const tag = 'TC6';
    console.log(`\n========== [${tag}](新发现，无预设对错) 后台 UpdateUserWallet 是否也套用同一规则 ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        results.push({ case: tag, pass: null, detail: '依赖TC1但TC1未成功' });
        return;
    }
    const { prefix, bankRecord, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: null, detail: '注册会员失败' }); return; }
    const userId = getUserId(adminToken, member.phone);
    if (!userId) { results.push({ case: tag, pass: null, detail: '查不到userId' }); return; }

    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo);
    if (!bindRes.ok) { results.push({ case: tag, pass: null, detail: `初次绑卡失败: ${JSON.stringify(bindRes)}` }); return; }
    sleep(2);
    const wallets = getUserWithdrawWallets(member.token);
    const wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { results.push({ case: tag, pass: null, detail: '绑卡后查不到钱包' }); return; }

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
        results.push({ case: tag, pass: null, detail: `UpdateUserWallet调用失败: ${JSON.stringify(updateRes)}` });
        return;
    }
    sleep(2);

    const walletsAfter = getUserWithdrawWallets(member.token);
    const walletAfter = walletsAfter.find((w) => w.walletId === wallet.walletId);
    const actualBankName = walletAfter && walletAfter.bankName;
    const corrected = actualBankName === expectedBankName;
    const detail = `后台UpdateUserWallet提交IFSC前缀=${prefix} → 实际bankName="${actualBankName}"；` +
        (corrected ? '✅与前台绑卡/工单一致，同样触发了强制纠正' : '⚠️未触发纠正，后台直接编辑绕开了这条规则');
    results.push({ case: tag, pass: null, detail });
    console.log(`[${tag}] 📋 ${detail}`);
}

// ============================================================
// TC7 工单改银行名(typeId=12, formId=200405) 与规则冲突 → 是否"静默纠正打回原银行"
// ============================================================
function runTC7(adminToken, adminData, tc1Result, dictList, results) {
    const tag = 'TC7';
    console.log(`\n========== [${tag}] 工单改银行名称(typeId=12) 与IFSC规则是否冲突（静默纠正） ==========`);
    if (!tc1Result) {
        console.warn(`[${tag}] ⏭️ 依赖TC1选中的唯一命中银行，跳过`);
        results.push({ case: tag, pass: null, detail: '依赖TC1但TC1未成功' });
        return;
    }
    const { prefix, bankRecord, expectedBankName, verifiedIfsc } = tc1Result;

    const member = registerFreshMember(adminData);
    if (!member) { results.push({ case: tag, pass: false, detail: '注册会员失败' }); return; }

    // 先绑一张卡，IFSC用TC1的唯一命中前缀，预期bankName强制纠正为银行X(expectedBankName)
    const ifsc = verifiedIfsc || buildIfsc(prefix);
    const cardNo = randomDigits(18, true);
    const bindRes = addFrontBankCardRaw(member.token, NEUTRAL_BANK_CODE, '', cardNo, ifsc);
    if (!bindRes.ok) { results.push({ case: tag, pass: false, detail: `初次绑卡失败: ${JSON.stringify(bindRes)}` }); return; }
    sleep(2);
    let wallets = getUserWithdrawWallets(member.token);
    let wallet = wallets.find((w) => w.accountNo === cardNo);
    if (!wallet) { results.push({ case: tag, pass: false, detail: '绑卡后查不到钱包' }); return; }
    console.log(`[${tag}] 初次绑卡后 bankName="${wallet.bankName}"（期望="${expectedBankName}"）`);

    // 找另一家明确不同的、启用中的银行Y，用于"修改银行名称"工单
    const anotherBank = dictList.find((r) => r.code !== bankRecord.code && r.name !== bankRecord.name && r.state === 1);
    if (!anotherBank) { results.push({ case: tag, pass: null, detail: '字典里找不到另一家可用于工单改名的银行' }); return; }
    console.log(`[${tag}] 提交"修改银行名称"工单，把银行名改成另一家："${anotherBank.name}"(code=${anotherBank.code})`);

    const verifyCode = sendToGetVerCode(1, 15, member.phone, adminToken, null, null, true);
    if (!verifyCode) { results.push({ case: tag, pass: null, detail: '获取验证码失败，跳过' }); return; }

    const fields = fetchFormFieldList(200405, member.token);
    if (fields.length === 0) { results.push({ case: tag, pass: null, detail: 'GetFormFieldList(200405) 返回为空，跳过' }); return; }

    const formFields = buildFieldsByTypeCode(fields, {
        BankName: `${anotherBank.code}|${anotherBank.name}`,
        BankAccountNumber: `${wallet.walletId}|${wallet.accountNo}`,
        PhoneEmailCaptcha: verifyCode
    });
    const submitRes = signAndPost({ formId: 200405, workOrderTypeId: 12, formFields }, '/api/WorkOrder/Submit', true, member.token, tag);
    if (!submitRes || submitRes.code !== 0) { results.push({ case: tag, pass: false, detail: `工单提交失败: ${JSON.stringify(submitRes)}` }); return; }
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
    const detail = `工单改名提交目标="${anotherBank.name}" → 回查实际bankName="${actualBankName}"；${phenomenon}`;
    results.push({ case: tag, pass: null, detail });
    console.log(`[${tag}] ${detail}`);
}

// ============================================================
// setup / default
// ============================================================
export function setup() {
    const envConfig = getEnvByTenantId(tenantId);
    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${TAG}] 管理员登录失败`);
    const adminData = { token: adminToken, envConfig, tenantId };

    const dictList = getBankDictionaryList(adminToken, true);
    const classification = classifyPrefixes(dictList);

    return { adminToken, adminData, dictList, classification };
}

export default function (data) {
    const { adminToken, adminData, dictList, classification } = data;
    const results = [];

    console.log(`\n################ IFSC自动校验规则验证 租户=${tenantId} ################`);

    const tc1Result = runTC1(adminToken, adminData, classification, results);
    sleep(1);
    runTC1b(adminToken, adminData, tc1Result, results);
    sleep(1);
    runTC2(adminToken, adminData, classification, dictList, results);
    sleep(1);
    runTC3(adminToken, adminData, classification, dictList, results);
    sleep(1);
    runTC4(adminToken, adminData, tc1Result, results);
    sleep(1);
    runTC5(adminToken, adminData, tc1Result, results);
    sleep(1);
    runTC6(adminToken, adminData, tc1Result, results);
    sleep(1);
    runTC7(adminToken, adminData, tc1Result, dictList, results);

    console.log(`\n========== 全部验证结果汇总 ==========`);
    results.forEach((r) => {
        const mark = r.pass === null ? '📋记录(无预设对错)' : r.pass ? '✅通过' : '❌不符合预期';
        console.log(`${r.case}: ${mark} - ${r.detail}`);
    });
}
