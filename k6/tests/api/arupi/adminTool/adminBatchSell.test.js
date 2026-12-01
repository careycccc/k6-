/**
 * AR Wallet 后台运维工具 —— 批量卖出压测。
 *
 * 跟 ../sellOrderSplit.test.js（会员直接登录那套，走 apiarb-sit.35456462.com）是两套完全
 * 不同的系统：这个脚本打的是 2026-12-01 实测发现的后台运维工具（ar-wallet-test.arbpay.xin），
 * 管理员登录后代会员批量创建卖出订单。两个都保留，分别覆盖"会员并发压测触发后端撮合"和
 * "后台批量造卖单数据"两种不同的测试场景。
 *
 * 用法（必须传管理员账密，不内置任何默认值/样例账号——这是真实凭据，不提交进代码库）：
 *   k6 run -e ARUPI_ADMIN_USERNAME=xxx -e ARUPI_ADMIN_PASSWORD=xxx \
 *          k6/tests/api/arupi/adminTool/adminBatchSell.test.js
 *
 * 可选覆盖：
 *   ARUPI_ADMIN_SELL_VUS=3            并发数（默认3，跟前端UI自己的并发上限一致）
 *   ARUPI_ADMIN_SELL_COUNT=10         总共创建多少笔卖出订单（默认10）
 *   ARUPI_ADMIN_SELL_MIN_AMOUNT=100   单笔金额下限（默认100，跟前端UI默认一致）
 *   ARUPI_ADMIN_SELL_MAX_AMOUNT=5000  单笔金额上限（默认5000，跟前端UI默认一致）
 *   ARUPI_ADMIN_SELL_MEMBER_USERNAME  只压这一个会员（不填则轮询 sell-member/list 里全部会员）
 */

import {
  ADMIN_USERNAME,
  ADMIN_PASSWORD,
  SELL_MIN_AMOUNT,
  SELL_MAX_AMOUNT,
  TARGET_MEMBER_USERNAME,
  SELL_VUS,
  SELL_ORDER_COUNT
} from './adminConfig.js';
import { adminLogin, listSellMembers, getSellPageData, createSellOrder } from './adminApi.js';

export const options = {
  scenarios: {
    adminBatchSell: {
      executor: 'shared-iterations',
      vus: SELL_VUS,
      iterations: SELL_ORDER_COUNT,
      maxDuration: '10m'
    }
  },
  thresholds: {
    http_req_duration: ['p(95)<10000']
  }
};

/** 对应前端 SellDialog 组件里的 ge()：[min,max] 区间按100步长随机取值 */
function randomSellAmount(min, max) {
  if (max <= min) return min;
  const steps = Math.floor((max - min) / 100);
  const r = Math.floor(Math.random() * (steps + 1));
  return min + r * 100;
}

export function setup() {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error('必须通过 ARUPI_ADMIN_USERNAME / ARUPI_ADMIN_PASSWORD 环境变量传入管理员账密，脚本不内置默认凭据');
  }

  const auth = adminLogin(ADMIN_USERNAME, ADMIN_PASSWORD);
  if (!auth) {
    throw new Error('管理员登录失败，看上面的 [AdminLogin] 错误日志');
  }

  const rawMembers = listSellMembers(auth.adminAccessToken);
  const candidateMembers = TARGET_MEMBER_USERNAME
    ? rawMembers.filter((m) => m.username === TARGET_MEMBER_USERNAME)
    : rawMembers.filter((m) => m.status === 'ONLINE');

  if (candidateMembers.length === 0) {
    throw new Error(`没有可用的卖方会员（TARGET_MEMBER_USERNAME=${TARGET_MEMBER_USERNAME || '(未指定，取全部ONLINE会员)'}），检查 sell-member/list 返回`);
  }

  // 提前把每个候选会员的默认UPI收款信息查出来，VU运行阶段就不用每次都查一遍
  const members = [];
  for (const m of candidateMembers) {
    const pageData = getSellPageData(auth.adminAccessToken, m.id, auth.environment, auth.merchantProfileId);
    if (!pageData) {
      console.warn(`[ArupiAdminSetup] 会员 ${m.username}(sellMemberId=${m.id}) 没有默认UPI收款信息，跳过`);
      continue;
    }
    members.push({
      sellMemberId: m.id,
      memberId: m.username,
      upiId: pageData.defaultPaymentInfoId,
      upiAddress: pageData.defaultUpiId
    });
  }

  if (members.length === 0) {
    throw new Error('候选会员都没有可用的默认UPI收款信息，没法下单');
  }

  console.log(`[ArupiAdminSetup] 管理员登录成功, 可用卖方会员=${members.length}个, environment=${auth.environment}, merchantProfileId=${auth.merchantProfileId}`);
  return { adminAccessToken: auth.adminAccessToken, environment: auth.environment, merchantProfileId: auth.merchantProfileId, members };
}

export default function (data) {
  const member = data.members[(__VU - 1 + __ITER) % data.members.length];
  const amount = randomSellAmount(SELL_MIN_AMOUNT, SELL_MAX_AMOUNT);

  const result = createSellOrder(data.adminAccessToken, {
    memberId: member.memberId,
    amount,
    upiId: member.upiId,
    upiAddress: member.upiAddress,
    sellMemberId: member.sellMemberId,
    environment: data.environment,
    merchantProfileId: data.merchantProfileId
  });

  if (result) {
    console.log(`[ArupiAdminSell] 会员${member.memberId} 卖出成功 amount=${amount} platformOrder=${result.platformOrder}`);
  }
}
