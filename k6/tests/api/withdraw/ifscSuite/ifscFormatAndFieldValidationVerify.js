/**
 * 前台绑卡接口（/api/Withdraw/AddUserWithdrawWallet）IFSC格式校验 + 通用字段校验
 * 印度绑定银行卡IFSC自动校验脚本
 *
 * 补齐测试用例清单里 Module C-1（IFSC基础格式）+ Module D（holderName/accountNo/
 * mobileNo等通用字段）那批还没实跑验证过的场景。注意：这批测的是"提交格式本身
 * 合不合法"，跟 ifscAutoMatchVerify.js 测的"IFSC匹配到银行后是否纠正bankName"
 * 是两个独立维度——这里故意都用确定无命中(IIII前缀)的IFSC，排除自动纠正逻辑的
 * 干扰，只关注格式校验本身。
 *
 * 覆盖：
 *   C02 IFSC长度不足/超长
 *   C03 IFSC第5位不是固定的"0"
 *   C04 IFSC前4位含数字/特殊符号（不是纯字母）
 *   C05 IFSC小写（大小写是否敏感）
 *   C06 IFSC首尾空白（是否自动trim）
 *   C07 IFSC为空/缺失
 *   D01 holderName 空/超长/SQL注入payload
 *   D02 accountNo 格式（过短/过长/非数字）
 *   D05 同一会员重复绑定完全相同的 bankCode+accountNo+ifscCode 组合
 *
 * 2026-11-28：对照组/C02a~C07/D01a~D05 每条用例都各自独立
 * registerFreshMember，严格保证一个会员只跑一条用例；结果汇总现在带上
 * 每条用例实际使用的会员手机号（见 lib/ifscCommon.js 的
 * createResultRecorder），方便按会员账号回溯"哪个会员跑的哪条用例"。
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 ifscFormatAndFieldValidationVerify.js
 */
import { sleep, check } from 'k6';
import { addFrontBankCardRaw } from '../addWalletApi.js';
import { randomDigits } from '../../../../libs/common/random.js';
import { NEUTRAL_BANK_CODE, setupAdminAndEnv, registerFreshMember, createResultRecorder } from './lib/ifscCommon.js';

export const options = { vus: 1, iterations: 1 };
const TAG = 'IfscFormatVerify';
const tenantId = __ENV.TENANT_ID || '3004';
const VALID_NEUTRAL_IFSC = 'IIII0ABCDEF'; // 确定无命中前缀，11位合法格式，用作"对照组"基线

export function setup() {
    const { adminData } = setupAdminAndEnv(tenantId, TAG);
    return { adminData };
}

export default function (data) {
    const { adminData } = data;
    const { rec, summarize } = createResultRecorder();

    // ---------- 对照组：合法格式应该能绑定成功 ----------
    const memberBaseline = registerFreshMember(adminData, TAG);
    if (!memberBaseline) { console.error(`[${TAG}] 对照组账号注册失败，中止`); return; }
    const baselineCard = randomDigits(18, true);
    const r_baseline = addFrontBankCardRaw(memberBaseline.token, NEUTRAL_BANK_CODE, '', baselineCard, VALID_NEUTRAL_IFSC);
    rec('对照组', check(null, { '对照组：合法格式应绑定成功': () => r_baseline.ok === true }), `IFSC="${VALID_NEUTRAL_IFSC}" → ${JSON.stringify(r_baseline)}`, memberBaseline.phone);
    sleep(2);

    // ---------- C02 长度不足/超长 ----------
    const memberC02a = registerFreshMember(adminData, TAG);
    const r_tooShort = memberC02a ? addFrontBankCardRaw(memberC02a.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), 'IIII012345') : null; // 10位
    rec('C02a', check(null, { 'C02a IFSC10位(不足)应被拒绝': () => !r_tooShort || r_tooShort.ok === false }), `10位IFSC → ${JSON.stringify(r_tooShort)}`, memberC02a && memberC02a.phone);
    sleep(2);

    const memberC02b = registerFreshMember(adminData, TAG);
    const r_tooLong = memberC02b ? addFrontBankCardRaw(memberC02b.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), 'IIII0ABCDEFG') : null; // 12位
    rec('C02b', check(null, { 'C02b IFSC12位(超长)应被拒绝': () => !r_tooLong || r_tooLong.ok === false }), `12位IFSC → ${JSON.stringify(r_tooLong)}`, memberC02b && memberC02b.phone);
    sleep(2);

    // ---------- C03 第5位不是固定"0" ----------
    const memberC03 = registerFreshMember(adminData, TAG);
    const r_badFifth = memberC03 ? addFrontBankCardRaw(memberC03.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), 'IIII1ABCDEF') : null;
    rec('C03', check(null, { 'C03 第5位非0应被拒绝': () => !r_badFifth || r_badFifth.ok === false }), `第5位="1" → ${JSON.stringify(r_badFifth)}`, memberC03 && memberC03.phone);
    sleep(2);

    // ---------- C04 前4位含数字/特殊符号 ----------
    const memberC04 = registerFreshMember(adminData, TAG);
    const r_badPrefix = memberC04 ? addFrontBankCardRaw(memberC04.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), 'II1I0ABCDEF') : null;
    rec('C04', check(null, { 'C04 前4位含数字应被拒绝': () => !r_badPrefix || r_badPrefix.ok === false }), `前4位="II1I" → ${JSON.stringify(r_badPrefix)}`, memberC04 && memberC04.phone);
    sleep(2);

    // ---------- C05 小写IFSC ----------
    const memberC05 = registerFreshMember(adminData, TAG);
    const r_lowercase = memberC05 ? addFrontBankCardRaw(memberC05.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), 'iiii0abcdef') : null;
    rec('C05', r_lowercase !== null, `全小写IFSC → ${JSON.stringify(r_lowercase)}（如实记录，不预设对错——确认大小写是否敏感）`, memberC05 && memberC05.phone);
    sleep(2);

    // ---------- C06 首尾空白 ----------
    const memberC06 = registerFreshMember(adminData, TAG);
    const r_whitespace = memberC06 ? addFrontBankCardRaw(memberC06.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), '  IIII0ABCDEF  ') : null;
    rec('C06', r_whitespace !== null, `首尾带空格 → ${JSON.stringify(r_whitespace)}（如实记录，不预设对错——确认是否自动trim）`, memberC06 && memberC06.phone);
    sleep(2);

    // ---------- C07 IFSC为空 ----------
    const memberC07 = registerFreshMember(adminData, TAG);
    const r_emptyIfsc = memberC07 ? addFrontBankCardRaw(memberC07.token, NEUTRAL_BANK_CODE, '', randomDigits(18, true), '') : null;
    // addFrontBankCardRaw 的 ifscCode='' 会触发内部 generateIFSC() 随机生成，不能真正测"传空值"，
    // 这里直接走底层验证必填校验（预期：前端必填，接口层面传空应报错，但如果内部兜底成随机生成，
    // 说明这里没法用现成封装测空值场景，如实记录）
    rec('C07', r_emptyIfsc !== null, `ifscCode="" → ${JSON.stringify(r_emptyIfsc)}（注：封装函数对空字符串会自动生成随机IFSC，不是真正测试"传空值"，仅供参考）`, memberC07 && memberC07.phone);
    sleep(2);

    // ---------- D01 holderName ----------
    const memberD01a = registerFreshMember(adminData, TAG);
    const r_emptyName = memberD01a ? addFrontBankCardRaw(memberD01a.token, NEUTRAL_BANK_CODE, ' ', randomDigits(18, true), VALID_NEUTRAL_IFSC) : null;
    rec('D01a', r_emptyName !== null, `holderName=" "(空白) → ${JSON.stringify(r_emptyName)}`, memberD01a && memberD01a.phone);
    sleep(2);

    const memberD01b = registerFreshMember(adminData, TAG);
    const sqlName = "Robert'); DROP TABLE Users;--";
    const r_sqlName = memberD01b ? addFrontBankCardRaw(memberD01b.token, NEUTRAL_BANK_CODE, sqlName, randomDigits(18, true), VALID_NEUTRAL_IFSC) : null;
    rec('D01b', r_sqlName !== null, `holderName含SQL注入payload → ${JSON.stringify(r_sqlName)}（不应导致异常，仅记录结果）`, memberD01b && memberD01b.phone);
    sleep(2);

    // ---------- D02 accountNo ----------
    const memberD02a = registerFreshMember(adminData, TAG);
    const r_shortAcc = memberD02a ? addFrontBankCardRaw(memberD02a.token, NEUTRAL_BANK_CODE, '', '123', VALID_NEUTRAL_IFSC) : null;
    rec('D02a', check(null, { 'D02a accountNo过短(3位)应被拒绝': () => !r_shortAcc || r_shortAcc.ok === false }), `accountNo="123" → ${JSON.stringify(r_shortAcc)}`, memberD02a && memberD02a.phone);
    sleep(2);

    const memberD02b = registerFreshMember(adminData, TAG);
    const r_nonNumAcc = memberD02b ? addFrontBankCardRaw(memberD02b.token, NEUTRAL_BANK_CODE, '', 'ABCDEFGHIJKLMNOPQR', VALID_NEUTRAL_IFSC) : null;
    rec('D02b', r_nonNumAcc !== null, `accountNo="ABCDEFGHIJKLMNOPQR"(非数字18位) → ${JSON.stringify(r_nonNumAcc)}（如实记录，不预设对错）`, memberD02b && memberD02b.phone);
    sleep(2);

    // ---------- D05 同一会员重复绑定完全相同的卡 ----------
    const memberD05 = registerFreshMember(adminData, TAG);
    if (memberD05) {
        const dupCard = randomDigits(18, true);
        const dupIfsc = 'IIII0DUPTST';
        const first = addFrontBankCardRaw(memberD05.token, NEUTRAL_BANK_CODE, '', dupCard, dupIfsc);
        sleep(2);
        const second = addFrontBankCardRaw(memberD05.token, NEUTRAL_BANK_CODE, '', dupCard, dupIfsc);
        rec('D05', first.ok !== undefined && second.ok !== undefined,
            `同会员重复绑定相同卡号+IFSC → 第1次=${JSON.stringify(first)}  第2次=${JSON.stringify(second)}（如实记录，不预设对错——确认是否允许重复/会否去重拦截）`, memberD05.phone);
    } else {
        rec('D05', null, '账号注册失败，跳过');
    }

    summarize();
}
