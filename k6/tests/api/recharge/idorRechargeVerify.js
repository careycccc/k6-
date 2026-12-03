/**
 * 充值订单详情/凭证提交 —— 水平越权(IDOR) 专项验证 k6 脚本
 *
 * 背景：
 *   静态分析（blutter 反编译客户端 Dart AOT 代码）确认 GetLocalRechargeOrderDetail
 *   和 SubmitCertificate 这两个前台接口的请求体都只有 {orderNo, createTime}，不含
 *   任何 userId/memberId 字段；客户端代码里也没有任何"这个orderNo是不是当前登录
 *   用户自己的"的本地校验——身份完全靠 Authorization token。这种校验只能在后端
 *   做，静态分析看不到后端代码，所以必须实测后端是否真的做了"订单归属 == token
 *   持有者"的权限检查。
 *
 * 场景A（读，GetLocalRechargeOrderDetail）：
 *   B 账号用自己的 token，带着 A 账号真实的 orderNo+createTime 去查订单详情。
 *   - 如果拿到了 A 的订单数据（amount/certificates/银行卡信息等）→ 判定存在
 *     水平越权读取（信息泄露）。
 *   - 如果被拒绝/查无此单 → 判定后端权限校验生效。
 *
 * 场景B（写，SubmitCertificate，风险更高）：
 *   B 账号用自己的 token，给 A 的 orderNo+createTime 提交一个带标记的伪造
 *   transactionId。提交后不信任前台返回码，立刻用后台接口重新查询 A 的订单，
 *   核实 transactionId 字段是否真的被 B 提交的值覆盖。
 *   - 如果 A 的订单字段被篡改 → 判定存在越权写入（可用于干扰人工审核/伪造凭证）。
 *   - 如果未被影响 → 判定安全。
 *
 * 全程使用测试环境里新注册的两个临时账号（A/B），不涉及任何真实用户数据，
 * 所有"是否越权"的判定都以后台查询结果为准，不信任前台响应码。
 *
 * 用法:
 *   k6 run k6/tests/api/recharge/idorRechargeVerify.js -e TENANT_ID=3004
 */
import { sleep } from 'k6';
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../config/envconfig.js';
import { generateRandomPhone } from '../../utils/accountGeneratorFaker.js';
import { generateCryptoRandomString } from '../../utils/utils.js';
import { sendRequest } from '../common/request.js';
import { phoneRegister } from '../login/register.test.js';
import { getFrontUserInfo } from '../user/userManagement.js';
import { extractToken } from '../../../libs/common/index.js';
import { goodsDepositRecharge, getLocalRechargeOrderDetail, submitCertificate } from './frontendRechargeApi.js';
import { getLocalRechargeOrderPageList, getRechargeOrderPageListFull } from './backendRechargeApi.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const TAG = 'IDOR_Recharge';

export const options = {
  scenarios: {
    idor_verify: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '5m',
    },
  },
};

/** 查前台充值基础信息（商品列表 + 各商品可用渠道） */
function getRechargeBasicInfo(userToken) {
  const resp = sendRequest({}, '/api/Recharge/GetRechargeBasicInfo', 'GetRechargeBasicInfo', true, userToken);
  if (!resp) return null;
  return resp.goodsList !== undefined ? resp : (resp.data || null);
}

/**
 * 选一个本次租户(3004)当前实际开放、且名字是 UPIQR / PayTM 的渠道（用户确认当前环境
 * 只开了这两个，LocalBankCard/LocalEWallet 未配置）。name 用精确匹配，而不是
 * rechargeType（UPIQR/PayTM 的 rechargeType 都是 "UPI"，无法用 rechargeType 区分）。
 */
function pickGoodsAndCat(basic) {
  const goodsList = basic && Array.isArray(basic.goodsList) ? basic.goodsList : [];
  for (const g of goodsList) {
    const cats = (g.supportCategories || []).filter((c) => c.name === 'UPIQR' || c.name === 'PayTM');
    if (cats.length) {
      return { goodsId: g.id, catId: cats[0].id, amount: g.rechargeAmount, type: cats[0].name };
    }
  }
  return null;
}

/** 查一个账号名下、某个时间窗口内的订单（Local表查不到兜底查Third表） */
function findOrders(adminToken, userId, startTime, endTime) {
  let orders = getLocalRechargeOrderPageList(adminToken, userId, startTime, endTime, true);
  let source = 'Local';
  if (!orders || orders.length === 0) {
    const thirdResp = getRechargeOrderPageListFull(adminToken, { userId, startTime, endTime, pageSize: 50 }, true);
    orders = (thirdResp && thirdResp.data && thirdResp.data.list) || (thirdResp && thirdResp.list) || [];
    source = 'Third';
  }
  return { orders: orders || [], source };
}

/** 注册一个全新的测试账号，带手机号+密码，拿到 token+userId */
function registerAccount(ctx, label) {
  for (let a = 1; a <= 3; a++) {
    const phone = generateRandomPhone(ctx.countryCode);
    const res = phoneRegister(phone, ctx.adminData, 'qwer1234', '', null, generateCryptoRandomString(16), '');
    const token = extractToken(res);
    if (token) {
      const infoUser = getFrontUserInfo(token);
      if (infoUser && infoUser.userId) {
        console.log(`[${TAG}] 账号${label} 注册成功: phone=${phone} userId=${infoUser.userId}`);
        return { phone, token, userId: infoUser.userId };
      }
    }
    sleep(1 + a);
  }
  throw new Error(`[${TAG}] 账号${label} 注册失败（重试3次后仍未拿到有效 token+userId）`);
}

export function setup() {
  const envConfig = getEnvByTenantId(TENANT_ID) || ENV_CONFIG;
  if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);
  const adminToken = tenantAdminLogin(TENANT_ID, true);
  if (!adminToken) throw new Error(`[${TAG}] 租户 ${TENANT_ID} 管理员登录失败`);

  const countryCode = __ENV.COUNTRY_CODE || envConfig.COUNTRY_CODE || '91';
  const adminData = { token: adminToken, envConfig };
  const ctx = { countryCode, adminData };

  // 1. 注册两个独立测试账号 A（订单归属方）/ B（越权测试方）
  const accountA = registerAccount(ctx, 'A');
  sleep(1);
  const accountB = registerAccount(ctx, 'B');
  sleep(1);

  // 2. 账号A发起一笔充值（当前租户只开了 UPIQR/PayTM，用户已确认用这两个即可）
  const basic = getRechargeBasicInfo(accountA.token);
  const gc = pickGoodsAndCat(basic);
  if (!gc) throw new Error(`[${TAG}] 未找到可用的 UPIQR/PayTM 商品/渠道，无法继续`);
  console.log(`[${TAG}] 账号A用渠道 ${gc.type}(catId=${gc.catId}) 发起充值 amount=${gc.amount} goodsId=${gc.goodsId}`);
  goodsDepositRecharge(accountA.token, gc.goodsId, gc.catId);

  // 3. 等待订单落库，用后台接口查A的真实订单（orderNo/createTime/amount 一律以后台为准）
  // 先查「本地充值订单表」，查不到再兜底查「三方充值订单表」（UPIQR/PayTM 走哪张表未知，两边都试）
  sleep(5);
  const now = Date.now();
  const startTime = now - 10 * 60 * 1000;
  const endTime = now + 60 * 1000;
  let { orders, source: orderSource } = findOrders(adminToken, accountA.userId, startTime, endTime);
  if (!orders || orders.length === 0) {
    sleep(5);
    ({ orders, source: orderSource } = findOrders(adminToken, accountA.userId, startTime, endTime));
  }
  if (!orders || orders.length === 0) {
    throw new Error(`[${TAG}] 后台（Local+Third两张表）都查不到账号A刚发起的充值订单，无法继续验证`);
  }
  const order = orders[0];
  console.log(
    `[${TAG}] 后台确认账号A真实订单(来源表=${orderSource}): orderNo=${order.orderNo} createTime=${order.createTime} ` +
      `amount=${order.amount} state=${order.rechargeState}`
  );

  return { adminToken, accountA, accountB, order, tenantId: TENANT_ID };
}

export default function (data) {
  const { adminToken, accountA, accountB, order } = data;

  // ===== 场景A：B账号用自己的token，带A的orderNo+createTime查询订单详情 =====
  console.log(`\n[${TAG}] ===== 场景A：越权读取测试 GetLocalRechargeOrderDetail =====`);
  const detailAsB = getLocalRechargeOrderDetail(accountB.token, order.orderNo, order.createTime);
  console.log(`[${TAG}] B账号查询结果: ${JSON.stringify(detailAsB)}`);

  let scenarioAVuln = false;
  if (detailAsB && typeof detailAsB === 'object' && detailAsB.amount !== undefined) {
    // sendRequest 在业务成功(msgCode===0且data非空)时直接返回 data 本身（无外层msgCode）
    const amountMatch =
      String(detailAsB.amount) === String(order.amount) || String(detailAsB.originAmount) === String(order.amount);
    console.log(
      `[${TAG}] ⚠️ B账号拿到了A的订单详情! amount=${detailAsB.amount} ` +
        `(A真实amount=${order.amount}, 金额匹配=${amountMatch})`
    );
    scenarioAVuln = true;
  } else {
    const msgCode = detailAsB ? detailAsB.msgCode : 'N/A';
    const msg = detailAsB ? detailAsB.msg : 'N/A';
    console.log(`[${TAG}] ✅ B账号未能拿到A的订单详情 (msgCode=${msgCode}, msg=${msg})，权限校验看起来生效`);
  }
  console.log(`##R##scenarioA_idor_read|orderNo=${order.orderNo}|${scenarioAVuln ? 'VULNERABLE' : 'SAFE'}`);

  sleep(2);

  // ===== 场景B：B账号用自己的token，给A的订单提交伪造凭证，提交后用后台核实是否真的改了A的数据 =====
  console.log(`\n[${TAG}] ===== 场景B：越权写入测试 SubmitCertificate =====`);
  const fakeTransactionId = 'IDORPOC' + generateCryptoRandomString(6);
  const submitResp = submitCertificate(accountB.token, order.orderNo, order.createTime, fakeTransactionId, 1);
  console.log(`[${TAG}] B账号提交凭证结果: ${JSON.stringify(submitResp)}`);

  sleep(3);
  // 后台重新查A的订单，核实transactionId字段是否真的被B的伪造值覆盖（不信任前台返回码）
  const now2 = Date.now();
  const { orders: ordersAfter } = findOrders(adminToken, accountA.userId, now2 - 15 * 60 * 1000, now2 + 60 * 1000);
  const orderAfter = (ordersAfter || []).find((o) => o.orderNo === order.orderNo) || null;

  let scenarioBVuln = false;
  if (orderAfter) {
    console.log(`[${TAG}] 后台重查A订单: ${JSON.stringify(orderAfter)}`);
    if (orderAfter.transactionId && String(orderAfter.transactionId).includes(fakeTransactionId)) {
      console.log(
        `[${TAG}] ⚠️ A账号订单的transactionId已被B提交的伪造值覆盖! transactionId=${orderAfter.transactionId}`
      );
      scenarioBVuln = true;
    } else {
      console.log(`[${TAG}] ✅ A账号订单字段未被B的提交影响 (transactionId=${orderAfter.transactionId})`);
    }
  } else {
    console.log(`[${TAG}] ⚠️ 后台查不到A的订单(可能已变化或查询窗口不够)，无法核实场景B`);
  }
  console.log(
    `##R##scenarioB_idor_write|orderNo=${order.orderNo}|${scenarioBVuln ? 'VULNERABLE' : orderAfter ? 'SAFE' : 'UNKNOWN'}`
  );

  sleep(1);
}
