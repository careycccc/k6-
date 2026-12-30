/**
 * 会员排行榜「有效投注并列 tiebreak」造数脚本（日榜，rankType=1）
 *
 * 背景：见同目录 rankingTiebreak.testcases.md。maxRank 已从 500 改成 10（12-30 生效）。
 *
 * 造数策略（12-30 按用户两轮反馈迭代，不再是「全员下同一笔固定金额」）：
 *   先查后台真实配置 GetUserRankConfigList（rankType=1，日榜）拿到 minValidBetAmount（最小上榜
 *   有效投注门槛）和 maxRank（榜单最大人数），把本次造数的会员分成三组（人数优先级：边界并列组
 *   > 前部并列组 > 纯随机组，人数不够时先紧着边界组、再降级前部并列组对数）：
 *     1) 边界并列组（boundary-tie，本次测试重点）：TIE_COUNT 人，有效投注固定 = minValidBetAmount
 *        （刚好卡在上榜门槛上），依次下注、错开时间，制造"有效投注完全相同、靠结算时间早晚竞争
 *        边界名额"的场景——这是最后 1~2 名附近的争抢，优先级最高，必须保证样本数量。
 *     2) 前部并列组（front-tie）：FRONT_TIE_PAIRS 对（每对 2 人），每对的有效投注相同、但明显
 *        大于门槛值（区间 [minValidBetAmount*FRONT_TIE_MULTIPLIER_MIN, minValidBetAmount*
 *        RANDOM_MULTIPLIER_MAX]），不同对之间互不相同，用来验证"不只是最后一名，所有有效投注
 *        相同的排名都受这条规则影响"——这个场景覆盖的是前面名次（比如 1~8 名附近），优先级比
 *        边界并列组低，剩余人数不够时会自动把对数降级。
 *     3) 纯随机组（pure-random）：剩余人数，有效投注在 [minValidBetAmount, minValidBetAmount*
 *        RANDOM_MULTIPLIER_MAX] 区间内随机分布、各不相同（按 RANDOM_STEP 取整），用来验证"没有
 *        同额时排名和原来一致"这条规则。
 *   TIE_COUNT 默认 = maxRank + 2（比如 maxRank=10 时默认 12 人），确保边界并列组里必然有一部分
 *   能进前 maxRank、一部分被挤出，形成真实的边界竞争。
 *
 *   有效投注 ≈ 下注本金 × 0.98（经验系数，来自历史验证，非后端精确值）。为避免"卡在门槛线以
 *   下"，反推下注本金时按更保守的 BET_SAFE_RATIO=0.95 计算，再向上取整，确保换算后的真实有效
 *   投注一定 ≥ 目标值。
 *
 * 执行节奏（12-30 第三轮反馈改为"集中投注"，不再是逐人充值下注交替）：
 *   第一阶段【批量充值】：所有会员依次充值（每人间隔 RECHARGE_GAP_SEC，很短，只是防止接口被
 *   打太快，不是业务节奏），充完后统一等待 RECHARGE_SETTLE_SEC 秒让全部充值到账。
 *   第二阶段【集中依次下注】：充值全部确认到账后，才开始下注，每人间隔压到 GAP_SEC（默认
 *   3 秒，很短），让 20 笔下注在很短的时间窗口内密集发生——这是本次要验证的真实场景（线上
 *   用户不会乖乖按 90 秒节奏轮流下注，而是集中在一小段时间内涌入）。
 *
 *   游戏选择（12-30 第四轮反馈修复：原先 betFixedAt 对所有人都按 getCapableGames 固定顺序
 *   遍历候选，不随机、不分组区别对待，实战验证发现前几个候选当时普遍投不进去，导致 20 人
 *   全部收敛到同一个候选游戏(TrxWinGo_5M)上——不只是 boundary-tie(这组本就该同游戏验证
 *   "结算时间也相同")，连 front-tie(金额相同、理应验证"结算时间早晚排序"的分组)也被意外
 *   卷入同一期，导致规则①(按结算时间早晚排序)在第一轮数据里从未被真正独立验证到，只验证
 *   了规则②(ID倒序兜底)。现按分组区别对待）：
 *     - boundary-tie：固定用 CORE_GAME_CODE(TrxWinGo_5M)，故意让这组同游戏同期，制造
 *       "有效投注相同、结算时间也相同"的场景，这是验证规则②按ID倒序兜底的核心场景，不变。
 *     - front-tie-N：组内 2 人在 assignBetPlan 阶段就显式分配 2 个不同的游戏(从
 *       capableGames 打乱后各取1个)，保证"金额相同、游戏不同→结算时间自然分散"，才能真正
 *       验证规则①(谁结算早谁排前)，而不是退化成规则②。
 *     - pure-random：候选游戏打乱顺序遍历(不强制互斥)，降低意外全员撞到同一游戏的概率。
 *   betFixedAt 支持 forcedGameCode 参数：传入时优先尝试该游戏，失败再降级到打乱后的其余
 *   候选，不会因为这一个候选暂时投不进去(如"The current period is settled")就直接判定
 *   下注失败。
 *
 * 跑法（PowerShell，租户 3004）：
 *   k6 run -e TENANT_ID=3004 seedTiebreakMembers.js
 *
 * 可调参数（-e 传，不传用默认值）：
 *   OLD_COUNT=5                     要拉几个老会员
 *   NEW_COUNT=15                    要新注册几个会员
 *   TIE_COUNT=                      边界并列组人数（留空 = 自动按 maxRank+2 计算，本次测试重点，优先级最高）
 *   FRONT_TIE_PAIRS=2               前部并列组对数（每对2人），剩余人数不够时自动降级
 *   FRONT_TIE_MULTIPLIER_MIN=2      前部并列组随机范围下限倍数（相对minValidBetAmount，确保明显大于边界组）
 *   RANDOM_MULTIPLIER_MAX=10        随机范围相对于 minValidBetAmount 的倍数上限（纯随机组+前部并列组共用上限）
 *   RANDOM_STEP=50                  随机金额取整步长
 *   BET_UNIT=100                    下注接口的单注基础金额（amount），本金 = amount * betMultiple
 *   BET_SAFE_RATIO=0.95             反推下注本金时用的保守换算系数（故意比真实系数小，留安全余量）
 *   EST_VALID_BET_RATIO=0.98        预估"预计有效投注"展示值用的系数（仅用于打印预计榜单，不影响下注）
 *   RECHARGE_AMOUNT=2000            每人充值金额下限（若按本金算出来的需求更高会自动调大）
 *   RECHARGE_GAP_SEC=0.5            第一阶段批量充值时，每人之间的节流间隔（秒），纯粹防接口限流用
 *   RECHARGE_SETTLE_SEC=5           批量充值全部做完后，统一等待到账的秒数，再进入下注阶段
 *   GAP_SEC=3                       第二阶段集中下注时，每人之间错开的秒数（本次改为"几秒"级别，制造"集中投注"场景）
 *   FIXED_PWD=qwer1234              新会员密码 / 老会员改密码后用的密码
 *
 * 重要：这是"单VU单迭代、顺序执行"脚本，不是压测，不要加并发。20人分两阶段，大约
 * 20*RECHARGE_GAP_SEC + RECHARGE_SETTLE_SEC + 20*GAP_SEC + 注册耗时，默认参数下约 1~2 分钟
 * （比旧版 GAP_SEC=90 的 35~40 分钟快得多，这是本次改造的直接目的之一）。
 *
 * 跑完后控制台会打印一份「预计榜单」：按本脚本自己生成的目标有效投注 + 下注完成时间，在本地
 * 模拟一次业务排序规则（有效投注降序 → 结算时间升序 → 会员ID字符串倒序），截取前 maxRank 名，
 * 方便你实时去后台查 GetUserRankRealTimeList 时直接对照名次是否一致。脚本结尾也会自己查一次
 * 实时榜并逐条标出"预计rank vs 真实rank 是否一致"。
 * **重要提醒（集中投注场景下尤其要注意）**：「预计有效投注」是按 EST_VALID_BET_RATIO 估算的
 * 展示值，不是真实值；「预计rank」是用脚本本地的"下注完成时刻"(betAt)模拟"结算时间"算出来的，
 * 如果这批人真的落进了同一期彩票、且后台 calcTime 是按期赋值，那预计rank 和真实rank 对不上是
 * 正常现象（说明 calcTime 按期赋值，不是脚本或后台的 bug），要看的是"预计落榜 vs 真实上榜"这类
 * 结构性差异，不要纠结具体名次数字。
 *
 * 跑完后把控制台完整输出保存一份（比如 `k6 run ... *>&1 | Tee-Object seed-log.txt`），
 * 里面有「20人完整清单」(含userId/account/分组/目标有效投注/下注时间) + 「预计榜单」，供人工
 * 核对用；本脚本本身不落地文件（k6沙箱限制），落地文件的是同目录 snapshotRealTimeRank.js。
 */

import { sleep, check } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { sendRequest, sendQueryRequest } from '../../../common/request.js';
import { registerAccountsForTenant } from '../../../../../services/registerService.js';
import { manualRecharge } from '../../../recharge/manualRecharge.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { loginWithPassword } from '../../../recharge/rechargeLevel.service.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { betWingo } from '../../../runbet/bet.js';
import { isBet } from '../../../runbet/issueNumber.js';
import { getCapableGames } from '../../../runbet/gameCapability.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'TiebreakSeed';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const OLD_COUNT = parseInt(__ENV.OLD_COUNT || '5', 10);
const NEW_COUNT = parseInt(__ENV.NEW_COUNT || '15', 10);
const TIE_COUNT_RAW = __ENV.TIE_COUNT || '';
const FRONT_TIE_PAIRS_RAW = __ENV.FRONT_TIE_PAIRS || '';
const FRONT_TIE_MULTIPLIER_MIN = parseFloat(__ENV.FRONT_TIE_MULTIPLIER_MIN || '2');
const RANDOM_MULTIPLIER_MAX = parseFloat(__ENV.RANDOM_MULTIPLIER_MAX || '10');
const RANDOM_STEP = parseInt(__ENV.RANDOM_STEP || '50', 10);
const BET_UNIT = parseInt(__ENV.BET_UNIT || '100', 10);
const BET_SAFE_RATIO = parseFloat(__ENV.BET_SAFE_RATIO || '0.95');
const EST_VALID_BET_RATIO = parseFloat(__ENV.EST_VALID_BET_RATIO || '0.98');
const RECHARGE_AMOUNT_BASE = parseInt(__ENV.RECHARGE_AMOUNT || '2000', 10);
const RECHARGE_GAP_SEC = parseFloat(__ENV.RECHARGE_GAP_SEC || '0.5');
const RECHARGE_SETTLE_SEC = parseInt(__ENV.RECHARGE_SETTLE_SEC || '5', 10);
const GAP_SEC = parseFloat(__ENV.GAP_SEC || '3');
const FIXED_PWD = __ENV.FIXED_PWD || 'qwer1234';

// 12-30 修复：之前 betFixedAt 对所有人都按 getCapableGames 固定顺序遍历候选游戏（不随机、
// 不区分分组），实战验证发现前几个候选在当时普遍投不进去，导致 20 人全部收敛到同一个候选
// 游戏（TrxWinGo_5M）上——不只是 boundary-tie（这组本就该同游戏验证"结算时间也相同"），
// 连 front-tie 这种"金额相同、理应用不同游戏验证结算时间早晚排序"的分组也被卷入同一期，
// 导致规则①(按结算时间早晚排序)在第一轮数据里从未被真正独立验证到，只验证了规则②(ID倒序)。
// 现在按分组区别对待：boundary-tie 固定用 CORE_GAME_CODE（保留验证规则②的场景）；
// front-tie-N 组内 2 人显式分配 2 个不同的游戏（保证金额相同但结算时间自然分散，才能验证
// 规则①）；pure-random 走打乱后的随机遍历（降低意外撞到同一游戏的概率）。
const CORE_GAME_CODE = 'TrxWinGo_5M';

/** 查日榜（rankType=1）配置，拿 minValidBetAmount + maxRank；查不到返回 null */
function fetchRankConfig(adminToken) {
    const api = '/api/Rank/GetUserRankConfigList';
    try {
        const r = sendQueryRequest({}, api, TAG, false, adminToken, true);
        if (!r) {
            console.error(`[${TAG}] 查询排行榜配置失败: 响应为空`);
            return null;
        }
        // sendQueryRequest 请求成功时会自动解包返回 data 本体（没有 msgCode 字段），
        // 只有失败时才返回带 msgCode 的整个响应体（见 testCommonRequest 的返回优先级逻辑）
        let list;
        if (r.msgCode !== undefined) {
            if (r.msgCode !== 0) {
                console.error(`[${TAG}] 查询排行榜配置失败: ${r.msg || JSON.stringify(r)}`);
                return null;
            }
            list = (r.data && r.data.userRankConfigList) || r.userRankConfigList;
        } else {
            list = r.userRankConfigList;
        }
        if (!list || !Array.isArray(list) || list.length === 0) {
            console.error(`[${TAG}] userRankConfigList 为空`);
            return null;
        }
        const dayConfigs = list.filter((c) => Number(c.rankType) === 1);
        if (dayConfigs.length === 0) {
            console.error(`[${TAG}] 没有 rankType=1（日榜）的配置`);
            return null;
        }
        const now = Date.now();
        const withTime = dayConfigs.map((c) => ({
            c,
            t: c.effectiveDate ? new Date(String(c.effectiveDate).replace(' ', 'T')).getTime() : 0,
        }));
        const eligible = withTime.filter((x) => !isNaN(x.t) && x.t <= now);
        const picked = (eligible.length > 0 ? eligible : withTime).sort((a, b) => b.t - a.t)[0].c;
        const minValidBetAmount = Number(picked.minValidBetAmount);
        const maxRank = Number(picked.maxRank);
        if (!minValidBetAmount || !maxRank) {
            console.error(`[${TAG}] 日榜配置字段异常: ${JSON.stringify(picked)}`);
            return null;
        }
        console.log(`[${TAG}] ✅ 查到日榜配置 id=${picked.id} minValidBetAmount=${minValidBetAmount} maxRank=${maxRank} effectiveDate=${picked.effectiveDate}`);
        return { minValidBetAmount, maxRank };
    } catch (e) {
        console.error(`[${TAG}] 查询排行榜配置异常: ${e}`);
        return null;
    }
}

/** 拉 N 个真实老会员（userId+account），统一改密码，方便后面用已知密码登录前台 */
function pickOldMembers(adminToken, count) {
    const r = sendRequest(
        { userType: [0], pageNo: 1, pageSize: count, orderBy: 'Desc' },
        '/api/Users/GetPageList', TAG, false, adminToken, true
    );
    // /api/Users/GetPageList 经 sendRequest 的响应结构不完全统一：成功时常见直接返回
    // 解包后的 { list, totalCount }（没有 msgCode 字段），失败时才返回带 msgCode 的
    // 完整响应体；照抄 oldMemberFisher.js 的 listOf() 兼容两种形态，不能用 r.msgCode
    // 判断（对成功响应会永远误判为失败）。
    const rawList = (r && r.list && Array.isArray(r.list)) ? r.list
        : (r && r.data && Array.isArray(r.data.list)) ? r.data.list
        : null;
    if (!r || !rawList || rawList.length === 0) {
        console.error(`[${TAG}] 拉老会员失败: ${JSON.stringify(r)}`);
        return [];
    }
    const list = rawList.slice(0, count);
    console.log(`[${TAG}] 拉到 ${list.length} 个老会员（要求 ${count} 个）`);

    const members = [];
    for (const u of list) {
        const pwdResult = sendRequest({ userId: u.userId, password: FIXED_PWD }, '/api/Users/UpdatePassword', TAG, false, adminToken, true);
        const ok = pwdResult && pwdResult.msgCode === 0;
        check(pwdResult, { [`[${TAG}] 老会员 ${u.userId} 改密码应成功`]: () => ok });
        if (!ok) {
            console.error(`[${TAG}] userId=${u.userId} 改密码失败: ${JSON.stringify(pwdResult)}，跳过该会员`);
            continue;
        }
        sleep(0.3);
        members.push({ userId: u.userId, account: u.account, type: 'old' });
    }
    return members;
}

/** 新注册 N 个会员，registerAccountsForTenant 返回的账号自带登录 token，不用再单独登录 */
function registerNewMembers(count) {
    const accounts = registerAccountsForTenant(TENANT_ID, 'phone', count, FIXED_PWD);
    const members = [];
    for (const acc of accounts) {
        const info = getFrontUserInfo(acc.token);
        if (!info || !info.userId) {
            console.error(`[${TAG}] 新会员 ${acc.username} 查不到 userId，跳过`);
            continue;
        }
        members.push({ userId: info.userId, account: acc.username, token: acc.token, type: 'new' });
    }
    return members;
}

/** 在 [minValidBetAmount*multiplierMin, minValidBetAmount*multiplierMax] 区间按 step 取整随机取一个值，和 usedTargets 里已有的尽量不重复 */
function pickRandomTarget(minValidBetAmount, multiplierMin, multiplierMax, step, usedTargets) {
    const lo = minValidBetAmount * multiplierMin;
    const hiSteps = Math.max(0, Math.round((minValidBetAmount * multiplierMax - lo) / step));
    let target;
    let tries = 0;
    do {
        const r = Math.floor(Math.random() * (hiSteps + 1));
        target = Math.round(lo + r * step);
        tries++;
    } while (usedTargets.has(target) && tries < 20);
    usedTargets.add(target);
    return target;
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * 给每个会员分配分组（边界并列组/前部并列组/纯随机组）+ 目标有效投注 + 反推出的下注参数
 * (amount/betMultiple)，就地修改 members 数组（每个元素新增 group/targetValidBetAmount/
 * amount/betMultiple/principal/estValidBetAmount 字段）。
 * 人数分配优先级：边界并列组(本次测试重点) > 前部并列组 > 纯随机组。
 */
function assignBetPlan(members, minValidBetAmount, maxRank, capableGames) {
    const total = members.length;
    let tieCount = parseInt(TIE_COUNT_RAW, 10);
    if (!tieCount || tieCount <= 0) {
        tieCount = Math.min(total, maxRank + 2);
    }
    tieCount = Math.min(tieCount, total);
    const remaining = total - tieCount;

    let frontTiePairs = parseInt(FRONT_TIE_PAIRS_RAW, 10);
    if (isNaN(frontTiePairs) || frontTiePairs < 0) frontTiePairs = 2;
    const maxPairsAllowed = Math.floor(remaining / 2);
    if (frontTiePairs > maxPairsAllowed) {
        console.log(`[${TAG}] 剩余人数(${remaining})不足以安排 ${frontTiePairs} 对前部并列组，自动降级为 ${maxPairsAllowed} 对（边界并列组是本次测试重点，优先级更高，已优先保证）`);
        frontTiePairs = maxPairsAllowed;
    }
    const frontTieCount = frontTiePairs * 2;
    const pureRandomCount = remaining - frontTieCount;

    console.log(`[${TAG}] 分组方案：总人数=${total}`);
    console.log(`[${TAG}]   边界并列组(boundary-tie，本次测试重点)=${tieCount}人，有效投注固定=${minValidBetAmount}`);
    console.log(`[${TAG}]   前部并列组(front-tie)=${frontTieCount}人/${frontTiePairs}对，每对2人有效投注相同(区间[${minValidBetAmount * FRONT_TIE_MULTIPLIER_MIN}, ${minValidBetAmount * RANDOM_MULTIPLIER_MAX}]随机)，不同对之间互不相同`);
    console.log(`[${TAG}]   纯随机组(pure-random)=${pureRandomCount}人，有效投注各不相同(区间[${minValidBetAmount}, ${minValidBetAmount * RANDOM_MULTIPLIER_MAX}]随机)`);

    const usedTargets = new Set();
    const plans = [];

    // 1) 纯随机组：有效投注各不相同；游戏也走打乱后的随机遍历（不强制互斥，但降低
    // 意外全员撞到同一候选游戏的概率——该组本意就是完全独立随机，不该人为雷同）
    for (let i = 0; i < pureRandomCount; i++) {
        const target = pickRandomTarget(minValidBetAmount, 1, RANDOM_MULTIPLIER_MAX, RANDOM_STEP, usedTargets);
        plans.push({ group: 'pure-random', targetValidBetAmount: target, forcedGameCode: null });
    }

    // 2) 前部并列组：每对2人有效投注相同，区间下限明显高于门槛值，对与对之间互不相同。
    // 关键修复点：组内2人必须显式分配2个不同的游戏，否则"金额相同"这个场景会因为
    // 全员同游戏同期而意外退化成只能验证规则②(ID倒序)，验证不到规则①(结算时间早晚排序)。
    for (let p = 0; p < frontTiePairs; p++) {
        const target = pickRandomTarget(minValidBetAmount, FRONT_TIE_MULTIPLIER_MIN, RANDOM_MULTIPLIER_MAX, RANDOM_STEP, usedTargets);
        const groupLabel = `front-tie-${p + 1}`;
        const pairGames = shuffle(capableGames).slice(0, 2);
        const gameA = pairGames[0] || null;
        const gameB = pairGames[1] || gameA; // capableGames 不足2个的极端兜底，退化成和gameA一样(走随机遍历)
        plans.push({ group: groupLabel, targetValidBetAmount: target, forcedGameCode: gameA });
        plans.push({ group: groupLabel, targetValidBetAmount: target, forcedGameCode: gameB });
    }

    // 3) 边界并列组：固定等于门槛值 + 固定同一个游戏(CORE_GAME_CODE)，本次测试重点，
    // 就是要故意制造"有效投注相同、结算时间也相同"的场景，验证规则②按ID倒序兜底。
    for (let i = 0; i < tieCount; i++) {
        plans.push({ group: 'boundary-tie', targetValidBetAmount: minValidBetAmount, forcedGameCode: CORE_GAME_CODE });
    }

    // 反推下注参数：principal = ceil(target / BET_SAFE_RATIO)，amount 固定，betMultiple 向上取整，
    // 保证换算后真实有效投注一定 >= 目标值（不会卡在门槛线以下）
    for (const p of plans) {
        const principal = Math.ceil(p.targetValidBetAmount / BET_SAFE_RATIO);
        const betMultiple = Math.max(1, Math.ceil(principal / BET_UNIT));
        const actualPrincipal = BET_UNIT * betMultiple;
        p.amount = BET_UNIT;
        p.betMultiple = betMultiple;
        p.principal = actualPrincipal;
        p.estValidBetAmount = Math.round(actualPrincipal * EST_VALID_BET_RATIO * 100) / 100;
    }

    for (let i = 0; i < members.length; i++) {
        Object.assign(members[i], plans[i]);
    }
    return members;
}

/**
 * 按给定 amount/betMultiple 下注（照 inviteWheelRetention.day.js 的 betFixed 写法），返回实际下注完成时刻
 * @param {string|null} forcedGameCode - 若非空，优先尝试这个游戏；失败再降级到其余候选(打乱顺序)，
 *   不会因为这一个候选暂时投不进去就直接判定下注失败。传 null/undefined 则所有候选打乱顺序遍历。
 */
function betFixedAt(token, amount, betMultiple, forcedGameCode) {
    const allGames = getCapableGames(TENANT_ID, ['WinGo_5M', 'WinGo_30S', 'TrxWinGo_10M']);
    const shuffledRest = shuffle(allGames.filter((g) => g !== forcedGameCode));
    const games = forcedGameCode ? [forcedGameCode, ...shuffledRest] : shuffledRest;
    const contents = ['BigSmall_Big', 'BigSmall_Small', 'Color_Green', 'Color_Red'];
    for (const gameCode of games) {
        const tokenInfo = getBetToken(token, gameCode);
        if (!tokenInfo || !tokenInfo.token) continue;
        const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
        if (!betInfo || !betInfo.canBet) continue;
        const betContent = contents[Math.floor(Math.random() * contents.length)];
        const r = betWingo(gameCode, amount, betMultiple, betContent, betInfo.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
        if (r && r.code === 0 && r.msgCode === 0 && r.msg === 'Succeed') {
            return { ok: true, gameCode, issueNumber: betInfo.issueNumber, betAt: Date.now() };
        }
    }
    return { ok: false };
}

/**
 * 本地模拟一次业务排序规则：预估有效投注降序 → betAt(结算时间)升序 → 会员ID字符串倒序，
 * 给每人标出预计排名，并标注是否能进前 maxRank
 */
function buildExpectedRanking(results, maxRank) {
    const okResults = results.filter((r) => r.betOk);
    const sorted = okResults.slice().sort((a, b) => {
        if (b.estValidBetAmount !== a.estValidBetAmount) return b.estValidBetAmount - a.estValidBetAmount;
        if (a.betAt !== b.betAt) return a.betAt - b.betAt;
        return String(b.userId).localeCompare(String(a.userId));
    });
    return sorted.map((r, idx) => ({ ...r, expectedRank: idx + 1, onBoard: idx < maxRank }));
}

export default function () {
    console.log(`[${TAG}] ========== 开始造数：租户=${TENANT_ID} 老会员=${OLD_COUNT} 新会员=${NEW_COUNT} 间隔=${GAP_SEC}s ==========`);

    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) {
        console.error(`[${TAG}] ❌ 后台管理员登录失败，终止`);
        return;
    }
    console.log(`[${TAG}] ✅ 后台管理员登录成功`);

    const rankConfig = fetchRankConfig(adminToken);
    if (!rankConfig) {
        console.error(`[${TAG}] ❌ 查不到日榜配置(minValidBetAmount/maxRank)，终止`);
        return;
    }
    const { minValidBetAmount, maxRank } = rankConfig;

    const oldMembers = pickOldMembers(adminToken, OLD_COUNT);
    console.log(`[${TAG}] 老会员改密码完成：${oldMembers.length}/${OLD_COUNT}`);

    // 老会员用改好的密码走前台登录，拿 token
    for (const m of oldMembers) {
        const token = loginWithPassword(m.account, FIXED_PWD);
        if (!token) {
            console.error(`[${TAG}] 老会员 ${m.account}(userId=${m.userId}) 前台登录失败`);
            m.token = null;
        } else {
            m.token = token;
        }
        sleep(0.3);
    }

    const newMembers = registerNewMembers(NEW_COUNT);
    console.log(`[${TAG}] 新会员注册完成：${newMembers.length}/${NEW_COUNT}`);

    const allMembers = oldMembers.concat(newMembers).filter((m) => m.token);
    console.log(`[${TAG}] 最终参与造数的会员数: ${allMembers.length}（老${oldMembers.filter((m) => m.token).length} + 新${newMembers.filter((m) => m.token).length}）`);

    if (allMembers.length === 0) {
        console.error(`[${TAG}] ❌ 没有任何可用会员，终止`);
        return;
    }

    const capableGames = getCapableGames(TENANT_ID, ['WinGo_5M', 'WinGo_30S', 'TrxWinGo_10M']);
    console.log(`[${TAG}] 真实可投游戏列表(${capableGames.length}个): ${capableGames.join(', ')}`);
    assignBetPlan(allMembers, minValidBetAmount, maxRank, capableGames);

    console.log(`[${TAG}] ---------- 造数计划明细（分组+目标有效投注+反推出的下注本金）----------`);
    for (const m of allMembers) {
        console.log(`[${TAG}]   userId=${m.userId} account=${m.account} 分组=${m.group} 目标有效投注=${m.targetValidBetAmount} 本金=${m.principal}(=${m.amount}×${m.betMultiple}) 预估有效投注=${m.estValidBetAmount}`);
    }

    // ===== 第一阶段：批量充值（全部人充完、确认到账，再进入下注阶段）=====
    console.log(`[${TAG}] ========== 第一阶段：批量充值（${allMembers.length}人，每人间隔${RECHARGE_GAP_SEC}s）==========`);
    for (let i = 0; i < allMembers.length; i++) {
        const m = allMembers[i];
        const rechargeAmount = Math.max(RECHARGE_AMOUNT_BASE, Math.ceil(m.principal * 1.5));
        const rechargeResult = manualRecharge(adminToken, m.userId, rechargeAmount, 0, 'Tiebreak seed recharge', 3, true);
        // manualRecharge 内部已经统一封装成 { success: true/false, ... }，不会透出原始
        // msgCode/code 字段（见 manualRecharge.js），必须用 .success 判断，不能照抄别处
        // "判断msgCode"的写法——这是本函数自己的返回契约，和 sendRequest/sendQueryRequest
        // 的解包规则是两回事。
        const rechargeOk = !!(rechargeResult && rechargeResult.success);
        check(rechargeResult, { [`[${TAG}] userId=${m.userId} 充值应成功`]: () => rechargeOk });
        m.rechargeOk = rechargeOk;
        m.rechargeAmount = rechargeAmount;
        if (!rechargeOk) {
            console.error(`[${TAG}] ❌ [${i + 1}/${allMembers.length}] userId=${m.userId} 充值失败: ${JSON.stringify(rechargeResult)}`);
        } else {
            console.log(`[${TAG}] ✅ [${i + 1}/${allMembers.length}] userId=${m.userId} 充值成功 金额=${rechargeAmount}`);
        }
        if (i < allMembers.length - 1) sleep(RECHARGE_GAP_SEC);
    }
    console.log(`[${TAG}] 批量充值完成，等待 ${RECHARGE_SETTLE_SEC}s 让全部充值到账...`);
    sleep(RECHARGE_SETTLE_SEC);

    // ===== 第二阶段：集中依次下注（间隔压到 GAP_SEC 秒，模拟真实"集中投注"场景）=====
    console.log(`[${TAG}] ========== 第二阶段：集中依次下注（${allMembers.length}人，每人间隔${GAP_SEC}s）==========`);
    const results = [];
    for (let i = 0; i < allMembers.length; i++) {
        const m = allMembers[i];
        console.log(`[${TAG}] ---------- 第 ${i + 1}/${allMembers.length} 个：userId=${m.userId} account=${m.account} type=${m.type} 分组=${m.group} ----------`);

        if (!m.rechargeOk) {
            console.error(`[${TAG}] userId=${m.userId} 充值未成功，跳过下注`);
            results.push({ seq: i + 1, userId: m.userId, account: m.account, type: m.type, group: m.group, betOk: false, reason: 'recharge_failed' });
            if (i < allMembers.length - 1) sleep(GAP_SEC);
            continue;
        }

        const betResult = betFixedAt(m.token, m.amount, m.betMultiple, m.forcedGameCode);
        if (betResult.ok) {
            console.log(`[${TAG}] ✅ userId=${m.userId} 下注成功 本金=${m.principal} 分组=${m.group} 游戏=${betResult.gameCode} issue=${betResult.issueNumber || 'N/A'} betAt=${new Date(betResult.betAt).toISOString()}`);
            results.push({
                seq: i + 1, userId: m.userId, account: m.account, type: m.type, group: m.group,
                betOk: true, gameCode: betResult.gameCode, issueNumber: betResult.issueNumber,
                betAt: betResult.betAt, betAtIso: new Date(betResult.betAt).toISOString(),
                betAmount: m.principal, targetValidBetAmount: m.targetValidBetAmount, estValidBetAmount: m.estValidBetAmount,
            });
        } else {
            console.error(`[${TAG}] ❌ userId=${m.userId} 下注失败`);
            results.push({ seq: i + 1, userId: m.userId, account: m.account, type: m.type, group: m.group, betOk: false, reason: 'bet_failed' });
        }

        if (i < allMembers.length - 1) {
            sleep(GAP_SEC);
        }
    }

    // 集中投注的直接后果：如果这批人大概率落进了同一期（同一个 issueNumber），下面打印出来
    // 提醒一下，方便你对照后台 calcTime 是否也趋同（这正是本次要验证的点，见脚本头部注释）
    const issueCounts = {};
    for (const r of results) {
        if (r.betOk && r.issueNumber) issueCounts[r.issueNumber] = (issueCounts[r.issueNumber] || 0) + 1;
    }
    const issueEntries = Object.entries(issueCounts).sort((a, b) => b[1] - a[1]);
    if (issueEntries.length > 0) {
        console.log(`[${TAG}] 本次下注落入 ${issueEntries.length} 个不同期号，分布：${issueEntries.map(([issue, cnt]) => `${issue}×${cnt}人`).join('、')}`);
        if (issueEntries[0][1] >= allMembers.length * 0.5) {
            console.log(`[${TAG}] ⚠️ 超过一半的人落在同一期(${issueEntries[0][0]})，如果后台calcTime按期赋值，这批人的"结算时间"很可能相同，重点关注这批人最终是否按会员ID字符串倒序决出名次`);
        }
    }

    const okCount = results.filter((r) => r.betOk).length;
    console.log(`[${TAG}] ========== 造数完成：成功下注 ${okCount}/${allMembers.length} ==========`);

    const expectedRanking = buildExpectedRanking(results, maxRank);
    console.log(`[${TAG}] ========== 预计榜单（本地模拟排序，供实时核对，不是真实查询结果）==========`);
    console.log(`[${TAG}] 排序规则：预估有效投注降序 → 结算时间(betAt)升序 → 会员ID字符串倒序；只有前 ${maxRank} 名会上榜`);
    for (const r of expectedRanking) {
        const mark = r.onBoard ? `预计rank=${r.expectedRank}` : `预计落榜(第${r.expectedRank}名，超过maxRank=${maxRank})`;
        console.log(`[${TAG}]   ${mark} userId=${r.userId} account=${r.account} 分组=${r.group} 预估有效投注=${r.estValidBetAmount} betAt=${r.betAtIso}`);
    }

    console.log(`[${TAG}] ##TIEBREAK_SEED_RESULT##` + JSON.stringify({
        tenantId: TENANT_ID, minValidBetAmount, maxRank, gapSec: GAP_SEC, finishedAt: new Date().toISOString(),
        members: results, expectedRanking,
    }));

    // 顺手查一次当前实时榜，把这批人命中的记录打出来，并和预计榜单逐条对照（不是正式验证，正式验证走 snapshotRealTimeRank.js + verifyAuditAgainstSnapshot.js）。
    // 注意：这里只是"顺手"等了很短的时间，注单从提交到计入排行榜(validBetAmount/calcTime落库)
    // 需要该期彩票结算完成（WinGo_5M 等 5 分钟一期），这个等待时间不够长是正常的——如果下面
    // 查到 0 个命中或 totalCount 偏小，大概率是本次造数这一期（或刚好跨到下一期的那部分人）
    // 还没结算，不代表数据没造好，过几分钟（等到期号开奖）用下面手动命令再查一次即可。
    sleep(10);
    console.log(`[${TAG}] ---------- 顺手自检：查一次实时日榜，和预计榜单对照（命中0个大概率是还没结算，不是失败，过几分钟再查一次） ----------`);
    const rankR = tenantRequest('/api/Rank/GetUserRankRealTimeList', { rankType: 1, pageNo: 1, pageSize: 200, orderBy: 'Asc' }, { isDesk: false, tenantId: TENANT_ID, forceTenant: true, token: adminToken });
    if (rankR && rankR.msgCode === 0 && rankR.data && Array.isArray(rankR.data.list)) {
        const expectedByUserId = new Map(expectedRanking.map((r) => [String(r.userId), r]));
        const seededUserIds = new Set(results.filter((r) => r.betOk).map((r) => String(r.userId)));
        const hits = rankR.data.list.filter((item) => seededUserIds.has(String(item.userId)));
        console.log(`[${TAG}] 实时榜总人数(totalCount)=${rankR.data.totalCount}，本次造数的会员里命中榜单 ${hits.length}/${okCount} 个：`);
        if (hits.length === 0) {
            console.log(`[${TAG}] ⏳ 命中0个，大概率是这批人的注单还没结算（尤其是跨到下一期的那部分），不是脚本bug。等几分钟（到该期彩票开奖）后，用下面命令手动查一次：k6 run -e TENANT_ID=${TENANT_ID} snapshotRealTimeRank.js`);
        }
        hits.sort((a, b) => Number(a.rank) - Number(b.rank));
        for (const h of hits) {
            const exp = expectedByUserId.get(String(h.userId));
            const expDesc = exp ? `预计rank=${exp.expectedRank}${exp.onBoard ? '' : '(预计落榜!)'}` : '(不在预计名单里?)';
            const match = exp && exp.onBoard && Number(exp.expectedRank) === Number(h.rank) ? '✅一致' : '⚠️不一致，请核对';
            console.log(`[${TAG}]   真实rank=${h.rank} userId=${h.userId} validBetAmount=${h.validBetAmount} calcTime=${h.calcTime} | ${expDesc} ${match}`);
        }
    } else {
        console.error(`[${TAG}] 自检查询实时榜失败（不影响已造好的数据）: ${JSON.stringify(rankR)}`);
    }
}
