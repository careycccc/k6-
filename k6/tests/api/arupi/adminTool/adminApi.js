/**
 * AR Wallet 后台运维工具接口封装（ar-wallet-test.arbpay.xin /api/v1）。
 * 字段形状全部来自 2026-12-01 真实抓包 + 前端打包JS源码核对（MemberManagement-*.js
 * 里的 createOrder/getPageData 调用点），不是靠猜测拼的。
 */

import http from 'k6/http';
import { ADMIN_BASE_URL, ENVIRONMENT, MERCHANT_PROFILE_ID } from './adminConfig.js';

function isSuccess(body) {
  return !!body && body.code === 'SUCCESS';
}

function parseJsonBody(response, tag) {
  try {
    return JSON.parse(response.body);
  } catch (e) {
    console.error(`[${tag}] 响应不是合法JSON, status=${response.status}, body=${String(response.body).slice(0, 300)}`);
    return null;
  }
}

function authHeaders(token) {
  return {
    'content-type': 'application/json',
    'authorization': `Bearer ${token}`
  };
}

/**
 * 管理员登录（对应前端 POST /admin/login，请求体 {username,password}）。
 * @returns {{adminAccessToken: string, environment: string, merchantProfileId: string}|null}
 */
export function adminLogin(username, password) {
  const tag = 'AdminLogin';
  const response = http.post(
    `${ADMIN_BASE_URL}/admin/login`,
    JSON.stringify({ username, password }),
    { headers: { 'content-type': 'application/json' } }
  );
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 管理员登录失败: status=${response.status}, code=${json && json.code}, msg=${json && json.msg}`);
    return null;
  }
  const data = json.data;
  const adminAccessToken = data && data.admin_access_token;
  if (!adminAccessToken) {
    console.error(`[${tag}] 登录响应里没有admin_access_token`);
    return null;
  }
  const profile = data.current_merchant_profile || {};
  return {
    adminAccessToken,
    environment: profile.environment || ENVIRONMENT,
    merchantProfileId: profile.merchant_profile_id || MERCHANT_PROFILE_ID
  };
}

/**
 * 获取已登记的测试"卖方会员"列表（对应 GET /sell-member/list）。
 * 这是后台工具自己维护的会员注册表，不含密码——工具是拿商户身份代会员操作，不需要会员密码。
 * @returns {Array<{id: number, username: string, balance: number, status: string}>}
 */
export function listSellMembers(token, { page = 1, size = 50, keyword = '' } = {}) {
  const tag = 'AdminListSellMembers';
  const url = `${ADMIN_BASE_URL}/sell-member/list?page=${page}&size=${size}&keyword=${encodeURIComponent(keyword)}`;
  const response = http.get(url, { headers: authHeaders(token) });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 获取会员列表失败: status=${response.status}, code=${json && json.code}`);
    return [];
  }
  const items = json.data && json.data.items;
  return Array.isArray(items) ? items : [];
}

/**
 * 获取某个卖方会员的卖出页面数据（余额/限额/收款UPI列表），对应 GET /sell/page-data。
 * @returns {object|null} 接口原始 data（balance、memberMinimumSellAmount、maxSellAmount、
 *   ongoingOrderCount、defaultPaymentInfoId/defaultUpiId/defaultPaymentInfoLinkStatus、paymentInfoList 等）
 */
export function getSellPageData(token, sellMemberId, environment = ENVIRONMENT, merchantProfileId = MERCHANT_PROFILE_ID) {
  const tag = 'AdminGetSellPageData';
  const url = `${ADMIN_BASE_URL}/sell/page-data?sellMemberId=${sellMemberId}&environment=${environment}&merchant_profile_id=${merchantProfileId}`;
  const response = http.get(url, { headers: authHeaders(token) });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json) || !json.data) {
    console.error(`[${tag}] 获取卖出页面数据失败: sellMemberId=${sellMemberId}, status=${response.status}, code=${json && json.code}`);
    return null;
  }
  return json.data;
}

// 收款UPI的 linkStatus（2026-12-02 对照实验确认）：
//   1 = KYC账号已链接，后台前端 SellDialog 只允许选这种
//   0 = KYC账号未链接（掉线），后端直接回 "Selling failed"，换金额也没用
//   2 = 普通UPI（非KYC），不需要链接，能正常卖出
const LINK_STATUS_LINKED = 1;
const LINK_STATUS_PLAIN = 2;

/**
 * 从页面数据里挑一个能卖出的收款UPI：优先已链接的KYC账号，其次普通UPI，同级里优先默认收款；
 * 只剩未链接的KYC账号时返回 null（这种会员卖出必然失败，应该跳过）。
 * @returns {{upiId: number, upiAddress: string, linkStatus: number}|null}
 */
export function pickSellableUpi(pageData) {
  const list = (pageData.paymentInfoList || []).slice();
  if (pageData.defaultPaymentInfoId && !list.some((p) => p.id === pageData.defaultPaymentInfoId)) {
    list.push({ id: pageData.defaultPaymentInfoId, upiId: pageData.defaultUpiId, linkStatus: pageData.defaultPaymentInfoLinkStatus });
  }
  const pick = (status) =>
    list.find((p) => p.id === pageData.defaultPaymentInfoId && p.linkStatus === status) ||
    list.find((p) => p.linkStatus === status);
  const picked = pick(LINK_STATUS_LINKED) || pick(LINK_STATUS_PLAIN);
  return picked && picked.upiId ? { upiId: picked.id, upiAddress: picked.upiId, linkStatus: picked.linkStatus } : null;
}

/**
 * 代会员创建一笔卖出订单（对应 POST /sell/create）。
 * orderType 固定传"BATCH"：跟前端批量弹窗生成的子订单打一样的标记，方便后台/报表里区分
 * 这是压测脚本批量造的单，不是单笔手动下单。
 * @returns {{platformOrder: string, localOrderId: number}|null}
 */
export function createSellOrder(token, { memberId, amount, upiId, upiAddress, sellMemberId, environment = ENVIRONMENT, merchantProfileId = MERCHANT_PROFILE_ID }) {
  const tag = 'AdminCreateSellOrder';
  const payload = {
    member_id: memberId,
    amount,
    upiId,
    upiAddress,
    sellMemberId,
    orderType: 'BATCH',
    environment,
    merchant_profile_id: merchantProfileId
  };
  const response = http.post(`${ADMIN_BASE_URL}/sell/create`, JSON.stringify(payload), { headers: authHeaders(token) });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json) || !json.data || !json.data.local_order) {
    const apiMsg = json && json.data && json.data.api_response && json.data.api_response.msg;
    console.error(`[${tag}] 卖出失败: memberId=${memberId}, amount=${amount}, status=${response.status}, code=${json && json.code}, apiMsg=${apiMsg}`);
    return null;
  }
  const localOrder = json.data.local_order;
  return {
    platformOrder: localOrder.platform_order_id || localOrder.merchant_order_id,
    localOrderId: localOrder.id
  };
}
