/**
 * ifscSuite/lib/ifscCommon.js
 * IFSC 自动校验测试套件的公共基础设施，供 ifscSuite/ 目录下所有验证脚本共用。
 *
 * 之前这套测试是 ifscAutoMatchVerify.js / bankDictionaryEdgeCasesVerify.js /
 * ifscFormatAndFieldValidationVerify.js 各写各的 registerFreshMember、结果
 * 记录小工具、setup 组装逻辑，内容几乎一字不差——抽到这里统一维护一份。
 *
 * 导出：
 *   NEUTRAL_BANK_CODE        - 和IFSC完全无关的"中性"银行码常量
 *   setupAdminAndEnv         - 管理员登录 + 当前租户envConfig
 *   registerFreshMember      - 现场注册一个全新会员账号
 *   getUserId                - 按account查userId（带重试）
 *   getUserWithdrawWallets   - 查会员已绑定的银行卡钱包列表
 *   fetchFormFieldList       - 拉取工单动态表单字段定义
 *   buildFieldsByTypeCode    - 按字段定义构造 formFields 数组
 *   createResultRecorder     - 统一的 rec()/summarize() 结果收集器
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { getEnvByTenantId } from '../../../../../config/envconfig.js';
import { sendRequest } from '../../../common/request.js';
import { phoneRegister } from '../../../login/register.test.js';
import { generateRandomPhone } from '../../../../utils/accountGenerator.js';

/**
 * 和提交IFSC完全无关的"中性"银行码，用来模拟会员/前端提交的 bankCode。
 *
 * 2026-11-27 实测发现：原先用的 INR10125（RAJGURUNAGAR SAHAKARI BANK LIMITED）
 * 当前 state=0（已被禁用），前台绑卡接口会直接报 msgCode=10010
 * "The bank code not exists" 拒绝整个请求——绑卡接口对 bankCode 的校验会
 * 连带校验它是否启用，和"IFSC匹配后是否纠正bankName"是两个独立的校验点。
 * 换成 INR10265（TELANGANA GRAMEENA BANK），已用诊断脚本确认 state=1 且
 * 名称不在 bankDictionaryApi.js 的 IFSC_PREFIX_BANK_NAME 映射表里（不会被
 * 误判成任何前缀的"唯一命中"对象）。这是共享测试后台，字典记录状态可能被
 * 其他人改动，如果未来又遇到类似"The bank code not exists"，先怀疑这个
 * 常量对应的银行是不是又被禁用了，不要假设是代码逻辑的问题。
 */
export const NEUTRAL_BANK_CODE = 'INR10265';

/** 管理员登录 + 当前租户envConfig，返回统一的 {adminToken, adminData} 结构 */
export function setupAdminAndEnv(tenantId, tag) {
    const envConfig = getEnvByTenantId(tenantId);
    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${tag}] 管理员登录失败`);
    return { adminToken, adminData: { token: adminToken, envConfig, tenantId } };
}

/** 现场注册一个全新会员账号（phoneRegister），不依赖任何预采集账号池，保证独立可重复运行 */
export function registerFreshMember(adminData, tag) {
    const countryCode = adminData.envConfig.COUNTRY_CODE || '91';
    const phone = generateRandomPhone(countryCode);
    const res = phoneRegister(phone, adminData, 'qwer1234', '');
    const token = res && res.data && res.data.token;
    if (!token) {
        console.error(`[${tag}] ❌ 注册会员失败: ${phone} res=${JSON.stringify(res)}`);
        return null;
    }
    return { token, phone };
}

/** 按account查userId，带重试（新注册会员短暂延迟后才能被GetPageList查到是正常现象） */
export function getUserId(adminToken, account, retries = 4, forceTenant = true) {
    for (let i = 0; i <= retries; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false, forceTenant });
        const userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) return userId;
        console.warn(`[GetUserId] 账号${account}暂时查不到userId(第${i + 1}次)，2s后重试`);
        sleep(2);
    }
    return null;
}

/** 查会员自己已绑定的银行卡钱包列表 */
export function getUserWithdrawWallets(memberToken) {
    const res = sendRequest({ withdrawType: 'BankCard' }, '/api/Withdraw/GetUserWithdrawWallet', 'IfscCommon', true, memberToken);
    return Array.isArray(res) ? res : [];
}

/** 拉取工单动态表单字段定义，避免硬编码 fieldId */
export function fetchFormFieldList(formId, memberToken) {
    const res = sendRequest({ formId }, '/api/WorkOrder/GetFormFieldList', 'IfscCommon', true, memberToken);
    return (res && res.formFields) || [];
}

/** 按 GetFormFieldList 返回的字段定义，把 {typeCode: value} 映射成 formFields 数组（只填有值的） */
export function buildFieldsByTypeCode(fields, valuesByTypeCode) {
    const out = [];
    for (const f of fields) {
        if (Object.prototype.hasOwnProperty.call(valuesByTypeCode, f.typeCode)) {
            out.push({ typeCode: f.typeCode, fieldId: f.id, fieldValue: String(valuesByTypeCode[f.typeCode]) });
        }
    }
    return out;
}

/**
 * 创建一个结果收集器：rec(name, pass, detail, member) 记录一条，summarize() 统一打印汇总。
 * pass: true=通过 / false=不符合预期 / null=仅记录现象，不预设对错
 * member: 该用例实际使用的会员账号标识（一般传 member.phone）。每条用例独立
 *         registerFreshMember 时都应该把这个会员传进来，这样最终汇总才能
 *         按"哪个会员跑了哪条用例"追溯；纯后台操作、或还没走到注册会员那
 *         一步就提前return的场景可以不传，汇总里会显示"会员=无"。
 */
export function createResultRecorder() {
    const results = [];
    const rec = (name, pass, detail, member) => {
        results.push({ name, pass, detail, member });
        const memberTag = member ? `[会员:${member}]` : '';
        console.log(`[${name}]${memberTag} ${pass === null ? '📋' : pass ? '✅' : '❌'} ${detail}`);
    };
    const summarize = () => {
        console.log(`\n========== 全部结果汇总（用例 | 会员 | 结果 | 说明/原因） ==========`);
        results.forEach((r) => {
            const statusText = r.pass === null ? '📋记录' : r.pass ? '✅通过' : '❌不符合预期';
            console.log(`${r.name} | 会员=${r.member || '无'} | ${statusText} | ${r.detail}`);
        });
    };
    return { rec, results, summarize };
}
