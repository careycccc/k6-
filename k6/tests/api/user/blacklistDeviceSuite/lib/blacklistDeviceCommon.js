/**
 * blacklistDeviceSuite/lib/blacklistDeviceCommon.js
 * 黑名单设备号扩展(Linear 2300)验证套件的公共基础设施：管理员登录、按指定
 * 设备号/浏览器指纹现场注册会员、统一结果汇总。完整背景/规则见同目录上一级的
 * TESTCASES.md。
 *
 * 2026-11-28：和 ifscSuite/lib/ifscCommon.js 的 setupAdminAndEnv 不同——这里默认
 * 走集团路由，不要照抄 ifscCommon.js 里硬编码 tenantAdminLogin(tenantId, true) 的
 * 写法（那是刻意绕开集团、强制走商户自己域名的"逃生舱口"写法）。用户已明确提醒
 * 本次(环境3004)后台默认要走集团后台。
 *
 * 2026-11-28 实跑踩坑修复：最初直接用 tenantAdminLogin(tenantId)（默认集团路由，
 * 登录的是 GROUP_ADMIN_TEST 主账号 carey_jd_11_12）去调黑名单接口
 * (AddSingleBlackDevice等)和会员列表查询(GetPageList)——结果黑名单接口全部报
 * msgCode=1125 "Access is not authorized"，GetPageList查新注册会员的userId永远
 * 查不到。根因：carey_jd_11_12这个集团账号本身就没有这两类操作的权限/数据可见性
 * （workOrderSuite的runWorkOrderFull.test.js里也验证过同类坑：集团主账号查
 * GetVerifyCodePageList同理报"No operation permission"，必须换账号）。用户明确
 * 说明他自己手动操作用的账号是carey_jt_000——这个账号在groupAdminConfig.js里已
 * 有现成定义(GROUP_ADMIN_TEST_KEFU_B，同一组凭据还导出了GROUP_ADMIN_TEST_
 * WITHDRAW_SUPERVISOR这个别名)，workOrderSuite也已经用
 * groupAdminLogin(GROUP_ADMIN_TEST_KEFU_B)这种方式登录过、验证可行。所以这里不走
 * tenantAdminLogin，改成按tenantId归属的集团实例直接登录对应的"主管"级账号
 * (TEST→carey_jt_000，UAT→对应WITHDRAW_SUPERVISOR账号)；不属于任何集团实例的
 * 租户（纯商户级）才回退到原来的tenantAdminLogin(tenantId)逻辑。
 */
import { check, sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import {
    getGroupAdminByTenantId,
    GROUP_ADMIN_TEST,
    GROUP_ADMIN_UAT,
    GROUP_ADMIN_TEST_KEFU_B,
    GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR
} from '../../../../../config/groupAdminConfig.js';
import { getEnvByTenantId } from '../../../../../config/envconfig.js';
import { phoneRegister, getLastRegisterError, isRateLimitError } from '../../../login/register.test.js';
import { generateRandomPhone } from '../../../../utils/accountGenerator.js';
import { reportTestCase } from '../../../../../libs/testcaseMarker.js';

export { generateCryptoRandomString } from '../../../../utils/utils.js';

/** 管理员登录 + 当前租户envConfig，返回统一的 {adminToken, adminData} 结构 */
/**
 * 2026-11-28 踩坑记录：本函数返回的 adminData 对象字段名是 adminData.token（不是
 * adminData.adminToken）——blacklistDeviceVerify.js 最初误写成
 * `const { adminToken } = adminData`，解构出的 adminToken 永远是 undefined，导致
 * addSingleBlackDevice/singleAddUser/getUserRealIp 这些调用的 Authorization header
 * 从未被真正带上（buildBaseHeaders 内部 `if (token)` 判断为假，直接跳过该 header），
 * 表现为 AddSingleBlackDevice 报 1125"Access is not authorized"、GetUserDetail 报
 * 同样错误——当时误以为是账号权限/IP白名单问题，排查了很久才定位到是这个解构bug。
 * 调用方请统一从本函数返回值的顶层 adminToken 取值，不要自己再从 adminData 里按
 * `.adminToken` 取（没有这个字段，只有 `.token`）。
 */
export function setupAdminAndEnv(tenantId, tag) {
    const envConfig = getEnvByTenantId(tenantId);
    const group = getGroupAdminByTenantId(tenantId);
    let adminToken;
    if (group === GROUP_ADMIN_TEST) {
        console.log(`[${tag}] 该租户属于测试环境集团，用carey_jt_000(GROUP_ADMIN_TEST_KEFU_B)登录（避免集团主账号权限不足）`);
        adminToken = groupAdminLogin(GROUP_ADMIN_TEST_KEFU_B);
    } else if (group === GROUP_ADMIN_UAT) {
        console.log(`[${tag}] 该租户属于预发布环境集团，用GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR登录`);
        adminToken = groupAdminLogin(GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR);
    } else {
        adminToken = tenantAdminLogin(tenantId); // 不属于任何集团实例，回退商户/集团默认路由
    }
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
export function registerFreshMemberWithDevice(adminData, tag, deviceOverride = '', browserOverride = '', maxRateLimitRetries = 3) {
    const countryCode = adminData.envConfig.COUNTRY_CODE || '91';
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
        const phone = generateRandomPhone(countryCode);
        const res = phoneRegister(phone, adminData, 'qwer1234', '', null, deviceOverride, browserOverride);
        const token = res && res.data && res.data.token;
        if (token) {
            const userId = getUserId(adminData.token, phone);
            if (!userId) {
                console.error(`[${tag}] ⚠️ 注册成功但查不到userId: ${phone}（关联拉黑类用例无法继续）`);
            }
            // 成功/失败分支用同一个check名字，让k6正确统计通过率(只在失败分支加
            // check会让这条check的pass rate永远显示0%，具有误导性)
            check(res, { [`[${tag}] 现场注册会员应成功`]: () => true });
            return { phone, token, userId, deviceId: deviceOverride, browserId: browserOverride };
        }
        // 2026-11-28新增：限流(msgCode:13)和黑名单业务结果无关，纯粹是和其它用例的注册请求
        // 撞在了一起，自动退避重试，不要让这类噪音被误判成"注册失败"
        const err = getLastRegisterError();
        if (isRateLimitError(err) && attempt < maxRateLimitRetries) {
            const waitSec = attempt + 1;
            console.warn(`[${tag}] 注册遇到限流(msgCode=${err && err.msgCode})，和业务结果无关，${waitSec}s后重试（第${attempt + 1}/${maxRateLimitRetries}次）`);
            sleep(waitSec);
            continue;
        }
        console.error(`[${tag}] ❌ 注册会员失败: ${phone} err=${JSON.stringify(err)}`);
        // 这个函数没有"预期注册失败"的调用场景(区别于下面的registerAndClassify)，
        // 所以注册失败是明确的异常，补一条健康检查，避免只有日志文字容易被忽略
        check(null, { [`[${tag}] 现场注册会员应成功`]: () => false });
        return null;
    }
    return null;
}

/**
 * 2026-11-28新增：现场注册一个全新会员账号，并对失败原因分类——专门给"预期这次注册可能
 * 会被黑名单拦截"的场景用（BD-C01/BD-C02/BD-D02）。和 registerFreshMemberWithDevice 的
 * 区别：那个函数只关心"到底成不成功"，这个函数还关心"失败的具体原因"，区分"真的是黑名单
 * 拦截(msgCode:13014 "Your network environment has been restricted")"还是"只是撞上了
 * 和黑名单无关的限流(msgCode:13 "Too frequent access")"——后者会自动退避重试，不能让这种
 * 噪音误判成"黑名单没生效"或反过来把黑名单拦截误判成环境问题。
 * @returns {{outcome:'success', member:object}|{outcome:'blocked'|'error', err:object}}
 */
export function registerAndClassify(adminData, tag, deviceOverride = '', browserOverride = '', maxRetries = 3) {
    const countryCode = adminData.envConfig.COUNTRY_CODE || '91';
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const phone = generateRandomPhone(countryCode);
        const res = phoneRegister(phone, adminData, 'qwer1234', '', null, deviceOverride, browserOverride);
        const token = res && res.data && res.data.token;
        if (token) {
            const userId = getUserId(adminData.token, phone);
            if (!userId) console.error(`[${tag}] ⚠️ 注册成功但查不到userId: ${phone}`);
            return { outcome: 'success', member: { phone, token, userId, deviceId: deviceOverride, browserId: browserOverride } };
        }
        const err = getLastRegisterError();
        if (isRateLimitError(err) && attempt < maxRetries) {
            const waitSec = attempt + 1;
            console.warn(`[${tag}] 注册遇到限流(msgCode=${err && err.msgCode})，和黑名单无关，${waitSec}s后重试（第${attempt + 1}/${maxRetries}次）`);
            sleep(waitSec);
            continue;
        }
        console.error(`[${tag}] 注册失败（非限流，或限流重试已用尽）: ${phone} err=${JSON.stringify(err)}`);
        return { outcome: err && err.msgCode === 13014 ? 'blocked' : 'error', err };
    }
    return { outcome: 'error', err: getLastRegisterError() };
}

/**
 * 创建一个结果收集器：rec(name, pass, detail, member) 记录一条，summarize() 统一打印汇总。
 * pass: true=通过 / false=不符合预期 / null=仅记录现象，不预设对错
 */
export function createResultRecorder(scenario = 'BlacklistDeviceVerify') {
    const results = [];
    const rec = (name, pass, detail, member) => {
        results.push({ name, pass, detail, member });
        const memberTag = member ? `[会员:${member}]` : '';
        console.log(`[${name}]${memberTag} ${pass === null ? '📋' : pass ? '✅' : '❌'} ${detail}`);

        // 接入报告管理：detail 本身是"<操作描述> → <实际结果>"格式时按箭头拆成期望/实际，
        // 没有箭头(如BD-E02纯记录场景)就整句放进actual，不强行编造期望。
        const arrowIdx = detail ? detail.indexOf('→') : -1;
        const expected = arrowIdx >= 0 ? detail.slice(0, arrowIdx).trim() : '';
        const actual = arrowIdx >= 0 ? detail.slice(arrowIdx + 1).trim() : detail;
        reportTestCase({
            caseName: name,
            scenario,
            expected,
            actual,
            memberId: member || '',
            passed: pass,
        });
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
