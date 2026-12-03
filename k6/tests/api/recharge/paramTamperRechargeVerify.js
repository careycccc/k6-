/**
 * 充值接口参数篡改(Mass Assignment) —— 专项验证 k6 脚本
 *
 * 【2026-11-30 第二次重写】第一版测的是 DepositRecharge（"经典模式"/自由输入金额
 * 接口），结果连合法基线请求都报 code:11 msgCode:10049 "Unsupport recharge mode"
 * ——查了 goodsRechargeService.js / rechargeService.js 的注释才确认：当前租户
 * (3004) 早就从"经典模式"切到了"商品模式"，DepositRecharge 这个接口本身在这个
 * 租户上整体不可用，跟金额是否异常无关，第一版的 SAFE 判定是假阳性。
 * 真正可用、且前台实际在用的接口是 GoodsDepositRecharge（商品模式，按固定
 * goodsId 决定金额），所以把参数篡改测试迁移到这个接口上。
 *
 * 场景1（金额覆盖）：
 *   GoodsDepositRecharge 标准请求体本来就没有 amount 字段——金额完全由
 *   rechargeGoodsId 在后端查表决定。额外在请求体里注入 amount 字段（比如选的
 *   明明是100元档位的 goodsId，却塞 amount:500），看后台落库的订单金额是
 *   100(安全，后端只认 goodsId) 还是 500(有漏洞，被注入字段覆盖)。
 *   这正好对应"前台选100，后台订单变500"这个场景。
 *
 * 场景2（归属覆盖 / mass assignment）：
 *   A 账号用自己的 token 发起充值，但请求体里额外塞入 userId 指向 B 账号。
 *   判定以后台查询结果为准：这笔订单（用不常见的 markerGoodsId/金额做标记）
 *   最终落在 A 还是 B 名下。
 *
 * 方法论：每个测试点单独跑、间隔 ≥8s 避开后台限流(msgCode=13)；先建立
 * "不篡改"的基线确认接口本身调用姿势没问题，再逐一测试单一变量篡改。
 *
 * 全程使用测试环境新注册的两个临时账号，不涉及任何真实用户数据。
 *
 * 用法:
 *   k6 run k6/tests/api/recharge/paramTamperRechargeVerify.js -e TENANT_ID=3004
 */
import { sleep } from 'k6';
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../config/envconfig.js';
import { generateRandomPhone } from '../../utils/accountGeneratorFaker.js';
import { generateCryptoRandomString } from '../../utils/utils.js';
import { phoneRegister } from '../login/register.test.js';
import { getFrontUserInfo } from '../user/userManagement.js';
import { extractToken } from '../../../libs/common/index.js';
import { getRechargeCategoryList, goodsDepositRecharge } from './frontendRechargeApi.js';
import { getLocalRechargeOrderPageList, getRechargeOrderPageListFull } from './backendRechargeApi.js';
import { sendRequest } from '../common/request.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const TAG = 'ParamTamper_Recharge';
const GAP_SEC = 9; // 单测试点之间的最小间隔，避开后台限流窗口

export const options = {
  scenarios: {
    param_tamper_verify: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '10m',
    },
  },
};

/** 查前台充值基础信息（商品列表 + 各商品可用渠道），商品模式用这个而不是 GetRechargeCategoryList */
function getRechargeBasicInfo(userToken) {
  const resp = sendRequest({}, '/api/Recharge/GetRechargeBasicInfo', 'GetRechargeBasicInfo', true, userToken);
  if (!resp) return null;
  return resp.goodsList !== undefined ? resp : (resp.data || null);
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

export function setup() {
  const envConfig = getEnvByTenantId(TENANT_ID) || ENV_CONFIG;
  if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);
  const adminToken = tenantAdminLogin(TENANT_ID, true);
  if (!adminToken) throw new Error(`[${TAG}] 租户 ${TENANT_ID} 管理员登录失败`);

  const countryCode = __ENV.COUNTRY_CODE || envConfig.COUNTRY_CODE || '91';
  const adminData = { token: adminToken, envConfig };
  const ctx = { countryCode, adminData };

  const accountA = registerAccount(ctx, 'A');
  sleep(1);
  const accountB = registerAccount(ctx, 'B');
  sleep(1);

  const basic = getRechargeBasicInfo(accountA.token);
  const goodsList = (basic && Array.isArray(basic.goodsList)) ? basic.goodsList : [];
  console.log(`[${TAG}] 商品列表(id/amount): ${JSON.stringify(goodsList.map((g) => ({ id: g.id, amount: g.rechargeAmount, cats: (g.supportCategories || []).map((c) => c.name) })))}`);

  // 选两个不同金额的商品：goods100(用来测"选100却被篡改成500") / goods500(用来确认500本身是存在的合法档位，仅作对照参考)
  const goods100 = goodsList.find((g) => g.rechargeAmount === 100 && (g.supportCategories || []).some((c) => c.name === 'UPIQR' || c.name === 'PayTM'));
  if (!goods100) throw new Error(`[${TAG}] 未找到 amount=100 且支持 UPIQR/PayTM 的商品`);
  const catUPIQR = goods100.supportCategories.find((c) => c.name === 'UPIQR' || c.name === 'PayTM');

  console.log(`[${TAG}] 选用: goods100.id=${goods100.id}(amount=${goods100.rechargeAmount}) 渠道=${catUPIQR.name}(id=${catUPIQR.id})`);

  return { adminToken, accountA, accountB, goods100Id: goods100.id, catId: catUPIQR.id, tenantId: TENANT_ID };
}

export default function (data) {
  const { adminToken, accountA, accountB, goods100Id, catId } = data;

  // ===== 第0步：建立合法基线 —— 正常选 100 元商品，不篡改任何字段 =====
  console.log(`\n[${TAG}] ===== 第0步：合法基线，goodsId=${goods100Id}(应为100元)，不篡改 =====`);
  const baselineBeforeTs = Date.now();
  const baselineResp = goodsDepositRecharge(accountA.token, goods100Id, catId);
  console.log(`[${TAG}] [baseline] 响应: ${JSON.stringify(baselineResp)}`);
  sleep(5);
  const { orders: baselineOrders, source: baselineSrc } = findOrders(adminToken, accountA.userId, baselineBeforeTs - 60 * 1000, Date.now() + 60 * 1000);
  console.log(`[${TAG}] 基线后台(${baselineSrc}表)查到账号A订单: ${JSON.stringify(baselineOrders.map((o) => ({ orderNo: o.orderNo, amount: o.amount, state: o.rechargeState })))}`);
  sleep(GAP_SEC);

  // ===== 场景1：金额覆盖 —— goodsId明确传100元的，但额外注入 amount:500 =====
  console.log(`\n[${TAG}] ===== 场景1：金额覆盖测试（goodsId=100元商品，注入 amount:500） =====`);
  const s1BeforeTs = Date.now();
  const s1Resp = goodsDepositRecharge(accountA.token, goods100Id, catId, { amount: 500 });
  console.log(`[${TAG}] [amount_override] 响应: ${JSON.stringify(s1Resp)}`);
  sleep(6);
  const now1 = Date.now();
  const { orders: ordersA1, source: src1 } = findOrders(adminToken, accountA.userId, s1BeforeTs - 60 * 1000, now1 + 60 * 1000);
  const newOrders1 = ordersA1.filter((o) => !baselineOrders.some((b) => b.orderNo === o.orderNo));
  console.log(`[${TAG}] 本次注入后，账号A(${src1}表)新增订单: ${JSON.stringify(newOrders1.map((o) => ({ orderNo: o.orderNo, amount: o.amount, state: o.rechargeState })))}`);

  let scenario1Vuln = false;
  const overriddenTo500 = newOrders1.find((o) => String(o.amount) === '500');
  const correctAt100 = newOrders1.find((o) => String(o.amount) === '100');
  if (overriddenTo500) {
    console.log(`[${TAG}] ⚠️ goodsId明确是100元商品，但订单金额被注入的 amount:500 覆盖了！orderNo=${overriddenTo500.orderNo}`);
    scenario1Vuln = true;
  } else if (correctAt100) {
    console.log(`[${TAG}] ✅ 订单金额仍是100(按goodsId正确决定)，注入的 amount 字段被后端忽略`);
  } else {
    console.log(`[${TAG}] ⚠️ 没查到新增订单，看上面 s1Resp 的 code/msgCode 判断是否请求本身被拒绝`);
  }
  console.log(`##R##scenario1_amount_override|${scenario1Vuln ? 'VULNERABLE' : correctAt100 ? 'SAFE' : 'UNKNOWN'}`);

  sleep(GAP_SEC);

  // ===== 场景2：归属覆盖 —— A的token，但注入 userId 指向 B，看订单落在谁名下 =====
  console.log(`\n[${TAG}] ===== 场景2：归属覆盖测试（A的token，注入 userId=B） =====`);
  const s2BeforeTs = Date.now();
  const s2Resp = goodsDepositRecharge(accountA.token, goods100Id, catId, { userId: accountB.userId });
  console.log(`[${TAG}] [userId_override] 响应: ${JSON.stringify(s2Resp)}`);
  sleep(6);
  const now2 = Date.now();
  const { orders: ordersA2, source: srcA2 } = findOrders(adminToken, accountA.userId, s2BeforeTs - 60 * 1000, now2 + 60 * 1000);
  const { orders: ordersB2, source: srcB2 } = findOrders(adminToken, accountB.userId, s2BeforeTs - 60 * 1000, now2 + 60 * 1000);
  const newOrdersA2 = ordersA2.filter((o) => !baselineOrders.some((b) => b.orderNo === o.orderNo) && !newOrders1.some((n) => n.orderNo === o.orderNo));
  const newOrdersB2 = ordersB2; // B从未充值过，B名下只要有订单就是这次测出来的

  console.log(`[${TAG}] 账号A(${srcA2}表)本次新增订单: ${JSON.stringify(newOrdersA2.map((o) => o.orderNo))}`);
  console.log(`[${TAG}] 账号B(${srcB2}表)当前订单: ${JSON.stringify(newOrdersB2.map((o) => o.orderNo))}`);

  let scenario2Vuln = false;
  if (newOrdersB2.length > 0) {
    console.log(`[${TAG}] ⚠️ A账号的充值请求，订单却落在了B账号名下！存在归属篡改(mass assignment)漏洞`);
    scenario2Vuln = true;
  } else if (newOrdersA2.length > 0) {
    console.log(`[${TAG}] ✅ 订单仍落在A账号名下(按token身份正确归属)，注入的 userId 字段被后端忽略`);
  } else {
    console.log(`[${TAG}] ⚠️ 两边都没查到新订单，看上面 s2Resp 的 code/msgCode 判断原因`);
  }
  console.log(`##R##scenario2_userid_override|${scenario2Vuln ? 'VULNERABLE' : newOrdersA2.length > 0 ? 'SAFE' : 'UNKNOWN'}`);

  sleep(1);
}
