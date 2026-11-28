/**
 * blacklistDeviceSuite/lib/blacklistDeviceCommon.js
 * 黑名单设备号扩展(Linear 2300)验证套件的公共基础设施：管理员登录、按指定
 * 设备号/浏览器指纹现场注册会员、统一结果汇总。完整背景/规则见同目录上一级的
 * TESTCASES.md。
 *
 * 2026-11-28：和 ifscSuite/lib/ifscCommon.js 的 setupAdminAndEnv 不同——这里
 * tenantAdminLogin 不传第二个参数，用默认的 forceTenant=false（走集团路由），
 * 不要照抄 ifscCommon.js 里硬编码 tenantAdminLogin(tenantId, true) 的写法（那是
 * 刻意绕开集团、强制走商户自己域名的"逃生舱口"写法）。用户已明确提醒本次(环境
 * 3004)后台默认要走集团后台。
 */
import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { getEnvByTenantId } from '../../../../../config/envconfig.js';
import { phoneRegister } from '../../../login/register.test.js';
import { generateRandomPhone } from '../../../../utils/accountGenerator.js';

export { generateCryptoRandomString } from '../../../../utils/utils.js';

/** 管理员登录 + 当前租户envConfig，返回统一的 {adminToken, adminData} 结构（默认走集团路由） */
export function setupAdminAndEnv(tenantId, tag) {
    const envConfig = getEnvByTenantId(tenantId);
    const adminToken = tenantAdminLogin(tenantId); // 不传forceTenant，默认false=集团路由
    if (!adminToken) throw new Error(`[${tag}] 管理员登录失败`);
    return { adminToken, adminData: { token: adminToken, envConfig, tenantId } };
}

/** 按account查userId，带重试（新注册会员短暂延迟后才能被GetPageList查到是正常现象） */
export function getUserId(adminToken, account, retries = 4) {
    for (let i = 0; i <= retries; i++) {
        const pageResp = tenantRequest('/api/Users/GetPageList', { account, pageNo: 1, pageSize: 10 }, { token: adminToken, isDesk: false });
        const userId = pageResp && pageResp.data && pageResp.data.list && pageResp.data.list[0] && pageResp.data.list[0].userId;
        if (userId) return userId;
        console.warn(`[GetUserId] 账号${account}暂时查不到userId(第${i + 1}次)，2s后重试`);
        sleep(2);
    }
    return null;
}

/**
 * 现场注册一个全新会员账号，支持指定 deviceId(设备号)/browserId(浏览器指纹)——
 * 直接复用项目现有 phoneRegister 的 deviceOverride/browserOverride 参数，不需要
 * 新写注册逻辑。
 * @param {object} adminData - setupAdminAndEnv 返回的 adminData
 * @param {string} tag - 日志标签
 * @param {string} [deviceOverride=''] - 指定设备号，不传则为空字符串（和phoneRegister默认一致）
 * @param {string} [browserOverride=''] - 指定浏览器指纹，不传则phoneRegister内部随机生成32位
 * @returns {{phone:string, token:string, userId:(number|null), deviceId:string, browserId:string}|null}
 */
export function registerFreshMemberWithDevice(adminData, tag, deviceOverride = '', browserOverride = '') {
    const countryCode = adminData.envConfig.COUNTRY_CODE || '91';
    const phone = generateRandomPhone(countryCode);
    const res = phoneRegister(phone, adminData, 'qwer1234', '', null, deviceOverride, browserOverride);
    const token = res && res.data && res.data.token;
    if (!token) {
        console.error(`[${tag}] ❌ 注册会员失败: ${phone} res=${JSON.stringify(res)}`);
        return null;
    }
    const userId = getUserId(adminData.token, phone);
    if (!userId) {
        console.error(`[${tag}] ⚠️ 注册成功但查不到userId: ${phone}（关联拉黑类用例无法继续）`);
    }
    return { phone, token, userId, deviceId: deviceOverride, browserId: browserOverride };
}

/**
 * 创建一个结果收集器：rec(name, pass, detail, member) 记录一条，summarize() 统一打印汇总。
 * pass: true=通过 / false=不符合预期 / null=仅记录现象，不预设对错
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
