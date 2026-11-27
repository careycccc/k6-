import { hanlderThresholds } from '../../../config/thresholds.js';
import { loadConfigFromFile } from '../../../config/load.js';
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';

export const adminTag = 'adminlogin';
const loader = loadConfigFromFile();

export const options = {
  vus: 1,
  iterations: 1,
  thresholds: hanlderThresholds(adminTag),
  tags: {
    environment: loader.local.env,
    test_type: 'adminapi',
    service: 'user',
    operation: adminTag
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  summaryTimeUnit: 'ms'
};

// 后台登录
// 2026-10-30：forceTenant=true 时强制走商户自己登录，不走集团默认模式。给后续会调用
// 走商户域名的写接口（如图片上传 libs/http/uploadFactory.js）的脚本用——登录和后续
// 请求必须同步用商户模式，否则 token/域名不同步会报 "Account type does not match
// the admin site"（已实测踩坑）。
// 2026-11-21：新增可选 tenantId 参数，调用方若已经从 __ENV.TENANT_ID 读到租户ID，
// 务必显式传进来——不传时 tenantAdminLogin(null,...) 会走 resolveTenant() 的
// fallback 链（tenantId||__ENV.TENANT||__ENV.TENANT_ID||ENV_CONFIG.TENANTID），
// __ENV.TENANT 排在 __ENV.TENANT_ID 前面，一旦同一个终端会话里残留过别的脚本设置的
// $env:TENANT（如 betVerifyInteractive.js 用法示例里的 $env:TENANT="3004"），就会
// 顶掉这次真正想用的租户，登录到错误商户的后台账号，后续业务请求全部报"Tenant id
// not match with domain url"（已实测踩坑，sixearn/multiThread 全套脚本）。
export function AdminLogin(forceTenant = false, tenantId = null) {
  return tenantAdminLogin(tenantId, forceTenant);
}

// 默认导出函数，用于k6执行
export default function () {
  const token = AdminLogin();
  return token;
}
