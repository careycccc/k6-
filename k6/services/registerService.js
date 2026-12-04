/**
 * 账号注册服务
 * 提供多租户账号注册功能
 */

import { sleep } from 'k6';
import { phoneRegister, emailRegister, getLastRegisterError, isRateLimitError } from '../tests/api/login/register.test.js';
import { generateRandomPhone, generateRandomEmail } from '../tests/utils/accountGeneratorFaker.js';
import { getEnvByTenantId } from '../config/envconfig.js';
import { httpClient } from '../libs/http/client.js';

/**
 * 为指定租户注册账号
 * @param {string} tenantId - 租户ID (如 "3001", "3002", "3003", "3004")
 * @param {string} registerType - 注册类型 ("phone" 或 "email")
 * @param {number} count - 注册数量，默认1个
 * @param {string} password - 密码，默认 "qwer1234"
 * @param {string} countryCode - 国家区号，默认使用环境配置中的区号
 * @returns {object[]} 账号信息列表
 */
export function registerAccountsForTenant(tenantId, registerType = 'phone', count = 1, password = 'qwer1234', countryCode = null) {
    console.log(`========================================`);
    console.log(`[注册服务] 开始为租户 ${tenantId} 注册 ${count} 个${registerType === 'phone' ? '手机号' : '邮箱'}账号`);

    // 1. 获取租户环境配置
    const envConfig = getEnvByTenantId(tenantId);
    if (!envConfig) {
        throw new Error(`租户 ${tenantId} 的配置不存在`);
    }

    // 如果没有指定区号，使用环境配置中的区号
    const finalCountryCode = countryCode || envConfig.COUNTRY_CODE || '91';
    console.log(`[注册服务] 使用区号: ${finalCountryCode}`);

    console.log(`[注册服务] 使用环境配置:`, {
        adminUrl: envConfig.BASE_ADMIN_URL,
        deskUrl: envConfig.BASE_DESK_URL,
        tenantId: envConfig.TENANTID
    });

    // 2. 临时切换环境配置（设置 httpClient 的 baseUrl）
    //    2026-12-03修复：这里原来还有两行 process.env.BASE_ADMIN_URL/BASE_DESK_URL 赋值+
    //    finally里的"恢复"逻辑——k6沙箱(goja/sobek)没有Node.js的全局process对象，一旦真的
    //    跑到这个函数(之前只做过k6 inspect静态校验，没真正run过)就会ReferenceError直接
    //    崩掉整个VU迭代。这两行从来没被任何下游代码读取过(httpClient走的是下面
    //    httpClient.adminBaseUrl/deskBaseUrl这两个JS对象属性，不是环境变量)，是死代码，
    //    直接删掉，不改变实际行为。

    // 临时修改 httpClient 的配置
    httpClient.adminBaseUrl = envConfig.BASE_ADMIN_URL;
    httpClient.deskBaseUrl = envConfig.BASE_DESK_URL;

    // 2026-12-03实跑第二次修正：原来这里还有一步"后台登录拿adminToken"(AdminLogin(true)，
    // 走商户自己独立账号，forceTenant=true)，登录失败会throw中止整个注册流程。但下面
    // phoneRegister/emailRegister的`data`参数(第2个形参)在函数体里根本没被用到——
    // 两个函数的注释都写着"data - setup 返回的数据对象（兼容保留，不再用 token）"，
    // /api/Home/Register本身是公开注册接口，不需要任何管理员token。这步登录是死代码+
    // 不必要的失败点：3003商户哪怕前台注册完全正常，也会因为这步"顺手"去登一个压根
    // 用不上的后台账号(carey3003，在后端"Backend account not exists")而被拖垮。
    // 直接删掉，`data`参数传null占位。
    const data = null;
    const accounts = [];

    // 4. 批量注册账号
    // 2026-12-03用户实测反馈(第一次)：3003商户上脚本生成的某个具体号码被拒"Phone
    // number is wrong"(msgCode 5014)，但用户手动单独发一次请求立即注册成功。第一次
    // 以为是号段校验问题加了"立即换号重试"，结果第2/3次重试(零延迟)反而全部变成
    // msgCode=13"Too frequent access"——证实这是限流，不是号段问题，且"零延迟重试"
    // 本身就会触发限流(之前捶老会员那段流程已经对这个商户连续发了近20次请求)。
    // 项目register.test.js里本来就有现成的getLastRegisterError/isRateLimitError
    // (全项目统一约定msgCode===13才算限流，其它业务错误"应该快速失败"不值得重试)，
    // 改用这套机制：只有真的限流才退避重试，其它业务错误(比如5014)只重试1次核实不是
    // 偶发，仍失败就放弃，不再无意义地连续发请求加重限流。
    const MAX_ATTEMPTS_PER_ACCOUNT = 3;
    const RATE_LIMIT_BACKOFF_SEC = 8;
    const NORMAL_RETRY_BACKOFF_SEC = 2;
    for (let i = 0; i < count; i++) {
        console.log(`[注册服务] 正在注册第 ${i + 1}/${count} 个账号...`);

        let accountInfo = null;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_ACCOUNT; attempt++) {
            let userName, accountType;

            if (registerType === 'phone') {
                userName = generateRandomPhone(finalCountryCode);
                accountType = '手机号';
            } else {
                userName = generateRandomEmail();
                accountType = '邮箱';
            }

            console.log(`[注册服务] 生成的${accountType}(第${attempt}次尝试): ${userName}`);

            // 执行注册
            // 2026-12-04修复：上一次改动曾把finalCountryCode传进phoneRegister的第6个形参位，
            // 但phoneRegister(userName, data, password, inviteCode, captchaId, deviceOverride,
            // browserOverride)第6个形参其实是deviceOverride(设备号覆盖值)，不是国家区号——
            // 区号早已经通过上面generateRandomPhone(finalCountryCode)体现在userName(手机号
            // 字符串本身)里了，不需要再单独传给phoneRegister。这个手误导致所有走这条路径
            // 注册的账号deviceId字段被写成了固定的区号字符串(3004=91/3006=880/3007=92等)，
            // 同租户下所有这样注册出来的账号deviceId其实都相同——如果后端"关联拉黑"的
            // freezeCategoryType包含设备号维度，拉黑一个账号就可能连带牵连同租户所有其它
            // 账号。去掉这个多余参数，deviceId恢复默认空字符串(每次注册各自独立，不固定)。
            let response;
            if (registerType === 'phone') {
                response = phoneRegister(userName, data, password);
            } else {
                response = emailRegister(userName, data, password);
            }

            // 2026-12-03实跑修正：handleRegisterResponse成功时返回的结构是
            // {headers, data: {token, ...}, code, msg}——真正的token在response.data.token，
            // 不是response.token。之前这里一直判断/取response.token(永远是undefined)，
            // 导致哪怕后台注册完全成功(code:0, msg:"Succeed")也会被误判成失败，
            // 这是整个项目级别的既有bug(所有调用registerPhoneAccount/registerEmailAccount
            // 的脚本都受影响)，不止freeWeeklySuite。
            if (response && response.data && response.data.token) {
                accountInfo = {
                    username: userName,
                    password: password,
                    platform: tenantId,
                    token: response.data.token,
                    type: registerType,
                    countryCode: registerType === 'phone' ? finalCountryCode : null,
                    createdAt: new Date().toISOString()
                };
                console.log(`[注册服务] ✅ 第 ${i + 1} 个账号注册成功(第${attempt}次尝试): ${userName}`);
                break;
            }

            const err = getLastRegisterError();
            const rateLimited = isRateLimitError(err);
            console.error(`[注册服务] ❌ 第 ${i + 1} 个账号第${attempt}次尝试注册失败: ${userName} (${err ? `msgCode=${err.msgCode} msg=${err.msg}` : '未知错误'})`);

            if (attempt < MAX_ATTEMPTS_PER_ACCOUNT) {
                const backoffSec = rateLimited ? RATE_LIMIT_BACKOFF_SEC : NORMAL_RETRY_BACKOFF_SEC;
                console.log(`[注册服务] ${rateLimited ? '命中限流' : '普通失败'}，退避${backoffSec}秒后重试`);
                sleep(backoffSec);
            }
        }

        if (accountInfo) {
            accounts.push(accountInfo);
        } else {
            console.error(`[注册服务] ❌❌ 第 ${i + 1} 个账号连续${MAX_ATTEMPTS_PER_ACCOUNT}次尝试均失败，放弃`);
        }
    }

    console.log(`[注册服务] 注册完成，成功: ${accounts.length}/${count}`);
    console.log(`========================================`);

    return accounts;
}

/**
 * 注册单个手机号账号
 * @param {string} tenantId - 租户ID
 * @param {string} password - 密码
 * @param {string} countryCode - 国家区号，默认使用环境配置中的区号
 * @returns {object} 账号信息
 */
export function registerPhoneAccount(tenantId, password = 'qwer1234', countryCode = null) {
    const accounts = registerAccountsForTenant(tenantId, 'phone', 1, password, countryCode);
    return accounts.length > 0 ? accounts[0] : null;
}

/**
 * 注册单个邮箱账号
 * @param {string} tenantId - 租户ID
 * @param {string} password - 密码
 * @returns {object} 账号信息
 */
export function registerEmailAccount(tenantId, password = 'qwer1234') {
    const accounts = registerAccountsForTenant(tenantId, 'email', 1, password);
    return accounts.length > 0 ? accounts[0] : null;
}
