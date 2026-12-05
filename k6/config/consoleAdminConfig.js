// ============================================
// 总控管理后台配置 —— 三方厂商接入/商户游戏授权等"游戏管理"模块专属账号
// ============================================
//
// 背景：
//   2026-12-04 排查需求2317(三方厂商接入调整)时发现，"总控管理后台"
//   (sit-admin.mggametransit.com) 登录后，JWT claims 里 IsGroupUser="False"、
//   GroupCode=""、TenantScopeType="0"——跟 groupAdminConfig.js 的
//   GROUP_ADMIN_TEST/UAT(IsGroupUser="True"、GroupCode="G1002"，专门查
//   充提报表用)是两套完全不同的账号/权限体系，不能混用。已实测验证：
//   用 GROUP_ADMIN_TEST 的账号调 /api/DirectVendor/GetVendorList 等总控
//   专属接口，会返回 {"code":14,"msg":"No operation permission","msgCode":2}。
//
//   登录协议(userName/pwd/vCode + 签名)、TOTP 算法跟 GROUP_ADMIN_* 完全
//   一致，可以直接复用 libs/http/groupRouting.js 的 groupAdminLogin(g)——
//   它只依赖 g.BASE_URL/ADMIN_USERNAME/ADMIN_PASSWORD/GOOGLE_SECRET/NAME
//   这几个字段，不关心账号的 IsGroupUser 语义。
//
//   但查询时**不要**走 groupRouting.js 的 resolveQueryRoute/tenantId 请求头
//   那一套——总控账号的路由方式跟集团不同，域名和 token 直接用。按需要操作
//   的商户 ID，DirectVendor 系列接口(厂商/通道/游戏全局维度)完全不需要
//   TenantId；DirectTenantAuth 系列接口(商户游戏授权/游戏管控，挂着具体
//   某个商户)则**既要请求头 TenantId(大写开头)，也要 payload.TenantId**——
//   2026-12-04 实测踩坑：一开始只在 header 里传(大小写都试过)，报错
//   "TenantId is required"不消失，直到 payload 里也加上 TenantId 字段才通；
//   具体代码见 gameIntegrationApi.js 的 consoleAdminPost()。
//
// BASE_URL 域名目前跟 GROUP_ADMIN_TEST 相同(同一个 sit-admin 域名)，但账号
//   密码/密钥是独立的一套，所以没有直接复用 GROUP_ADMIN_TEST.BASE_URL，
//   而是单独配置一个 CONSOLE_ADMIN_SIT_BASE_URL——避免 GROUP_ADMIN_* 的
//   BASE_URL 以后被单独调整时无声地影响到这里。
//
// GOOGLE_SECRET 用途同 groupAdminConfig.js：TOTP(RFC6238) 密钥，配合
//   libs/http/tenantRequest.js 的 totpVCode() 算出6位验证码。
// ============================================

import { getEnvValue } from './envFileLoader.js';

function buildConsoleAdmin(prefix, name) {
    return {
        NAME: name,
        BASE_URL: getEnvValue(`${prefix}_BASE_URL`),
        ADMIN_USERNAME: getEnvValue(`${prefix}_ADMIN_USERNAME`),
        ADMIN_PASSWORD: getEnvValue(`${prefix}_ADMIN_PASSWORD`),
        GOOGLE_SECRET: getEnvValue(`${prefix}_GOOGLE_SECRET`)
    };
}

// SIT环境总控后台(2026-12-04 carey001 账号实测确认，域名 sit-admin.mggametransit.com)
export const CONSOLE_ADMIN_SIT = buildConsoleAdmin('CONSOLE_ADMIN_SIT', 'SIT环境总控管理后台');

// 预发布(UAT)环境总控后台
export const CONSOLE_ADMIN_UAT = buildConsoleAdmin('CONSOLE_ADMIN_UAT', 'UAT环境总控管理后台');

/**
 * 按 ENV 名字(SIT/UAT，大小写不敏感)挑选对应的总控后台配置。
 * 注意：总控后台本身不跟某个具体 TENANT_ID 绑定(跟 envconfig.js 的
 * ENV_3001~3007 那种"一个环境对应一个租户"不同)——这里的 SIT/UAT 单纯
 * 指"总控后台部署在哪个环境"，要操作哪个商户是脚本参数(TENANT_ID)单独
 * 传的，同一个总控账号可以查任意商户。
 * @param {string} env
 * @returns {object}
 */
export function getConsoleAdminByEnv(env) {
    const key = String(env || 'SIT').toUpperCase();
    if (key === 'UAT') return CONSOLE_ADMIN_UAT;
    return CONSOLE_ADMIN_SIT;
}
