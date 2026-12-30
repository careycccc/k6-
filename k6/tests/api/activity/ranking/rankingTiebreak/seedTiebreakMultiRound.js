/**
 * 会员排行榜「有效投注并列 tiebreak」造数脚本（第二阶段：多轮 + 并发 + 随机）
 *
 * 背景：见同目录 seedTiebreakMembers.js（第一轮，已完成，产出了"20人每人1笔投注"的
 * 验证报告）。第一轮每人只投了1笔，规则②"取该会员本期有效投注>0注单里最晚结算时间"
 * 在单笔场景下退化成了"唯一值"，没有真正测到"多笔取最晚"这个点。本脚本补这个缺口：
 *
 *   1) 复用第一轮已经造好的 20 个会员（不新增），每人在本脚本里再投 EXTRA_ROUNDS 轮
 *      （默认 2 轮，加上第一轮共 3 轮）。
 *   2) 第2轮起每人的投注金额随机，但范围和第一轮保持一致（按会员原定档位 ×[0.7,1.3]
 *      浮动），不会跳档破坏分组语义。
 *   3) 每轮按 2~4 人一组切并发小组，组内真并发提交（见 runbet/betBatch.js），不是
 *      严格串行逐人下注。
 *   4) 投注游戏类型从 runbet/gameCapability.js 缓存的真实 capableGames 列表里随机挑
 *      （3004 租户实测：WinGo_30S/WinGo_1M/WinGo_3M/TrxWinGo_1M/TrxWinGo_3M/
 *      TrxWinGo_5M/TrxWinGo_10M/MotoRace_1M，共8个，意外发现 WinGo_5M 实测投不进去）。
 *      例外：196档"第一批"核心并列组(5人)为了保证组内结算时间尽量接近/相同，固定
 *      都用同一个游戏(TrxWinGo_5M，5分钟一期)，不跟着随机——这是刻意的工程取舍，
 *      牺牲这5人的"游戏随机性"换取"核心验证场景的可控性"，报告里会说明。
 *   5) 多轮累加后，980/686/490/294四档各自的总有效投注会自然拉开差距，不再需要
 *      刻意维持同档位内的并列（这是本脚本不同于第一轮的地方）；但 196档"第一批"
 *      5人每一轮都用组内完全相同的随机目标值，确保多轮累加后总额依然完全相等，
 *      保留"最后一名附近"的真实 tiebreak 并列场景。196档"第二批"8人（第一轮已
 *      确定出局）继续独立随机投注，不强求并列。
 *
 * 20人完整分组（继承自第一轮真实验证结果，固定写死，不动态查询）：
 *   980档(非并列,3人): 172528/172532/172533
 *   686档(非并列,2人): 172534/172535
 *   490档(非并列,1人): 172531
 *   294档(非并列,1人): 172529
 *   196档第一批(核心并列组,5人): 172530/172536/172537/172538/172539
 *   196档第二批(已出局,8人): 172540/172541/172542/172543/172544/172545/172546/172547
 *
 * 跑法（PowerShell，租户 3004）：
 *   k6 run -e TENANT_ID=3004 seedTiebreakMultiRound.js
 *
 * 可调参数：
 *   EXTRA_ROUNDS=2          补几轮（不含已完成的第一轮），默认2轮（加第一轮共3轮）
 *   RATIO_MIN=0.7           本轮目标值相对原档位的随机下限倍数
 *   RATIO_MAX=1.3           本轮目标值相对原档位的随机上限倍数
 *   TARGET_STEP=10          目标值取整步长
 *   BET_UNIT=100            下注接口单注基础金额
 *   BET_SAFE_RATIO=0.95     反推本金时的保守换算系数
 *   GROUP_GAP_SEC=1         并发小组之间的间隔秒数
 *   ROUND_GAP_SEC=15        轮次之间的间隔秒数
 *   SETTLE_WAIT_SEC=420     最后一轮投完后，等待结算+查真实数据前的等待秒数（默认7分钟，
 *                           覆盖 TrxWinGo_10M 这类最长一期游戏的结算延迟）
 *   FIXED_PWD=qwer1234      20人当前的登录密码（继承自第一轮）
 *
 * 本脚本本身不落地文件（k6沙箱限制），完整控制台输出里有
 * ##MULTI_ROUND_RESULT## 标记行（含每人多轮下注明细+最终真实查询到的累计有效投注/
 * 最晚结算时间），跑完后用 `k6 run ... *>&1 | Tee-Object multiround-log.txt` 存一份
 * 供后续写报告用。
 */

import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { loginWithPassword } from '../../../recharge/rechargeLevel.service.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { isBet } from '../../../runbet/issueNumber.js';
import { getCapableGames } from '../../../runbet/gameCapability.js';
import { postBetBatch } from '../../../runbet/betBatch.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'TiebreakMultiRound';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const EXTRA_ROUNDS = parseInt(__ENV.EXTRA_ROUNDS || '2', 10);
const ROUND_START = parseInt(__ENV.ROUND_START || '2', 10); // 轮次编号起点，仅影响日志里的"第几轮"标注，不影响逻辑
const RATIO_MIN = parseFloat(__ENV.RATIO_MIN || '0.7');
const RATIO_MAX = parseFloat(__ENV.RATIO_MAX || '1.3');
const TARGET_STEP = parseInt(__ENV.TARGET_STEP || '10', 10);
const BET_UNIT = parseInt(__ENV.BET_UNIT || '100', 10);
const BET_SAFE_RATIO = parseFloat(__ENV.BET_SAFE_RATIO || '0.95');
const GROUP_GAP_SEC = parseFloat(__ENV.GROUP_GAP_SEC || '1');
const ROUND_GAP_SEC = parseFloat(__ENV.ROUND_GAP_SEC || '15');
const SETTLE_WAIT_SEC = parseInt(__ENV.SETTLE_WAIT_SEC || '420', 10);
const FIXED_PWD = __ENV.FIXED_PWD || 'qwer1234';

const CORE_GAME_CODE = 'TrxWinGo_5M'; // 核心并列组固定用这个，保证同期/结算时间接近
const BET_CONTENTS = ['Color_Green', 'Color_Violet', 'Color_Red', 'BigSmall_Big', 'BigSmall_Small'];

// 20人分组与原始档位（原始档位值来自第一轮真实验证结果，非并列组各自独立，并列组组内共享）
const MEMBER_DEFS = [
  { userId: 172528, account: '919619207653', group: 'non-tie', baseTarget: 980 },
  { userId: 172532, account: '919655280740', group: 'non-tie', baseTarget: 980 },
  { userId: 172533, account: '919784003736', group: 'non-tie', baseTarget: 980 },
  { userId: 172534, account: '919793026010', group: 'non-tie', baseTarget: 686 },
  { userId: 172535, account: '919802043948', group: 'non-tie', baseTarget: 686 },
  { userId: 172531, account: '919646264963', group: 'non-tie', baseTarget: 490 },
  { userId: 172529, account: '919628224757', group: 'non-tie', baseTarget: 294 },
  { userId: 172530, account: '919637246907', group: 'core-tie', baseTarget: 196 },
  { userId: 172536, account: '919811064007', group: 'core-tie', baseTarget: 196 },
  { userId: 172537, account: '919820082478', group: 'core-tie', baseTarget: 196 },
  { userId: 172538, account: '919828105882', group: 'core-tie', baseTarget: 196 },
  { userId: 172539, account: '919837123542', group: 'core-tie', baseTarget: 196 },
  { userId: 172540, account: '919846141523', group: 'out-tie', baseTarget: 196 },
  { userId: 172541, account: '919855164642', group: 'out-tie', baseTarget: 196 },
  { userId: 172542, account: '919864186775', group: 'out-tie', baseTarget: 196 },
  { userId: 172543, account: '919873205483', group: 'out-tie', baseTarget: 196 },
  { userId: 172544, account: '919882222023', group: 'out-tie', baseTarget: 196 },
  { userId: 172545, account: '919891241482', group: 'out-tie', baseTarget: 196 },
  { userId: 172546, account: '919899263019', group: 'out-tie', baseTarget: 196 },
  { userId: 172547, account: '919908287364', group: 'out-tie', baseTarget: 196 }
];

function randomInRange(min, max) {
  return min + Math.random() * (max - min);
}

function roundToStep(value, step) {
  return Math.round(value / step) * step;
}

/** 按目标有效投注反推下注参数，保证真实有效投注一定 >= 目标值 */
function targetToBetParams(target) {
  const principal = Math.ceil(target / BET_SAFE_RATIO);
  const betMultiple = Math.max(1, Math.ceil(principal / BET_UNIT));
  const actualPrincipal = BET_UNIT * betMultiple;
  return { amount: BET_UNIT, betMultiple, principal: actualPrincipal };
}

/** 为本轮计算每人的目标值：non-tie/out-tie 各自独立随机；core-tie 组内共享同一个随机值 */
function computeRoundTargets(members) {
  const coreRatio = randomInRange(RATIO_MIN, RATIO_MAX);
  const coreTarget = roundToStep(196 * coreRatio, TARGET_STEP);

  return members.map((m) => {
    if (m.group === 'core-tie') {
      return { ...m, roundTarget: coreTarget };
    }
    const ratio = randomInRange(RATIO_MIN, RATIO_MAX);
    const target = roundToStep(m.baseTarget * ratio, TARGET_STEP);
    return { ...m, roundTarget: target };
  });
}

/** 登录所有会员，拿前台token，就地在 members 上补 token 字段 */
function loginAll(members) {
  for (const m of members) {
    const token = loginWithPassword(m.account, FIXED_PWD);
    if (!token) {
      console.error(`[${TAG}] ❌ userId=${m.userId} account=${m.account} 登录失败`);
      m.token = null;
    } else {
      m.token = token;
      console.log(`[${TAG}] ✅ userId=${m.userId} 登录成功`);
    }
    sleep(0.3);
  }
}

/**
 * 给一组会员做"准备阶段"（选游戏+getBetToken+isBet取期号），串行完成，失败的会员
 * 自动换下一个候选游戏重试，最多把 capableGames 列表试完。
 * @param {Array} groupMembers - 本组成员，每项已带 token/amount/betMultiple
 * @param {Array<string>} capableGames - 真实可投游戏列表
 * @param {string|null} forcedGameCode - 若非空，强制所有人都用这个游戏（核心并列组用）
 * @returns {Array} 准备好的 plans，每项 { key, member, gameCode, issueNumber, betToken, gameBaseUrl, amount, betMultiple, betContent }
 */
function prepareGroup(groupMembers, capableGames, forcedGameCode) {
  const plans = [];
  for (const m of groupMembers) {
    if (!m.token) continue;
    const candidates = forcedGameCode ? [forcedGameCode] : shuffle(capableGames.slice());
    let prepared = null;
    for (const gameCode of candidates) {
      const tokenInfo = getBetToken(m.token, gameCode);
      if (!tokenInfo || !tokenInfo.token) continue;
      const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
      if (!betInfo || !betInfo.canBet) continue;
      prepared = {
        key: String(m.userId),
        member: m,
        gameCode,
        issueNumber: betInfo.issueNumber,
        betToken: tokenInfo.token,
        gameBaseUrl: tokenInfo.gameBaseUrl,
        amount: m.amount,
        betMultiple: m.betMultiple,
        betContent: BET_CONTENTS[Math.floor(Math.random() * BET_CONTENTS.length)]
      };
      break;
    }
    if (prepared) {
      plans.push(prepared);
    } else {
      console.error(`[${TAG}] ❌ userId=${m.userId} 所有候选游戏都准备失败，本组跳过该会员`);
    }
  }
  return plans;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 把数组按 2~4 人随机切块 */
function chunkRandom(arr, minSize, maxSize) {
  const chunks = [];
  let rest = arr.slice();
  while (rest.length > 0) {
    const size = Math.min(rest.length, minSize + Math.floor(Math.random() * (maxSize - minSize + 1)));
    chunks.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return chunks;
}

/**
 * 跑一轮：核心并列组5人优先执行（切成2~3人的并发小组，紧邻执行，保证betTime接近），
 * 然后其余15人随机分组穿插并发执行。
 */
function runRound(round, members, capableGames) {
  console.log(`[${TAG}] ========== 第 ${round} 轮开始 ==========`);
  const targeted = computeRoundTargets(members);
  for (const m of targeted) {
    const { amount, betMultiple, principal } = targetToBetParams(m.roundTarget);
    m.amount = amount;
    m.betMultiple = betMultiple;
    m.principal = principal;
  }

  console.log(`[${TAG}] 第 ${round} 轮本金计划：`);
  for (const m of targeted) {
    console.log(`[${TAG}]   userId=${m.userId} 分组=${m.group} 本轮目标有效投注=${m.roundTarget} 本金=${m.principal}(=${m.amount}×${m.betMultiple})`);
  }

  const roundResults = [];
  const coreMembers = targeted.filter((m) => m.group === 'core-tie');
  const otherMembers = targeted.filter((m) => m.group !== 'core-tie');

  // 核心并列组：切成 2~3 人的并发小组，紧邻执行（固定游戏，保证同期/结算时间接近）
  const coreGroups = chunkRandom(shuffle(coreMembers), 2, 3);
  for (const g of coreGroups) {
    const plans = prepareGroup(g, capableGames, CORE_GAME_CODE);
    if (plans.length === 0) continue;
    const betAt = Date.now();
    const results = postBetBatch(plans);
    for (const p of plans) {
      const r = results[p.key] || { ok: false };
      roundResults.push({
        round, userId: p.member.userId, group: p.member.group, gameCode: p.gameCode,
        issueNumber: p.issueNumber, betAt, betAtIso: new Date(betAt).toISOString(),
        principal: p.member.principal, roundTarget: p.member.roundTarget, betOk: r.ok
      });
    }
    sleep(GROUP_GAP_SEC);
  }

  // 其余15人：随机切 2~4 人一组，随机游戏，并发执行
  const otherGroups = chunkRandom(shuffle(otherMembers), 2, 4);
  for (const g of otherGroups) {
    const plans = prepareGroup(g, capableGames, null);
    if (plans.length === 0) continue;
    const betAt = Date.now();
    const results = postBetBatch(plans);
    for (const p of plans) {
      const r = results[p.key] || { ok: false };
      roundResults.push({
        round, userId: p.member.userId, group: p.member.group, gameCode: p.gameCode,
        issueNumber: p.issueNumber, betAt, betAtIso: new Date(betAt).toISOString(),
        principal: p.member.principal, roundTarget: p.member.roundTarget, betOk: r.ok
      });
    }
    sleep(GROUP_GAP_SEC);
  }

  const okCount = roundResults.filter((r) => r.betOk).length;
  console.log(`[${TAG}] 第 ${round} 轮完成：成功 ${okCount}/${targeted.length}`);
  return roundResults;
}

/** 查某个会员本期（UTC当天）全部已结算注单，返回 { validSum, maxSettlementTime, orderCount } */
function queryMemberFinalBetOrders(adminToken, userId, dayStartUnix, dayEndUnix) {
  const payload = {
    queryTimeType: 'SettleTime',
    orderState: 1,
    userId: String(userId),
    beginTimeUnix: dayStartUnix,
    endTimeUnix: dayEndUnix,
    pageNo: 1,
    pageSize: 100,
    orderBy: 'Desc',
    sortField: 'BetTime'
  };
  const r = tenantRequest('/api/ThirdGame/GetBetRecordPageList', payload, { isDesk: false, tenantId: TENANT_ID, forceTenant: true, token: adminToken });
  if (!r || !r.data || !Array.isArray(r.data.list)) {
    return { validSum: 0, maxSettlementTime: null, orderCount: 0, orders: [] };
  }
  let validSum = 0;
  let maxSettlementTime = null;
  for (const o of r.data.list) {
    const valid = Number(o.validAmount) || 0;
    if (valid > 0) {
      validSum += valid;
      if (!maxSettlementTime || Number(o.settlementTime) > Number(maxSettlementTime)) {
        maxSettlementTime = o.settlementTime;
      }
    }
  }
  return { validSum, maxSettlementTime, orderCount: r.data.list.length, orders: r.data.list };
}

export default function () {
  console.log(`[${TAG}] ========== 开始第二阶段多轮造数：租户=${TENANT_ID} 补${EXTRA_ROUNDS}轮 ==========`);

  const adminToken = tenantAdminLogin(TENANT_ID, true);
  if (!adminToken) {
    console.error(`[${TAG}] ❌ 后台管理员登录失败，终止`);
    return;
  }
  console.log(`[${TAG}] ✅ 后台管理员登录成功`);

  const capableGames = getCapableGames(TENANT_ID, ['WinGo_30S', 'WinGo_1M', 'TrxWinGo_5M']);
  console.log(`[${TAG}] 真实可投游戏列表(${capableGames.length}个): ${capableGames.join(', ')}`);

  const members = MEMBER_DEFS.map((m) => ({ ...m }));
  loginAll(members);
  const loggedInCount = members.filter((m) => m.token).length;
  console.log(`[${TAG}] 登录完成：${loggedInCount}/${members.length}`);
  if (loggedInCount === 0) {
    console.error(`[${TAG}] ❌ 没有任何会员登录成功，终止`);
    return;
  }

  const allRoundResults = [];
  for (let i = 0; i < EXTRA_ROUNDS; i++) {
    const round = i + ROUND_START; // 第一轮是 seedTiebreakMembers.js 跑的，默认从第2轮开始（ROUND_START 可覆盖）
    const roundResults = runRound(round, members.filter((m) => m.token), capableGames);
    allRoundResults.push(...roundResults);
    if (i < EXTRA_ROUNDS - 1) {
      console.log(`[${TAG}] 等待 ${ROUND_GAP_SEC}s 后进入下一轮...`);
      sleep(ROUND_GAP_SEC);
    }
  }

  console.log(`[${TAG}] ========== 所有轮次下注完成，本地累计明细 ==========`);
  const byUser = new Map();
  for (const r of allRoundResults) {
    if (!byUser.has(r.userId)) byUser.set(r.userId, []);
    byUser.get(r.userId).push(r);
  }
  for (const [userId, rounds] of byUser) {
    const principalSum = rounds.filter((r) => r.betOk).reduce((s, r) => s + r.principal, 0);
    console.log(`[${TAG}] userId=${userId} 本次新增轮次本金合计=${principalSum} 成功轮次=${rounds.filter((r) => r.betOk).length}/${rounds.length}`);
  }

  console.log(`[${TAG}] ##MULTI_ROUND_LOCAL##` + JSON.stringify({ tenantId: TENANT_ID, extraRounds: EXTRA_ROUNDS, finishedBettingAt: new Date().toISOString(), allRoundResults }));

  console.log(`[${TAG}] 等待 ${SETTLE_WAIT_SEC}s 让最后一轮注单结算，再查真实累计数据...`);
  sleep(SETTLE_WAIT_SEC);

  console.log(`[${TAG}] ========== 查真实数据：每人本期(当天)全部注单累计有效投注 + 最晚结算时间 ==========`);
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)).getTime() - 24 * 3600 * 1000;
  const dayEnd = dayStart + 2 * 24 * 3600 * 1000; // 宽松覆盖前一天到后一天，避免UTC/IST跨天边界问题
  const finalData = [];
  for (const m of members) {
    const data = queryMemberFinalBetOrders(adminToken, m.userId, dayStart, dayEnd);
    finalData.push({ userId: m.userId, account: m.account, group: m.group, ...data });
    console.log(`[${TAG}] userId=${m.userId} 分组=${m.group} 真实累计有效投注=${data.validSum} 最晚结算时间=${data.maxSettlementTime} 注单数=${data.orderCount}`);
    sleep(0.5);
  }

  const sorted = finalData.slice().sort((a, b) => {
    if (b.validSum !== a.validSum) return b.validSum - a.validSum;
    if (a.maxSettlementTime !== b.maxSettlementTime) return Number(a.maxSettlementTime) - Number(b.maxSettlementTime);
    return String(b.userId).localeCompare(String(a.userId));
  });
  console.log(`[${TAG}] ========== 本地模拟排序（真实累计有效投注降序 → 最晚结算时间升序 → 会员ID倒序） ==========`);
  sorted.forEach((d, idx) => {
    console.log(`[${TAG}]   预计rank=${idx + 1} userId=${d.userId} 分组=${d.group} 真实累计有效投注=${d.validSum} 最晚结算时间=${d.maxSettlementTime}`);
  });

  console.log(`[${TAG}] ##MULTI_ROUND_FINAL##` + JSON.stringify({ tenantId: TENANT_ID, finalData, sorted: sorted.map((d, idx) => ({ ...d, expectedRank: idx + 1 })) }));

  console.log(`[${TAG}] ---------- 顺手自检：查一次实时日榜 ----------`);
  const rankR = tenantRequest('/api/Rank/GetUserRankRealTimeList', { rankType: 1, pageNo: 1, pageSize: 200, orderBy: 'Asc' }, { isDesk: false, tenantId: TENANT_ID, forceTenant: true, token: adminToken });
  if (rankR && rankR.data && Array.isArray(rankR.data.list)) {
    const seededUserIds = new Set(members.map((m) => String(m.userId)));
    const hits = rankR.data.list.filter((item) => seededUserIds.has(String(item.userId)));
    hits.sort((a, b) => Number(a.rank) - Number(b.rank));
    console.log(`[${TAG}] 实时榜总人数(totalCount)=${rankR.data.totalCount}，本次造数会员命中榜单 ${hits.length} 个：`);
    for (const h of hits) {
      console.log(`[${TAG}]   真实rank=${h.rank} userId=${h.userId} validBetAmount=${h.validBetAmount} calcTime=${h.calcTime}`);
    }
  } else {
    console.error(`[${TAG}] 自检查询实时榜失败: ${JSON.stringify(rankR)}`);
  }
}
