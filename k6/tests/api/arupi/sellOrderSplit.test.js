/**
 * ARUPI「卖单拆单」压测 —— 从 JMeter 脚本 卖单拆单.jmx 转写而来。
 *
 * jmx 里原本是 6 个 ThreadGroup：
 *   1. 卖出拆单-有登录接口      —— 每次迭代都登录 -> 获取UPI -> 卖出前校验 -> 卖出
 *   2. 卖出拆单-无登录接口      —— 用预先登录好的 token（跳过登录） -> 同上业务流程
 *   3. 获取卖单用户token        —— 纯粹的"预登录换token"准备工作，把token写CSV给1/2/6复用
 *   4. 撮合内部订单-买入        —— 快捷买入 -> 买成功就立即取消支付（用来驱动跟卖单的撮合）
 *   5. 获取买单用户token        —— 同3，给4准备买方token
 *   6. 卖单取消                —— 查当前进行中的卖单 -> 取消撮合
 *
 * k6 原生没有文件写入能力，也没有"跨ThreadGroup共享数据"的概念，3/5 这两个纯准备性质的
 * ThreadGroup 在 k6 里用 setup()（整个测试运行前只跑一次，返回值会分发给每个VU）替代，
 * 不再写文件；1/2/4/6 四个真正产生负载的 ThreadGroup 对应下面 4 个 scenario。
 *
 * 用法（先用极小流量验证脚本本身能跑通，再放到真实压测参数）：
 *   k6 run -e ARUPI_SELL_LOGIN_VUS=2 -e ARUPI_SELL_LOGIN_RAMPUP=5s -e ARUPI_SELL_LOGIN_HOLD=5s \
 *          -e ARUPI_SELL_TOKEN_VUS=2 -e ARUPI_BUY_VUS=2 -e ARUPI_CANCEL_VUS=2 \
 *          k6/tests/api/arupi/sellOrderSplit.test.js
 * 真实压测时去掉这些覆盖，直接用 arupiConfig.js 里跟 jmx 一致的默认值（200线程等）即可。
 * 真实账号池见 accountPool.js 顶部注释。
 */

import { SCENARIO_CONFIG, SETUP_SELL_ACCOUNT_COUNT, SETUP_BUY_ACCOUNT_COUNT } from './arupiConfig.js';
import { sellAccounts, buyAccounts, amounts, pickCyclic } from './accountPool.js';
import {
  login,
  getCurrentCollectionInfo,
  beforeSell,
  sell,
  quickBuyConfirmBuy,
  cancelBuyPayment,
  getMemberProcessingOrder,
  cancelSellMatching
} from './arupiApi.js';

function stages(cfg) {
  return [
    { duration: cfg.rampUp, target: cfg.vus },
    { duration: cfg.holdFor, target: cfg.vus }
  ];
}

export const options = {
  scenarios: {
    // 对应 ThreadGroup「卖出拆单-有登录接口」
    sellWithLogin: {
      executor: 'ramping-vus',
      exec: 'sellWithLogin',
      startVUs: 0,
      stages: stages(SCENARIO_CONFIG.sellWithLogin)
    },
    // 对应 ThreadGroup「卖出拆单-无登录接口」
    sellWithToken: {
      executor: 'ramping-vus',
      exec: 'sellWithToken',
      startVUs: 0,
      stages: stages(SCENARIO_CONFIG.sellWithToken)
    },
    // 对应 ThreadGroup「撮合内部订单-买入」
    matchBuyOrders: {
      executor: 'ramping-vus',
      exec: 'matchBuyOrders',
      startVUs: 0,
      stages: stages(SCENARIO_CONFIG.matchBuyOrders)
    },
    // 对应 ThreadGroup「卖单取消」（jmx 原本没设置Scheduler/Duration，人工停止；
    // 这里给了默认总时长，可用 ARUPI_CANCEL_* 环境变量调整）
    cancelSellOrders: {
      executor: 'ramping-vus',
      exec: 'cancelSellOrders',
      startVUs: 0,
      stages: stages(SCENARIO_CONFIG.cancelSellOrders)
    }
  },
  thresholds: {
    http_req_duration: ['p(95)<10000']
  }
};

/**
 * setup() 只跑一次：预先登录账号池里的若干账号，换好token分发给各VU，
 * 替代 jmx「获取卖单用户token」/「获取买单用户token」两个 ThreadGroup 写CSV的做法。
 */
export function setup() {
  const sellTokens = [];
  for (let i = 0; i < SETUP_SELL_ACCOUNT_COUNT && sellAccounts.length > 0; i++) {
    const acc = pickCyclic(sellAccounts, i);
    const result = login(acc.phone, acc.password);
    if (result) {
      sellTokens.push({ phone: acc.phone, token: result.accessToken });
    } else {
      console.warn(`[ArupiSetup] 预登录卖方账号失败，跳过: ${acc.phone}`);
    }
  }

  const buyTokens = [];
  for (let i = 0; i < SETUP_BUY_ACCOUNT_COUNT && buyAccounts.length > 0; i++) {
    const acc = pickCyclic(buyAccounts, i);
    const result = login(acc.phone, acc.password);
    if (result) {
      buyTokens.push({ phone: acc.phone, token: result.accessToken });
    } else {
      console.warn(`[ArupiSetup] 预登录买方账号失败，跳过: ${acc.phone}`);
    }
  }

  console.log(`[ArupiSetup] 预登录完成: 卖方token=${sellTokens.length}个, 买方token=${buyTokens.length}个`);
  return { sellTokens, buyTokens };
}

/** 卖出一次（获取UPI -> 卖出前校验 -> 卖出），token 已知时复用，共用给下面两个 scenario */
function runSellOnce(token) {
  const upi = getCurrentCollectionInfo(token);
  if (!upi) return;

  if (!beforeSell(token, upi.upiId)) return;

  const amount = pickCyclic(amounts, __ITER);
  sell(token, amount, upi.upiCollectionInfoId);
}

/** ThreadGroup「卖出拆单-有登录接口」：每次迭代都重新登录 */
export function sellWithLogin() {
  if (sellAccounts.length === 0) {
    console.error('[SellWithLogin] 卖方账号池为空，检查 ARUPI_SELL_ACCOUNTS_FILE');
    return;
  }
  const index = (__VU - 1 + __ITER) % sellAccounts.length;
  const acc = sellAccounts[index];

  const loginResult = login(acc.phone, acc.password);
  if (!loginResult) return;

  runSellOnce(loginResult.accessToken);
}

/** ThreadGroup「卖出拆单-无登录接口」：直接用 setup() 预先登录好的 token */
export function sellWithToken(data) {
  const tokens = data.sellTokens;
  if (!tokens || tokens.length === 0) {
    console.error('[SellWithToken] setup() 没有拿到任何卖方token');
    return;
  }
  const entry = pickCyclic(tokens, __VU - 1 + __ITER);
  runSellOnce(entry.token);
}

/** ThreadGroup「撮合内部订单-买入」：快捷买入，买成功就立刻取消支付 */
export function matchBuyOrders(data) {
  const tokens = data.buyTokens;
  if (!tokens || tokens.length === 0) {
    console.error('[MatchBuyOrders] setup() 没有拿到任何买方token');
    return;
  }
  const entry = pickCyclic(tokens, __VU - 1 + __ITER);
  const amount = pickCyclic(amounts, __ITER);

  const buyOrderNo = quickBuyConfirmBuy(entry.token, amount);
  if (!buyOrderNo) return;

  cancelBuyPayment(entry.token, buyOrderNo);
}

/** ThreadGroup「卖单取消」：查当前进行中的卖单，取消撮合 */
export function cancelSellOrders(data) {
  const tokens = data.sellTokens;
  if (!tokens || tokens.length === 0) {
    console.error('[CancelSellOrders] setup() 没有拿到任何卖方token');
    return;
  }
  const entry = pickCyclic(tokens, __VU - 1 + __ITER);

  const platformOrder = getMemberProcessingOrder(entry.token);
  if (!platformOrder) return;

  cancelSellMatching(entry.token, platformOrder);
}
