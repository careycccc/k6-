/**
 * ARUPI（arwallet 钱包/撮合交易所）接口封装。
 * 对应 卖单拆单.jmx 里的各个 HTTPSamplerProxy：登录 / 获取UPI收款信息 / 卖出前校验 /
 * 卖出 / 快捷买入 / 快捷买入取消 / 获取进行中卖单 / 取消卖单。
 *
 * 风格跟项目里 withdrawApi.js 一致：每个函数自己判断响应是否成功，失败时
 * console.error 打日志并返回 null，成功返回业务需要的那部分数据，调用方逐层判空短路。
 * 跟项目自己的 tenantRequest() 不一样的地方：arupi 是完全独立的外部系统，不走集团路由/
 * MD5签名（见 libs/utils/signature.js），鉴权是 RSA 加密密码换 Bearer token，所以这里
 * 自己写一层薄薄的 http 封装，不复用 tenantRequest。
 */

import http from 'k6/http';
import encoding from 'k6/encoding';
import { rsaEncryptPkcs1 } from './rsaPkcs1.js';
import {
  BASE_URL,
  LOGIN_BASIC_AUTH,
  LOGIN_PUBLIC_KEY_B64,
  COMMON_HEADERS,
  LEGACY_MEMBERID_HEADER
} from './arupiConfig.js';

/**
 * 判断 ARUPI 接口响应是否成功。这个系统的成功标记是响应体里的 `code:"1"`
 * （对应 jmx ResponseAssertion 断言 "code":"1" 字符串），跟项目自己平台的
 * msgCode===0 是两套不同的契约，不能混用。
 */
function isSuccess(body) {
  return !!body && String(body.code) === '1';
}

function parseJsonBody(response, tag) {
  try {
    return JSON.parse(response.body);
  } catch (e) {
    console.error(`[${tag}] 响应不是合法JSON, status=${response.status}, body=${String(response.body).slice(0, 300)}`);
    return null;
  }
}

/**
 * 登录密码 RSA 加密（对应 jmx JSR223PreProcessor「登录密码 RSA 加密（秒级时间戳）」）。
 * 明文 = `pwd=<原始密码>&nonce=<秒级时间戳>`，RSA/PKCS1加密后Base64，再做一次URL编码
 * （因为登录请求体是 x-www-form-urlencoded 原始拼接，要保护Base64里的 + / =）。
 */
export function encryptLoginPassword(rawPassword, publicKeyB64 = LOGIN_PUBLIC_KEY_B64) {
  const derBytes = new Uint8Array(encoding.b64decode(publicKeyB64, 'std'));
  const nonce = Math.floor(Date.now() / 1000);
  const plaintext = `pwd=${rawPassword}&nonce=${nonce}`;
  const cipherBytes = rsaEncryptPkcs1(plaintext, derBytes);
  const cipherB64 = encoding.b64encode(cipherBytes, 'std');
  return encodeURIComponent(cipherB64);
}

/**
 * 登录（对应 jmx HTTPSamplerProxy「登陆」）。
 * @param {string} phone
 * @param {string} rawPassword
 * @returns {{accessToken: string, username: string}|null}
 */
export function login(phone, rawPassword) {
  const tag = 'ArupiLogin';
  const encryptedPassword = encryptLoginPassword(rawPassword);
  const body = `username=${phone}&password=${encryptedPassword}&grant_type=password`;

  const headers = {
    ...COMMON_HEADERS,
    'content-type': 'application/x-www-form-urlencoded',
    'authorization': LOGIN_BASIC_AUTH,
    'page': 'Login'
  };

  const response = http.post(`${BASE_URL}/ar-auth/oauth/token`, body, { headers });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] phone=${phone} 登录失败: status=${response.status}, code=${json && json.code}, msg=${json && json.msg}`);
    return null;
  }

  const accessToken = json.data && json.data.access_token;
  const username = json.data && json.data.username;
  if (!accessToken) {
    console.error(`[${tag}] phone=${phone} 登录响应里没有access_token`);
    return null;
  }
  return { accessToken, username: username || phone };
}

/**
 * 获取当前UPI收款信息（对应 jmx「获取UPI_ID」）。
 * @returns {{upiCollectionInfoId: string|number, upiId: string}|null}
 */
export function getCurrentCollectionInfo(token) {
  const tag = 'ArupiGetUpiId';
  const headers = { ...COMMON_HEADERS, 'authorization': `Bearer ${token}` };
  const response = http.post(
    `${BASE_URL}/ar-wallet/memberInformation/getCurrentCollectionInfo`,
    JSON.stringify({ pageNo: 1, pageSize: 10 }),
    { headers }
  );
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 获取UPI收款信息失败: status=${response.status}, code=${json && json.code}`);
    return null;
  }

  const list = json.data && json.data.list;
  if (!Array.isArray(list) || list.length === 0) {
    console.warn(`[${tag}] UPI收款信息列表为空`);
    return null;
  }
  const first = list[0];
  if (!first.id || !first.upiId) {
    console.warn(`[${tag}] UPI收款信息字段缺失: ${JSON.stringify(first)}`);
    return null;
  }
  return { upiCollectionInfoId: first.id, upiId: first.upiId };
}

/**
 * 卖出前校验（对应 jmx「卖出前校验」）。
 * @returns {boolean} 是否校验通过
 */
export function beforeSell(token, upiId) {
  const tag = 'ArupiBeforeSell';
  const headers = {
    ...COMMON_HEADERS,
    'authorization': `Bearer ${token}`,
    'memberid': LEGACY_MEMBERID_HEADER
  };
  const response = http.post(
    `${BASE_URL}/ar-wallet/sellCenter/beforeSell`,
    JSON.stringify({ upiId }),
    { headers }
  );
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 卖出前校验失败: status=${response.status}, code=${json && json.code}, msg=${json && json.msg}`);
    return false;
  }
  return true;
}

/**
 * 发起卖出（对应 jmx「卖出」）。
 * @returns {boolean} 是否发起成功
 */
export function sell(token, amount, upiCollectionInfoId) {
  const tag = 'ArupiSell';
  const headers = {
    ...COMMON_HEADERS,
    'authorization': `Bearer ${token}`,
    'page': 'SellOut'
  };
  const payload = {
    amount,
    upiCollectionInfoId,
    minimumAmount: String(amount),
    payType: '3',
    sellStrategy: 0
  };
  const response = http.post(`${BASE_URL}/ar-wallet/sellCenter/sell`, JSON.stringify(payload), { headers });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 卖出失败: amount=${amount}, status=${response.status}, code=${json && json.code}, msg=${json && json.msg}`);
    return false;
  }
  return true;
}

/**
 * 快捷买入（对应 jmx「快捷买入」）。
 * @returns {string|null} 买入单号 buyOrderNo
 */
export function quickBuyConfirmBuy(token, amount) {
  const tag = 'ArupiQuickBuy';
  const headers = { ...COMMON_HEADERS, 'authorization': `Bearer ${token}`, 'page': 'Arb' };
  const payload = { amount: String(amount), payType: '3' };
  const response = http.post(`${BASE_URL}/ar-wallet/buyCenter/quickBuyConfirmBuy`, JSON.stringify(payload), { headers });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 快捷买入失败: amount=${amount}, status=${response.status}, code=${json && json.code}, msg=${json && json.msg}`);
    return null;
  }
  const buyOrderNo = json.data && json.data.buyOrderNo;
  if (!buyOrderNo) {
    console.warn(`[${tag}] 响应里没有buyOrderNo`);
    return null;
  }
  return buyOrderNo;
}

/**
 * 取消快捷买入的支付（对应 jmx「快捷买入取消」，reasonId=22 对应"UPI payment error"）。
 * @returns {boolean}
 */
export function cancelBuyPayment(token, buyOrderNo) {
  const tag = 'ArupiCancelBuyPayment';
  const headers = { ...COMMON_HEADERS, 'authorization': `Bearer ${token}`, 'page': 'Cancel' };
  const payload = { platformOrder: buyOrderNo, reason: 'UPI payment error', reasonId: 22 };
  const response = http.post(`${BASE_URL}/ar-wallet/buyCenter/cancelPayment`, JSON.stringify(payload), { headers });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 取消买入支付失败: buyOrderNo=${buyOrderNo}, status=${response.status}, code=${json && json.code}`);
    return false;
  }
  return true;
}

/**
 * 获取当前进行中的卖单订单号（对应 jmx「获取进行中卖单-订单号」）。
 * @returns {string|null} platformOrder
 */
export function getMemberProcessingOrder(token) {
  const tag = 'ArupiGetProcessingOrder';
  const headers = {
    ...COMMON_HEADERS,
    'authorization': `Bearer ${token}`,
    'content-length': '0',
    'memberid': LEGACY_MEMBERID_HEADER
  };
  const response = http.post(`${BASE_URL}/ar-wallet/memberInformation/getMemberProcessingOrder`, null, { headers });
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 获取进行中卖单失败: status=${response.status}, code=${json && json.code}`);
    return null;
  }
  const list = json.data;
  if (!Array.isArray(list) || list.length === 0 || !list[0].platformOrder) {
    console.warn(`[${tag}] 没有进行中的卖单`);
    return null;
  }
  return list[0].platformOrder;
}

/**
 * 取消卖单撮合（对应 jmx「取消卖单」）。
 * @returns {boolean}
 */
export function cancelSellMatching(token, platformOrder) {
  const tag = 'ArupiCancelSellMatching';
  const headers = { ...COMMON_HEADERS, 'authorization': `Bearer ${token}` };
  const response = http.post(
    `${BASE_URL}/ar-wallet/sellCenter/cancelMatching`,
    JSON.stringify({ platformOrder }),
    { headers }
  );
  const json = parseJsonBody(response, tag);
  if (!isSuccess(json)) {
    console.error(`[${tag}] 取消卖单失败: platformOrder=${platformOrder}, status=${response.status}, code=${json && json.code}`);
    return false;
  }
  return true;
}
