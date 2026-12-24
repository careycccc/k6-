/**
 * 集团后台查询路由：默认登录集团、集团查询，集团登录失败时整体降级到商户自己登录查询
 *
 * 背景（2026-10-30 浏览器实测确认，见 config/groupAdminConfig.js）：
 * 集团后台(g1002.mggametransit.com)用同一个管理员账号登录一次，之后任何查询请求
 * 只要在请求头里带上 `tenantId`（纯数字字符串，如 "3001"），就能查到该商户的数据，
 * API 路径/payload 和商户自己登录查询完全一致，域名和 token 全程不变——这一点已经
 * 用 fetch/XHR 拦截器在真实页面上重新抓包验证过，头部字段名确认就是小写驼峰 tenantId。
 * 集团 token 的 JWT claims 里 TenantId="0"、IsGroupUser="True"、GroupCode="G1002"、
 * TenantScopeType="1"，是"集团范围"通用凭证，不绑定具体商户——查询范围完全由
 * tenantId 请求头决定，和 token 本身无关。
 *
 * 这个模块只管"后台管理查询"的路由(isDesk=false)。前台(isDesk=true，玩家登录/下单
 * 等)不受集团模式影响，集团后台域名对前台业务没有意义。
 */
import http from 'k6/http';
import { buildBaseHeaders, signPayload, resolveTenant, getTenantBaseUrl } from './primitives.js';
import { totpVCode } from '../utils/totp.js';
import { getTimeRandom } from '../../tests/utils/utils.js';
import { getGroupAdminByTenantId, getGroupLoginAccountByTenantId } from '../../config/groupAdminConfig.js';

/**
 * 集团模式总开关，默认开启。排查问题时可以 -e USE_GROUP_ADMIN=false 整体关掉，
 * 回到改造前"各商户各自登录查询"的行为。
 */
export function isGroupModeEnabled() {
    return (__ENV.USE_GROUP_ADMIN || 'true').toLowerCase() !== 'false';
}

/**
 * 按集团实例 NAME 分别记录登录状态。k6 每个 VU 是独立 JS 运行时，这个模块级对象
 * 天然就是"每个 VU 一份"，不需要额外同步——同一个 VU 内，每个集团实例只在第一次
 * 被用到时真正尝试登录一次(不管成功失败)，后续调用直接复用结果。这就是"登录粒度
 * 降级"的具体实现：不是每次请求都重新判断一遍集团是否可用。
 */
const groupLoginState = {};

function groupAdminPost(baseUrl, token, api, payload) {
    const timeData = getTimeRandom();
    const body = { ...payload, random: timeData.random, language: 'zh', timestamp: timeData.timestamp };
    const signed = signPayload(body);
    const headers = buildBaseHeaders(baseUrl, token);
    const resp = http.post(`${baseUrl}${api}`, JSON.stringify(signed), { headers });
    try {
        return JSON.parse(resp.body);
    } catch (e) {
        console.error(`[GroupRouting] 响应解析失败 api=${api}: ${e.message} body=${String(resp.body).slice(0, 200)}`);
        return null;
    }
}

/**
 * 集团后台登录，TOTP 多窗口重试(容忍客户端/服务端时钟偏差)。
 * @param {object} g - GROUP_ADMIN_TEST 或 GROUP_ADMIN_UAT 配置对象
 * @returns {string|null} token
 */
export function groupAdminLogin(g) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    const baseSec = Math.floor(Date.now() / 1000);
    let lastResp = null;
    for (const off of [0, -1, 1, -2, 2]) {
        const vCode = totpVCode(g.GOOGLE_SECRET, off, baseSec);
        const resp = groupAdminPost(baseUrl, null, '/api/Login/Login', { userName: g.ADMIN_USERNAME, pwd: g.ADMIN_PASSWORD, vCode });
        lastResp = resp;
        if (resp && resp.code === 0 && resp.data && resp.data.token) {
            console.log(`[GroupRouting] ✅ 集团后台登录成功: ${g.ADMIN_USERNAME} (${g.NAME})`);
            return resp.data.token;
        }
    }
    console.error(`[GroupRouting] ❌ 集团后台登录失败: ${g.ADMIN_USERNAME} (${g.NAME}) 最后响应=${JSON.stringify(lastResp)}`);
    return null;
}

/**
 * 获取某个 tenantId 归属的集团实例的登录 token。同一个 VU 内，每个集团实例只真正
 * 尝试登录一次。
 * @param {string|number} tenantId
 * @returns {string|null} token；null 表示该 tenantId 不属于任何已配置的集团实例，
 *   或者所属的集团实例登录失败——两种情况调用方都应该降级到商户自己登录查询。
 */
export function getGroupToken(tenantId) {
    if (!isGroupModeEnabled()) return null;

    const tenant = resolveTenant(tenantId);
    // 用 getGroupLoginAccountByTenantId 而不是 getGroupAdminByTenantId：后者返回的是
    // "集团实例"（决定 BASE_URL/COVERS_TENANT_IDS），不是"该用哪个账号登录"——集团
    // 顶级账号 carey_jd_11_12 对多个业务模块没权限，这里统一换成 carey_jt_000（2026-12-23，
    // 见 groupAdminConfig.js 该函数的详细注释和用户决策）。
    const g = getGroupLoginAccountByTenantId(tenant);
    if (!g) return null;

    const state = groupLoginState[g.NAME] || (groupLoginState[g.NAME] = { tried: false, available: false, token: null });
    if (!state.tried) {
        state.tried = true;
        state.token = groupAdminLogin(g);
        state.available = !!state.token;
    }
    return state.available ? state.token : null;
}

/**
 * 核心路由解析：决定一个请求最终该打到哪个域名、要不要额外带 tenantId 请求头。
 * @param {boolean} isDesk - 是否前台请求。true 时直接走商户自己的前台域名，不受
 *   集团模式影响(集团后台域名只对后台管理查询有意义)。
 * @param {string|number} [tenantId] - 租户ID，可选（默认走 core.js 的 resolveTenant 规则）
 * @param {boolean} [forceTenant=false] - 强制走商户自己的域名，不套集团路由，也不触发
 *   集团登录（2026-10-30 新增）。给已经用 tenantAdminLogin(id, true)/AdminLogin(true) 拿到
 *   商户 token 的调用方用——token 和路由必须同步走商户模式，否则会出现"商户 token 打到
 *   集团域名"或反过来的错配（已实测踩坑：图片上传接口硬编码商户域名，若 token 是集团的
 *   会报 "Account type does not match the admin site"）。
 * @returns {{baseUrl: string, extraHeaders: object, isGroupMode: boolean}}
 */
/**
 * 判断一次响应是否属于"集团身份在这个域名/模块下不被接受"类错误——这是请求级集团
 * 优先机制唯一认可的降级触发条件（2026-12-23 新增，见 libs/http/client.js 的三步
 * 编排；2026-12-23 追加 msgCode===2，见下方"身份/权限类"分支）。
 *
 * 刻意收窄到"身份/路由层面不可用"这一类，不包括任何普通业务拒绝（如 msgCode=6026
 * "该游戏已有活动"），否则业务拒绝会被误判成需要换域名重试，有重复提交风险。
 *
 * 已知三种具体信号（均为实测确认，非猜测）：
 * - msgCode===5 / msgCode===13208："Account type does not match the admin site"，
 *   商户 token 打到了集团域名（方向相反的错配）。
 * - 响应体文本含 "Tenant id not match with domain url"：域名和 token/tenantId 头
 *   不对应的更通用信号。
 * - msgCode===2："No operation permission"——集团默认账号(GROUP_ADMIN_TEST/
 *   carey_jd_11_12)对部分模块(实测如 Champion 锦标赛)没有操作权限，这不是具体业务
 *   规则拒绝，是"这个集团身份在这个模块下不可用"，语义上和租户/域名不匹配同类，
 *   2026-12-23 实跑验证暴露此前遗漏会导致无兜底的真实回归后，经用户确认纳入。
 *
 * 注意：阶段0实跑验证发现 UploadFile/UploadToOss 对集团身份是"静默空结果"失败
 * （msgCode=0、data=[]，既不报错也不是这里认识的任何一种信号），这种失败模式本函数
 * 无法识别，也不该靠扩充这个函数去识别——UploadToOss 已经在调用方层面被排除在集团
 * 优先机制之外（uploadFactory.js/uploadUtils.js 恒定走商户域名+商户token）。
 *
 * @param {object} response - k6 原生 response（http.request 的返回值）
 * @param {object|null} parsedBody - JSON.parse(response.body) 的结果，解析失败传 null
 * @returns {boolean}
 */
export function isTenantDomainMismatch(response, parsedBody) {
    if (response && response.error) return true; // 网络层错误，域名本身不通
    const msgCode = parsedBody ? (parsedBody.msgCode !== undefined ? parsedBody.msgCode : parsedBody.code) : null;
    if (msgCode === 5 || msgCode === 13208) return true;
    if (msgCode === 2) return true; // "No operation permission"：集团身份对该模块不可用
    const msgText = (parsedBody && parsedBody.msg) || (response && String(response.body || '')) || '';
    return /Tenant id not match with domain url/i.test(msgText);
}

export function resolveQueryRoute(isDesk, tenantId, forceTenant = false) {
    const tenant = resolveTenant(tenantId);

    if (!isDesk && !forceTenant) {
        const groupToken = getGroupToken(tenant);
        if (groupToken) {
            const g = getGroupAdminByTenantId(tenant);
            return {
                baseUrl: g.BASE_URL.replace(/\/$/, ''),
                extraHeaders: { tenantId: String(tenant) },
                isGroupMode: true
            };
        }
    }

    return {
        baseUrl: getTenantBaseUrl(isDesk, tenant),
        extraHeaders: {},
        isGroupMode: false
    };
}
