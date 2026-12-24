import http from 'k6/http';
import { resolveApiRoute } from '../../config/environment.js';
import { getLogger } from '../utils/logger.js';
import { SignedHttpClient } from '../utils/signature.js';
import { getBaseUrl } from './core.js';
import { resolveTenant } from './primitives.js';
import { getGroupToken, isTenantDomainMismatch } from './groupRouting.js';
import { backendLogin } from './tenantRequest.js';
import { getEnvByTenantId } from '../../config/envconfig.js';

const logger = getLogger();

// 登录接口本身不纳入"请求级集团优先"机制——它的用户名密码是商户私有账号体系的凭证，
// 集团后台认不出来，必须老老实实走商户域名（和 primitives.js/tenantRequest.js 的
// isLoginApi 特判同一个道理）。理论上 httpClient 单例从不会被传入这个 endpoint
// 调用（登录走 tenantRequest.js 的独立实现），这里只是防御性保护。
const SKIP_GROUP_PRIORITY_ENDPOINTS = ['/api/Login/Login'];

// 商户 token 懒加载缓存：VU 级（k6 每个 VU 独立 JS 运行时，模块级对象天然按 VU 隔离，
// 风格同 groupRouting.js 的 groupLoginState）。给"请求级集团优先"机制命中 tenant/domain
// 不匹配、需要降级到商户身份、且调用方本身没有通过 setAuthToken 预先持有商户 token 的
// 场景（现状 100+ 处纯查询调用点）用（2026-12-23 新增）。
const merchantTokenState = {};

function getMerchantToken(tenant) {
  if (merchantTokenState[tenant] !== undefined) return merchantTokenState[tenant];
  const env = getEnvByTenantId(tenant);
  const token = backendLogin(env.ADMIN_USERNAME, env.ADMIN_PASSWORD, env.GOOGLE_SECRET, tenant);
  merchantTokenState[tenant] = token;
  return token;
}

function safeParseJson(body) {
  try {
    return JSON.parse(body);
  } catch (e) {
    return null;
  }
}

export class HttpClient extends SignedHttpClient {
  constructor(baseConfig = {}) {
    super(baseConfig);
    this.logger = logger;

    this.defaultHeaders = {
      'Content-Type': 'application/json',
      Connection: 'keep-alive',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
      ...baseConfig.headers
    };

    this.timeout = baseConfig.timeout || 30000;
    this.retryAttempts = baseConfig.retryAttempts ?? 0; // 先关闭重试，避免复杂
    this.retryDelayMs = baseConfig.retryDelay ?? 1000;
    this.autoSign = baseConfig.autoSign !== false;
  }

  setAuthToken(token) {
    if (token) {
      this.defaultHeaders['Authorization'] = `Bearer ${token}`;
    } else {
      delete this.defaultHeaders['Authorization'];
    }
  }

  setAutoSign(enabled) {
    this.autoSign = !!enabled;
  }

  setVerifyPwd(verifyPwd) {
    this.defaultSignOptions.verifyPwd = verifyPwd;
  }

  _signIfNeeded(data, config = {}) {
    if (!this.autoSign || config.sign === false) return data;
    const opts = { ...this.defaultSignOptions, ...config.signOptions };
    try {
      const signedData = this.signData(data, opts);
      // 调试：检查签名后的 random
      if (signedData.random) {
        //console.log(`[HttpClient] Debug - 签名后 random: ${signedData.random}, 类型: ${typeof signedData.random}, 长度: ${String(signedData.random).length}`);
      }
      return signedData;
    } catch (err) {
      this.logger.error('签名失败', err);
      throw err;
    }
  }

  /**
   * 实际构造 headers、签名、发送 http 请求、返回原生 response。被 request() 调用
   * 1~2 次——命中"请求级集团优先"机制的降级判定时会被调用第二次（2026-12-23 新增，
   * 从原 request() 方法体拆出，行为完全不变，只是变成可复用的内部步骤）。
   * @param {string} authTokenOverride - 非空时显式覆盖 Authorization（用于"集团身份
   *   尝试"阶段必须用独立的集团 token，不能沿用 this.defaultHeaders 里可能已有的商户
   *   token；为 null/undefined 时不覆盖，沿用 this.defaultHeaders 原有的值，即调用方
   *   自己通过 setAuthToken 设置过的 token）。
   */
  _dispatch(method, url, domainUrl, extraHeaders, authTokenOverride, data, config) {
    config.headers = generateRequestBody(config, domainUrl);

    // 添加默认 headers；extraHeaders（集团模式下的 tenantId 头）放最后，确保不会
    // 被 defaultHeaders / config.headers 意外覆盖
    const headers = { ...this.defaultHeaders, ...config.headers, ...extraHeaders };
    if (authTokenOverride) {
      headers['Authorization'] = `Bearer ${authTokenOverride}`;
    }

    let body = null;
    if (data) {
      const signedData = this._signIfNeeded(data, config);
      // 检查数据类型，如果已经是字符串则不再序列化
      body = typeof signedData === 'string' ? signedData : JSON.stringify(signedData);
    }

    const params = ['GET', 'DELETE'].includes(method.toUpperCase())
      ? this._signIfNeeded(config.params || {}, config)
      : {};

    // 2026-10-29发现：项目里20多处调用点(signinApi.js/rechargeWheelExecution.js/
    // rptDashboardApi.js/各性能测试脚本等)都把tags错塞进了 config.params.tags，
    // 但config.params只在GET/DELETE分支才会被读取(见上面的params变量)，POST场景
    // 下从未被用到——这些tags从来没有真正传给k6底层，一直在空转。这里做兼容读取，
    // 不改调用点(改动面太大)，只在底层统一打一个补丁：优先取规范的顶层config.tags，
    // 没有就退回历史上这种错误但被广泛复制的config.params.tags写法。
    const tags = config.tags || (config.params && config.params.tags) || {};

    const options = {
      headers,
      timeout: `${this.timeout}ms`,
      tags,
      // Only include body if it's not null
      ...(body !== null && { body })
    };

    // 根据请求方法确定是否需要 body 参数
    let response;
    if (['GET', 'DELETE'].includes(method.toUpperCase())) {
      // GET/DELETE 请求不需要 body
      response = http.request(method.toUpperCase(), url, params, options);
    } else {
      // POST/PUT/PATCH 请求需要 body
      if (body) {
        response = http.request(method.toUpperCase(), url, body, options);
      } else {
        response = http.request(method.toUpperCase(), url, null, options);
      }
    }

    if (response.error) {
      logger.error('HTTP请求错误', {
        error: response.error,
        url: url,
        status: response.status
      });
    }

    return response;
  }

  request(method, endpoint, data = null, config = {}, isDesk = true) {
    // 租户/域名规则与 tenantRequest 一致（libs/http/core.js）：以前这里只认 TENANT_ID，与 URL 用的 TENANT 不一致
    // 2026-12-23：改为"请求级集团优先，命中 tenant/domain 不匹配才降级商户"（全项目
    // 后台查询+写操作统一适用）。config.forceTenant 不再决定"第一次要不要先试集团"——
    // 否则全项目 165 处显式 forceTenant:true 的调用点会继续把集团优先短路掉，新机制
    // 形同虚设（这正是本次改造要解决的问题：以前只有"登录"这一步会尝试集团，后续业务
    // 请求早就退化成商户模式）。resolveApiRoute(endpoint, isDesk, false) 本身在集团不
    // 可用（未配置/登录失败）时就会自动降级到商户路由，所以第一次解析要么是集团模式，
    // 要么已经是终态的商户模式，不需要额外处理。
    // config.fullUrl 是调用方明确指定域名的逃生舱口——这种场景不套集团的 tenantId
    // 头，调用方既然手动指定了域名，就不该被自动画蛇添足，也不纳入这套降级机制。
    let url, domainUrl, extraHeaders = {}, isGroupMode = false;
    if (config.fullUrl) {
      url = config.fullUrl;
      const match = config.fullUrl.match(/^(https?:\/\/[^\/]+)/);
      domainUrl = match ? match[1] : getBaseUrl(isDesk);
    } else {
      const skipGroupPriority = SKIP_GROUP_PRIORITY_ENDPOINTS.includes(endpoint);
      const route = resolveApiRoute(endpoint, isDesk, skipGroupPriority);
      url = route.url;
      domainUrl = route.baseUrl;
      extraHeaders = route.extraHeaders;
      isGroupMode = !skipGroupPriority && route.isGroupMode === true;
    }
    //logger.info(`请求的url:  ${url}`);

    // 集团模式下，Authorization 必须是 getGroupToken() 独立拿到的集团 token，不能沿用
    // 调用方可能通过 setAuthToken 设置过的商户 token——否则"集团域名+商户token"几乎
    // 必然报 "Account type does not match the admin site"（这也是本次改造要避免的
    // 旧坑：以前"集团优先"只发生在登录那一步，就是因为业务请求的 token 和路由没有
    // 同步切换过）。
    const tenant = resolveTenant();
    const authOverride = isGroupMode ? getGroupToken(tenant) : null;

    let response = this._dispatch(method, url, domainUrl, extraHeaders, authOverride, data, config);

    // 只有"这次确实是用集团身份发出去的"才需要判断要不要降级重试。isDesk=true（前台，
    // resolveQueryRoute 内部本来就不会给前台请求返回 isGroupMode:true）、
    // config.fullUrl、登录接口、或集团本来就不可用（route 已经是终态商户模式）都不会
    // 进这个分支，维持原有一次性请求的行为。
    if (isGroupMode) {
      const parsedBody = safeParseJson(response.body);
      if (isTenantDomainMismatch(response, parsedBody)) {
        logger.warn(`[HttpClient] 集团身份请求命中 tenant/domain 不匹配，降级商户身份重试: ${endpoint}`);
        const merchantRoute = resolveApiRoute(endpoint, isDesk, true);
        // 调用方已经通过 setAuthToken 持有 token（现状 165 处 forceTenant:true 调用点
        // 的典型场景）时，这个 token 本来就在 this.defaultHeaders.Authorization 里，
        // 直接复用（传 null 表示不覆盖）；没有的话（现状 100+ 处纯查询调用点）才懒
        // 加载登录一次商户管理员账号。
        const merchantTokenOverride = this.defaultHeaders['Authorization'] ? null : getMerchantToken(tenant);
        response = this._dispatch(method, merchantRoute.url, merchantRoute.baseUrl, merchantRoute.extraHeaders, merchantTokenOverride, data, config);
      }
    }

    return response;
  }
  /**
   * @param url — 请求URL
    @param data — 请求数据
    @param options — 请求选项
    @param isDesk — 是否是前台登录
    @returns — 响应对象
   * **/
  get(endpoint, params = {}, config = {}, isDesk = true) {
    return this.request('GET', endpoint, null, { ...config, params }, isDesk);
  }
  /**
   * @param url — 请求URL
   @param data — 请求数据
   @param options — 请求选项
   @param isDesk — 是否是前台登录
   @returns — 响应对象
   * **/
  post(endpoint, data = {}, config = {}, isDesk = true) {
    // console.log(`[HttpClient.post] ========== POST请求 ==========`);
    // console.log(`[HttpClient.post] endpoint: ${endpoint}`);
    // console.log(`[HttpClient.post] isDesk: ${isDesk}`);
    // console.log(`[HttpClient.post] data: ${JSON.stringify(data, null, 2)}`);
    // console.log(`[HttpClient.post] config: ${JSON.stringify(config, null, 2)}`);

    const response = this.request('POST', endpoint, data, config, isDesk);

    //console.log(`[HttpClient.post] ========== POST响应 ==========`);
    //console.log(`[HttpClient.post] 响应状态: ${response.status}`);
    //console.log(`[HttpClient.post] 响应体: ${response.body}`);
    //console.log(`[HttpClient.post] 响应Headers: ${JSON.stringify(response.headers, null, 2)}`);

    return response;
  }
  /**
   * @param url — 请求URL
    @param data — 请求数据
    @param options — 请求选项
    @param isDesk — 是否是前台登录
    @returns — 响应对象
   * **/
  put(endpoint, data = {}, config = {}, isDesk = true) {
    return this.request('PUT', endpoint, data, config, isDesk);
  }
  patch(endpoint, data = {}, config = {}) {
    return this.request('PATCH', endpoint, data, config);
  }
  delete(endpoint, config = {}) {
    return this.request('DELETE', endpoint, null, config);
  }
}

// 辅助函数负责生成请求体中的 Domainurl 和 Referrer
function generateRequestBody(config = {}, url) {
  return {
    ...config.headers,
    Domainurl: url,
    Referrer: url
  };
}

export const httpClient = new HttpClient();

export default { HttpClient, httpClient };
