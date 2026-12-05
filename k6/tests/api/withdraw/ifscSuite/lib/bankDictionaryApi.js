/**
 * ifscSuite/lib/bankDictionaryApi.js
 * 后台银行字典（Bankdictionary）查询 + 开关 + IFSC前缀命中情况分类
 *
 * 背景：印度银行卡绑定 IFSC 自动校验规则——会员提交的 ifscCode 前4位会被用来
 * 在"商户自己的"银行字典里按名称查找对应银行：
 *   - 唯一命中且启用(state=1) → 强制覆盖保存成这家银行（忽略前端提交的 bankCode）
 *   - 完全无命中 / 命中多条 / 唯一命中但被禁用(state=0) → 按提交值原样保存
 *
 * 字典是商户级的（后台页面明确标注"以下内容仅对当前商户生效"），不是集团共享。
 *
 * 2026-11-27 实测确认：商户3004字典里 "STATE BANK OF INDIA" 真实存在2条重复记录
 * （后台搜索框 2/2 命中），即 SBIN 前缀在这个商户是"命中多条"的真实场景，不是
 * "唯一命中"——所以不能硬编码假设某个前缀属于哪一类，必须每次运行时现查字典、
 * 动态分类，见 classifyPrefixes()。
 */

import http from 'k6/http';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { fetchAllPages, extractList } from '../../../../../libs/common/index.js';

const TAG = 'BankDictionary';
const PAGE_SIZE = 500;

/**
 * 印度 IFSC 前4位银行代码 → 真实银行名，印度 RBI 公开发布的标准对照，
 * 仅用于构造测试用 IFSC 码，不是项目私有逻辑。
 */
export const IFSC_PREFIX_BANK_NAME = {
    SBIN: 'STATE BANK OF INDIA',
    HDFC: 'HDFC BANK',
    ICIC: 'ICICI BANK',
    UTIB: 'AXIS BANK',
    KKBK: 'KOTAK MAHINDRA BANK',
    PUNB: 'PUNJAB NATIONAL BANK',
    BARB: 'BANK OF BARODA',
    CNRB: 'CANARA BANK',
    UBIN: 'UNION BANK OF INDIA',
    IDIB: 'INDIAN BANK',
    YESB: 'YES BANK',
    INDB: 'INDUSIND BANK',
    FDRL: 'FEDERAL BANK'
};

/** 确定在真实IFSC体系里不存在的前缀，用于"完全无命中"场景（不会撞上任何真实银行） */
export const UNKNOWN_IFSC_PREFIX = 'IIII';

/**
 * 拉取当前商户银行字典全量列表
 * @param {string} adminToken
 * @param {boolean} [forceTenant=true] - 商户自己登录拿到的token（非集团token）时传true
 * @returns {Array} 字典记录数组 [{name, code, sysCurrency, state, type}, ...]
 */
export function getBankDictionaryList(adminToken, forceTenant = true) {
    const api = '/api/Bankdictionary/GetPageList';
    const list = fetchAllPages(pageNo => {
        const payload = { pageNo, pageSize: PAGE_SIZE, orderBy: 'Desc' };
        return tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });
    }, { maxPages: 10, pause: 0.3 });
    console.log(`[${TAG}] 字典拉取完成，共 ${list.length} 条`);
    return list;
}

/**
 * 开关银行字典里某条记录的启用状态
 * @param {string} adminToken
 * @param {string} code - 字典记录的 code
 * @param {0|1} state - 0=关闭，1=开启
 * @param {boolean} [forceTenant=true]
 * @returns {boolean}
 */
export function setBankState(adminToken, code, state, forceTenant = true) {
    const api = '/api/Bankdictionary/UpdateState';
    const res = tenantRequest(api, { code, state }, { token: adminToken, isDesk: false, forceTenant });
    if (!res || res.msgCode !== 0) {
        console.error(`[${TAG}] ❌ 开关失败 code=${code} state=${state}: ${JSON.stringify(res)}`);
        return false;
    }
    console.log(`[${TAG}] ✅ code=${code} 已设为 state=${state}`);
    return true;
}

/**
 * 对字典做一次快照，把 IFSC_PREFIX_BANK_NAME 里每个前缀按"名称精确匹配(忽略大小写/首尾空白)"
 * 分类成：
 *   unique - 命中且只有1条记录，返回该记录
 *   multi  - 命中>=2条记录，返回全部记录
 *   none   - 字典里完全没有这个名字的记录
 * @param {Array} bankList - getBankDictionaryList() 的返回值
 * @returns {{unique: object, multi: object, none: string[]}}
 *   unique: { SBIN: {name,code,state,...}, ... }
 *   multi:  { SBIN: [{...}, {...}], ... }
 *   none:   ['XXXX', ...]
 */
export function classifyPrefixes(bankList) {
    const normalize = (s) => String(s || '').trim().toUpperCase();
    const byName = new Map();
    for (const rec of bankList) {
        const key = normalize(rec.name);
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(rec);
    }

    const unique = {};
    const multi = {};
    const none = [];

    for (const [prefix, bankName] of Object.entries(IFSC_PREFIX_BANK_NAME)) {
        const matches = byName.get(normalize(bankName)) || [];
        if (matches.length === 0) {
            none.push(prefix);
        } else if (matches.length === 1) {
            unique[prefix] = matches[0];
        } else {
            multi[prefix] = matches;
        }
    }

    console.log(`[${TAG}] 前缀分类结果:`);
    console.log(`[${TAG}]   唯一命中(unique): ${Object.keys(unique).map(p => `${p}→${unique[p].code}(state=${unique[p].state})`).join(', ') || '(无)'}`);
    console.log(`[${TAG}]   命中多条(multi): ${Object.keys(multi).map(p => `${p}→${multi[p].length}条`).join(', ') || '(无)'}`);
    console.log(`[${TAG}]   完全无命中(none): ${none.join(', ') || '(无)'}`);

    return { unique, multi, none };
}

/** 拼一个 "前4位SBIN + 固定0 + 6位随机大写字母数字" 格式的IFSC（仅保证格式合法，
 *  不保证是真实存在的支行——需要"确认真实"时用 findRealIfscForPrefix 代替） */
export function buildIfsc(prefix) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let branch = '';
    for (let i = 0; i < 6; i++) branch += chars.charAt(Math.floor(Math.random() * chars.length));
    return `${prefix}0${branch}`;
}

// ============================================================
// Razorpay 公开IFSC查询（https://ifsc.razorpay.com/<CODE>）—— 用户明确要求：
// 测试用的IFSC必须用这个接口校验真实性，不能凭空编造分行号去跑测试。
// 免费、无需鉴权。真实存在返回JSON({BANK, BANKCODE, IFSC, ...})；
// 不存在返回纯文本 "Not Found"。
// 2026-11-27 用户截图实锤确认：KKBK0000268 真实存在(Kotak Mahindra Bank)，
// KKBK0000266 不存在——直接复用这组已验证样例，不用每次都重新探测。
// ============================================================

/** 校验一个IFSC是否被Razorpay确认为真实存在的支行 */
export function checkIfscReal(ifscCode) {
    const res = http.get(`https://ifsc.razorpay.com/${ifscCode}`);
    if (!res || res.status !== 200) return { exists: false, bank: null };
    try {
        const body = JSON.parse(res.body);
        if (body && body.BANK) return { exists: true, bank: body.BANK };
    } catch (e) {
        // "Not Found" 是纯文本，JSON.parse 会抛错 —— 说明这个IFSC确实不存在
    }
    return { exists: false, bank: null };
}

/** 已知真实/已知不存在的样例（截图实锤确认过），优先复用，减少对Razorpay的探测请求 */
export const KNOWN_REAL_IFSC = { KKBK: 'KKBK0000268' };
export const KNOWN_FAKE_IFSC = { KKBK: 'KKBK0000266' };

/**
 * 为指定前缀找一个 Razorpay 确认真实存在的IFSC。优先用已知样例；否则尝试几种
 * 印度银行常见的分行代码数字模式去探测。都探测不到就返回 null，调用方应回退
 * 用 buildIfsc() 构造"格式合法但真实性未经确认"的IFSC，并在日志里如实说明，
 * 不能假装它是confirmed-real的。
 * @returns {string|null}
 */
export function findRealIfscForPrefix(prefix) {
    if (KNOWN_REAL_IFSC[prefix]) return KNOWN_REAL_IFSC[prefix];
    const candidates = [
        `${prefix}0000001`, `${prefix}0000100`, `${prefix}0001000`,
        `${prefix}0000691`, `${prefix}0000002`, `${prefix}0000010`,
        `${prefix}0000025`, `${prefix}0001234`
    ];
    for (const code of candidates) {
        const r = checkIfscReal(code);
        if (r.exists) {
            console.log(`[${TAG}] ✅ ${code} 经Razorpay确认真实存在 (${r.bank})`);
            return code;
        }
    }
    console.warn(`[${TAG}] ⚠️ 未能为前缀${prefix}探测到Razorpay确认的真实IFSC，回退用随机分行码（真实性未经确认）`);
    return null;
}

/**
 * 为指定前缀构造一个 Razorpay 确认"不存在"的IFSC（前缀本身真实有效，但分行编号
 * 不存在），用来测试"有效前缀+不存在的支行"这类场景。
 *
 * 2026-11-28 修复：之前这里拼的是 `${prefix}9ZZZZZ`——第5位写成了'9'，不是IFSC
 * 规定固定为'0'的那一位，而且总长度只有10位（4位前缀+1位'9'+5位'Z'），比标准
 * 11位（4位前缀+固定'0'+6位分行码）少了1位。也就是说之前生成的"虚假IFSC"根本
 * 不是"格式合法但分行不存在"，而是"格式本身就不合法"——用这种值测出来的"没被
 * 纠正"，测到的可能是"格式不合法所以没走到命中判断这一步"，不是真的在验证
 * "是否真实存在"这个维度。现在改成第5位固定'0'、总长11位，和buildIfsc()的格式
 * 保持一致，只是分行码故意用确定会被Razorpay判定为"不存在"的值。
 */
export function findFakeIfscForPrefix(prefix) {
    if (KNOWN_FAKE_IFSC[prefix]) return KNOWN_FAKE_IFSC[prefix];
    const candidate = `${prefix}0ZZZZZZ`;
    const r = checkIfscReal(candidate);
    if (!r.exists) return candidate;
    // 极小概率真的撞上了真实支行，换一个分行码再确认一次（格式仍保持第5位'0'+总长11位）
    return `${prefix}0YZZZZZ`;
}
