/**
 * 多租户隔离验证套件(tenantIsolation/)专用的"手动控制 tenantId 请求头"底层请求函数。
 *
 * 为什么不能用 libs/http/tenantRequest.js 的 tenantRequest()：
 *   tenantRequest(api, payload, {tenantId, forceTenant}) 的 baseUrl/extraHeaders 是由
 *   resolveQueryRoute(isDesk, tenantId, forceTenant) 【根据 tenantId 自动判断】算出来的
 *   ——传一个不在 COVERS_TENANT_IDS 里的 tenantId（如越界测试要用的 9999），
 *   resolveQueryRoute 会判定"这个 tenantId 不属于任何集团实例"，自动把 baseUrl 降级成
 *   getTenantBaseUrl(isDesk, tenantId)（9999 本身也不在 ENV_MAP 里，会再退化到 ENV_CONFIG
 *   默认租户的域名）——这套"自动路由"机制本身就是我们想要绕开去测试的对象，用它来发请求
 *   会在我们的代码这一层就被拦掉，根本到不了后端，测不出后端的真实行为。
 *
 * 这里反过来：baseUrl 和 token 由调用方显式、完整地指定（不经过任何"猜测"逻辑），
 * 只有 tenantId 请求头的值是可以自由摆弄的变量——这样才能精确测试"后端拿到一个
 * 域名/token都合法、但 tenantId 头异常/越界的请求时，到底怎么处理"。
 *
 * @param {object} opts
 * @param {string} opts.baseUrl - 完整域名(不含路径)，调用方自己从 GROUP_ADMIN_TEST.BASE_URL
 *   或 getEnvByTenantId(tenantId).BASE_ADMIN_URL 里取，不在这里做任何推断。
 * @param {string} opts.token - Authorization token，调用方自己登录拿到。
 * @param {string|null} [opts.tenantIdHeader] - 要塞进请求头的 tenantId 值；传 null/undefined
 *   时不带这个头(用于"基线：完全不传"的对照场景)。
 * @param {string} opts.api - API路径，如 '/api/Users/GetPageList'。
 * @param {object} [opts.payload] - 请求payload。
 * @returns {{status:number, msgCode:(number|null), msg:(string|null), data:*, raw:*}}
 */
import http from 'k6/http';
import { buildBaseHeaders, signPayload } from '../../../../libs/http/primitives.js';
import { getTimeRandom } from '../../../utils/utils.js';

export function rawTenantHeaderRequest({ baseUrl, token, tenantIdHeader, api, payload = {} }) {
    const cleanBaseUrl = baseUrl.replace(/\/$/, '');
    const timeData = getTimeRandom();
    const body = { ...payload, random: timeData.random, language: 'zh', timestamp: timeData.timestamp };
    const signed = signPayload(body);
    const headers = buildBaseHeaders(cleanBaseUrl, token);
    if (tenantIdHeader !== null && tenantIdHeader !== undefined) {
        headers.tenantId = String(tenantIdHeader);
    }

    const resp = http.post(`${cleanBaseUrl}${api}`, JSON.stringify(signed), { headers });

    let parsed = null;
    try {
        parsed = JSON.parse(resp.body);
    } catch (e) {
        console.error(`[RawTenantHeaderRequest] 响应解析失败 api=${api} tenantIdHeader=${tenantIdHeader}: ${e.message}`);
    }

    return {
        status: resp.status,
        msgCode: parsed ? (parsed.msgCode !== undefined ? parsed.msgCode : parsed.code) : null,
        msg: parsed ? parsed.msg : null,
        data: parsed ? parsed.data : null,
        raw: parsed,
    };
}

/** 从 rawTenantHeaderRequest 的返回值里取列表(data.list)，取不到返回空数组 */
export function extractRawList(res) {
    if (res && res.data && Array.isArray(res.data.list)) return res.data.list;
    if (res && Array.isArray(res.data)) return res.data;
    return [];
}
