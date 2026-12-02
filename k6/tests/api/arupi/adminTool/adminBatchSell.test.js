/**
 * AR Wallet 后台运维工具 —— 批量卖出压测。
 *
 * 跟 ../sellOrderSplit.test.js（会员直接登录那套，走 apiarb-sit.35456462.com）是两套完全
 * 不同的系统：这个脚本打的是 2026-12-01 实测发现的后台运维工具（ar-wallet-test.arbpay.xin），
 * 管理员登录后代会员批量创建卖出订单。两个都保留，分别覆盖"会员并发压测触发后端撮合"和
 * "后台批量造卖单数据"两种不同的测试场景。
 *
 * 用法（管理员账密优先读 -e 参数，不传则读项目根目录 .env 的 ARUPI_ADMIN_USERNAME/
 * ARUPI_ADMIN_PASSWORD——这是真实凭据，不提交进代码库，改账密直接改 .env 即可）：
 *   k6 run k6/tests/api/arupi/adminTool/adminBatchSell.test.js
 *   k6 run -e ARUPI_ADMIN_USERNAME=xxx -e ARUPI_ADMIN_PASSWORD=xxx adminBatchSell.test.js
 *
 * 可选覆盖：
 *   ARUPI_ADMIN_SELL_VUS=3            并发数（默认3，跟前端UI自己的并发上限一致）
 *   ARUPI_ADMIN_SELL_COUNT=10         总共创建多少笔卖出订单（默认10）
 *   ARUPI_ADMIN_SELL_MIN_AMOUNT=100   单笔金额下限（默认100，跟前端UI默认一致）
 *   ARUPI_ADMIN_SELL_MAX_AMOUNT=5000  单笔金额上限（默认5000，跟前端UI默认一致）
 *   ARUPI_ADMIN_SELL_MEMBER_USERNAME  只压这一个会员（不填则轮询 sell-member/list 里全部会员）
 *
 * 2026-12-02排查"卖出失败"实测确认的两类必然失败，已在 setup() 里提前过滤：
 *   - code=ERROR msg="Selling failed"：挑到的收款UPI是 linkStatus=0(KYC掉线未链接)，
 *     换金额/换会员都没用；pickSellableUpi() 会优先选已链接KYC、其次普通UPI。
 *   - code=ERROR msg="Insufficient balance"：会员余额 < 最低卖出额，提前跳过该会员。
 * 已知局限：余额只是 setup 阶段的一次性快照，没有跟并发消耗实时同步——多笔连续抽中
 * 同一个低余额会员时，仍可能在快照之后真的被打到不够，这是压测本身的正常竟态，不是bug。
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
import { adminLogin, listSellMembers, getSellPageData, pickSellableUpi, createSellOrder } from './adminApi.js';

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

  // 提前把每个候选会员的收款UPI挑出来，VU运行阶段就不用每次都查一遍。
  // 2026-12-02 实测确认：挑到 linkStatus=0(KYC未链接) 的UPI下单必定返回
  // "Selling failed"，换金额/换会员都没用，必须跳过该UPI用别的，见 pickSellableUpi。
  const members = [];
  for (const m of candidateMembers) {
    const pageData = getSellPageData(auth.adminAccessToken, m.id, auth.environment, auth.merchantProfileId);
    if (!pageData) continue;
    if (pageData.ongoingOrderCount > 0) {
      console.warn(`[ArupiAdminSetup] 会员 ${m.username}(sellMemberId=${m.id}) 有${pageData.ongoingOrderCount}笔进行中订单，跳过`);
      continue;
    }
    const upi = pickSellableUpi(pageData);
    if (!upi) {
      console.warn(`[ArupiAdminSetup] 会员 ${m.username}(sellMemberId=${m.id}) 没有可卖出的收款UPI(仅剩KYC未链接的)，跳过`);
      continue;
    }
    // 余额低于会员自己的最低卖出额(memberMinimumSellAmount)就一定会"Insufficient balance"，
    // 提前跳过，不留到 default() 里才报错——这不是bug，是真实业务状态。
    const minSellable = Math.max(SELL_MIN_AMOUNT, pageData.memberMinimumSellAmount || 0);
    if (pageData.balance < minSellable) {
      console.warn(`[ArupiAdminSetup] 会员 ${m.username}(sellMemberId=${m.id}) 余额=${pageData.balance} < 最低卖出额=${minSellable}，跳过`);
      continue;
    }
    members.push({
      sellMemberId: m.id,
      memberId: m.username,
      upiId: upi.upiId,
      upiAddress: upi.upiAddress,
      balance: pageData.balance,
      maxSellAmount: pageData.maxSellAmount,
      memberMinimumSellAmount: pageData.memberMinimumSellAmount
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
  // setup阶段的balance只是一次性快照，并发多笔会很快过期，这里只用来防止金额上限
  // 明显超过余额的离谱请求；真实余额不足仍以后端返回为准。
  const min = Math.max(SELL_MIN_AMOUNT, member.memberMinimumSellAmount || 0);
  const max = Math.min(SELL_MAX_AMOUNT, member.maxSellAmount || SELL_MAX_AMOUNT, member.balance || SELL_MAX_AMOUNT);
  const amount = randomSellAmount(min, max);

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
