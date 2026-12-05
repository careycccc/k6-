/**
 * 总控管理后台(Console Admin) API 封装 —— 三方厂商接入 / 商户游戏授权
 *
 * 跟 groupRechargeWithdrawReport/groupAdminApi.js 是同一种写法(登录协议/签名
 * 完全一致，复用 libs/http/primitives.js 的 signPayload/buildBaseHeaders)，
 * 但账号体系不同：这里用的是 config/consoleAdminConfig.js 的 CONSOLE_ADMIN_*，
 * 不是 groupAdminConfig.js 的 GROUP_ADMIN_*——原因见 consoleAdminConfig.js
 * 顶部注释(IsGroupUser=False，用 GROUP_ADMIN 账号调这里的接口会被拒
 * No operation permission)。
 *
 * 另一个关键差异：DirectVendor 系列接口(厂商/通道/游戏全局维度，不挂具体商户)
 * 不需要 TenantId 请求头；DirectTenantAuth 系列接口(商户游戏授权/游戏管控，
 * 挂着具体某个商户)必须带 TenantId 请求头(大写开头，纯数字字符串)，否则报
 * {"msgCode":13207,"msg":"Tenant must be specified for this api"}。
 *
 * 2026-12-04 实测确认的接口：GetVendorList/GetChannelList/GetGameList/
 * GetTenantVendorList/GetTenantGamePage 的 payload 和响应字段均来自浏览器
 * 网络拦截抓包(真实请求，非猜测)。GetSyncChannelOptions/SyncGames 的响应
 * 文案格式已通过历史真实样本确认，但请求 payload 字段名未逐字抓到 JS 层
 * 请求体，是按"厂商编码 vendorCode + 通道id channelId"合理推断——
 * syncGames() 内部对非 0 的 msgCode 会把完整响应打印出来，方便一旦猜错
 * 字段名时能看到后端报错直接定位，而不是裸地"查不到数据"。
 */

import http from 'k6/http';
import { buildBaseHeaders, signPayload } from '../../../libs/http/primitives.js';
import { groupAdminLogin } from '../../../libs/http/groupRouting.js';
import { getTimeRandom } from '../../utils/utils.js';

// 复用集团后台同款登录函数——它只依赖 g.BASE_URL/ADMIN_USERNAME/ADMIN_PASSWORD/
// GOOGLE_SECRET/NAME 这几个字段，跟账号是不是"集团用户"无关。
export { groupAdminLogin as consoleAdminLogin };

/**
 * 发一个已签名的总控后台请求。
 * @param {string} baseUrl - 不带末尾斜杠
 * @param {string|null} token - 登录后的token
 * @param {string} api - 形如 '/api/DirectVendor/GetVendorList'
 * @param {object} payload - 业务参数
 * @param {string|number} [tenantId] - 传了就同时加请求头 TenantId 和 payload.TenantId
 *   (DirectTenantAuth 系列必需)。2026-12-04 实测踩坑记录：一开始照搬 groupRouting.js
 *   那套"只需要小写 tenantId 请求头"的写法，报 {"msgCode":6,"msg":"TenantId is
 *   required,参数[TenantId] "}；改成大写请求头 TenantId 还是同样报错；最后确认
 *   必须 payload 里也带一个 TenantId 字段才行——这两个接口族看似都在同一个总控
 *   后台下，但 payload/header 的具体约定并不能互相套用，之前没有专门对这两个
 *   接口做过 JS 拦截验证 payload，是凭"跟 header 一起传"的假设写的，这个假设
 *   是错的。
 * @returns {object|null} 解析后的响应体 {code, msg, msgCode, data, ...}
 */
function consoleAdminPost(baseUrl, token, api, payload, tenantId) {
    const timeData = getTimeRandom();
    const hasTenantId = tenantId !== undefined && tenantId !== null && tenantId !== '';
    const body = {
        ...payload,
        ...(hasTenantId ? { TenantId: Number(tenantId) } : {}),
        random: timeData.random,
        language: 'zh',
        timestamp: timeData.timestamp
    };
    const signed = signPayload(body);
    const headers = buildBaseHeaders(baseUrl, token);
    if (hasTenantId) {
        headers.TenantId = String(tenantId);
    }
    const resp = http.post(`${baseUrl}${api}`, JSON.stringify(signed), { headers });
    try {
        return JSON.parse(resp.body);
    } catch (e) {
        console.error(`[GameIntegrationApi] 响应解析失败 api=${api}: ${e.message} body=${String(resp.body).slice(0, 200)}`);
        return null;
    }
}

/**
 * 三方厂商接入列表(全局维度，不挂具体商户)。
 * @returns {object|null} data.list[] 每条含 vendorCode/vendorName/categoryType/
 *   currencies[]/channelCount/syncChannelId/syncChannelName/isSyncChannelLinked/
 *   onlineGameCount/gameCount/assignedTenantCount/assignedTenantNames[]/state/
 *   isMaintenance/lastSyncTime/canSync
 */
export function getVendorList(g, token, pageNo = 1, pageSize = 50) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    return consoleAdminPost(baseUrl, token, '/api/DirectVendor/GetVendorList', { pageNo, pageSize });
}

/**
 * 全部通道详情(一次性返回全量，不支持筛选)。
 * ⚠️ 响应里混着 merchantKey/apiUrl/merchantNo 等真实第三方密钥字段——调用方
 * 只应该摘取 channelId/channelName/settleTimeZone/currencyInfo/vendors 这些，
 * 绝不要把整条记录原样打印到日志/报告里。
 * @returns {object|null} data[] 每条含 channelId/channelName/settleTimeZone/
 *   currencyInfo[{currency,thirdCurrency,gameRate}]/vendors[{vendorCode,
 *   vendorName,isSyncChannel,assignedTenantCount}]/state/isPlanMaintenance
 */
export function getChannelList(g, token) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    return consoleAdminPost(baseUrl, token, '/api/DirectVendor/GetChannelList', {});
}

/**
 * 单厂商游戏明细。
 * @param {number} [platformFilter] - 平台状态筛选，UI 下拉里"下架"对应 2
 *   (实测确认；"上架"/"待上架"的值未逐一确认，不传则查全部)
 * @returns {object|null} data.{onlineCount,allGameCount,imageGroupCount,
 *   list[{gameId,gameCode,gameName,supportCurrency,...}]}
 */
export function getGameList(g, token, vendorCode, pageNo = 1, pageSize = 20, platformFilter = null) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    const payload = { vendorCode, pageNo, pageSize };
    if (platformFilter !== null && platformFilter !== undefined) payload.platformFilter = platformFilter;
    return consoleAdminPost(baseUrl, token, '/api/DirectVendor/GetGameList', payload);
}

/**
 * 某厂商可选的同步通道。只读，无副作用。
 * @returns {object|null} data[] 每条 {id, name}
 */
export function getSyncChannelOptions(g, token, vendorCode) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    return consoleAdminPost(baseUrl, token, '/api/DirectVendor/GetSyncChannelOptions', { vendorCode });
}

/**
 * 触发同步。⚠️ 有真实副作用(会修改该厂商游戏的支持币种/上下架状态)，调用前
 * 确认这是调用方真正想要的操作。
 *
 * payload 字段名(vendorCode/channelId)是合理推断，未逐字抓到 JS 层请求体——
 * 如果后端返回非 0 的 msgCode，这里会把完整响应打印出来，方便定位是不是
 * 字段名猜错了。
 *
 * 响应文案真实样例(2026-12-04 实测)：
 *   "同步完成（通过「PG电子 INR通道」，单币种 INR，不判厂商下线）：
 *    新增 1 个游戏（默认下架，审核后上架），共 177 个"
 *   "同步完成（通过「MG视讯通道」，单币种 INR，不判厂商下线）：
 *    新增 6 个游戏（默认下架，审核后上架），共 459 个；
 *    23 个游戏本次未返回，已移除币种 INR"
 * @returns {object|null} data 是纯文案字符串，上层用 parseSyncResultText() 解析
 */
export function syncGames(g, token, vendorCode, channelId) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    const resp = consoleAdminPost(baseUrl, token, '/api/DirectVendor/SyncGames', { vendorCode, channelId });
    if (resp && resp.msgCode !== 0) {
        console.error(`[GameIntegrationApi] SyncGames 非预期响应(payload字段名可能猜错了) vendorCode=${vendorCode} channelId=${channelId}: ${JSON.stringify(resp)}`);
    }
    return resp;
}

/**
 * 解析 syncGames() 返回的文案，拆出结构化字段。
 * @param {string} text
 * @returns {{channelName:string,currency:string,noDownJudge:boolean,newCount:number,
 *   totalCount:number,removedCount:number|null}|null} 解析失败返回 null
 */
export function parseSyncResultText(text) {
    if (typeof text !== 'string') return null;
    const m = text.match(/通过「(.+?)」，单币种\s*([A-Z]+)，(不判厂商下线)?[）)]?\s*[：:]\s*新增\s*(\d+)\s*个游戏.*?共\s*(\d+)\s*个(?:；\s*(\d+)\s*个游戏本次未返回，已移除币种\s*([A-Z]+))?/);
    if (!m) return null;
    return {
        channelName: m[1],
        currency: m[2],
        noDownJudge: !!m[3],
        newCount: parseInt(m[4], 10),
        totalCount: parseInt(m[5], 10),
        removedCount: m[6] ? parseInt(m[6], 10) : null,
        removedCurrency: m[7] || null
    };
}

/**
 * 商户游戏授权列表(某商户维度，按厂商逐行展示币种支持/分配状态)。
 * @param {string|number} tenantId
 * @returns {object|null} data[] 每条含 vendorCode/vendorName/categoryType/
 *   vendorState/isMaintenance/isCurrencySupported/isAssigned/assignBlockReason/
 *   channelId/channelName/validBetRate/tenantState/availableCount/totalCount/
 *   unavailableReason/assignTime
 */
export function getTenantVendorList(g, token, tenantId, pageNo = 1, pageSize = 50) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    return consoleAdminPost(baseUrl, token, '/api/DirectTenantAuth/GetTenantVendorList', { pageNo, pageSize }, tenantId);
}

/**
 * 游戏管控明细(某商户+某厂商维度，逐个游戏展示能否进入)。
 * @returns {object|null} data.{gameCount,availableCount,vendorValidBetRate,
 *   list[{gameId,gameCode,gameName,platformState,onShelf,merchantEnabled,
 *   canEnter,reason}]}
 */
export function getTenantGamePage(g, token, tenantId, vendorCode, pageNo = 1, pageSize = 20) {
    const baseUrl = g.BASE_URL.replace(/\/$/, '');
    return consoleAdminPost(baseUrl, token, '/api/DirectTenantAuth/GetTenantGamePage', { vendorCode, pageNo, pageSize }, tenantId);
}
