/**
 * 投注+后台核对确定性闭环（"路线B"）
 *
 * 需求来源：浏览器手动逐厂商逐游戏投注+后台核对太慢，用户要求把能确定性复用
 * 已验证接口的部分改成脚本自动跑。要核对的三层问题（用户原话）：
 *   1. 投注了，后台找不到数据
 *   2. 后台存在数据，但有些游戏不结算
 *   3. 更离谱的：未结算但已经派奖了
 *
 * ⚠️ 覆盖范围的硬限制（必须向使用者说明，不是本脚本的bug）：
 * 已验证可复用的投注三件套 getBetToken/getNowBetNumber/betWingo 内部硬编码走
 * ARLottery厂商（vendorCode:'ARLottery'，GetGameUrl固定gameId:10304），下注
 * 接口是 https://sit-lotteryh5.wmgametransit.com/api/Lottery/<prefix>Bet 这个
 * HTTP格式。NG(games.newgame.games)、ICG(test-client.zoogame.vip)、9G等第三
 * 方游戏引擎的真实投注协议完全未被逆向(很可能是WebSocket通信)，本脚本
 * **无法**覆盖这些厂商——那部分仍需继续用浏览器手动/半自动核对。
 * 本脚本只能确定性覆盖 ARLottery 厂商：WinGo/TrxWinGo/K3/D5/MotoRace/
 * LuckyWinGo 系列，且具体哪些游戏码在当前租户真能投，受 gameCapability.js
 * 缓存结果约束（缓存未命中时回退默认 ['WinGo_30S']，这是目前唯一在3004上
 * 真实验证过能走通"开游戏→拿期号→下注→结算"全链路的游戏）。
 *
 * 核对口径（参考 betVerifyInteractive.js 的已验证经验）：
 *   - GetBetRecordPageList 走的是查询副本/索引，有同步延迟，查一次没查到不能
 *     直接判异常，要按窗口重试几次再下结论（见下面 QUERY_RETRY/QUERY_INTERVAL_SEC）。
 *   - orderState===1 才是"已结算"；非1且winAmount>0是本脚本要重点标红的严重
 *     异常（未结算但派奖），非1且winAmount<=0在重试窗口耗尽前只算"待结算"。
 *   - 不信任未结算订单的winAmount字段本身是否"真的会发生"，只负责如实记录
 *     接口返回了什么，异常与否由"orderState vs winAmount是否>0"的组合决定。
 *
 * 用法：
 *   k6p -e TENANT_ID=3004 -e ACCOUNT=171228 betRoundTripVerify.js -q
 *   k6p -e TENANT_ID=3004 -e GAMES=WinGo_30S,TrxWinGo_1M -e ROUNDS=3 betRoundTripVerify.js -q
 *   k6p -e TENANT_ID=3004 -e RECHARGE=5000 betRoundTripVerify.js -q   # 不传ACCOUNT=新注册
 *
 * 参数：
 *   TENANT_ID            租户(默认3004)
 *   ACCOUNT / PASSWORD    复用已有账号(不传则新注册)；PASSWORD默认 qwer1234
 *   RECHARGE              新注册时的充值金额(默认5000，复用已有余额账号时可传0跳过)
 *   GAMES                 只测这几个游戏码(逗号分隔)；不传=按 gameCapability 缓存取该
 *                          租户已知能投的游戏，缓存未命中则回退 ['WinGo_30S']
 *   AMOUNT                每注金额(默认100)
 *   ROUNDS                每个游戏投几笔(默认1，对应用户"一个游戏只投一笔"的需求；
 *                          传大于1可以多笔观察同一游戏的结算稳定性)
 *   SETTLE_WAIT_SEC        每笔投注后，第一次回查后台前先等多久(默认65秒，覆盖
 *                          WinGo_30S这种30秒一期+几秒出结果延迟的常见周期)
 *   QUERY_RETRY            首次查不到/未结算时最多重试几次(默认3)
 *   QUERY_INTERVAL_SEC     每次重试间隔(默认20秒)
 */

import { sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../config/envconfig.js';
import { generateRandomPhone } from '../../utils/accountGenerator.js';
import { phoneRegister } from '../login/register.test.js';
import { loginByPasswordRetry } from '../common/auth.js';
import { getFrontUserInfo } from '../user/userManagement.js';
import { hybridRecharge } from '../recharge/rechargeService.js';
import { getBetToken } from './betToken.js';
import { getNowBetNumber } from './issueNumber.js';
import { betWingo } from './bet.js';
import { getCapableGames } from './gameCapability.js';

const TAG = 'BetRoundTripVerify';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const PASSWORD = __ENV.PASSWORD || 'qwer1234';
const ACCOUNT = __ENV.ACCOUNT || '';
const RECHARGE = parseInt(__ENV.RECHARGE || '5000', 10);
const AMOUNT = parseInt(__ENV.AMOUNT || '100', 10);
const ROUNDS = parseInt(__ENV.ROUNDS || '1', 10);
const SETTLE_WAIT_SEC = parseInt(__ENV.SETTLE_WAIT_SEC || '65', 10);
const QUERY_RETRY = parseInt(__ENV.QUERY_RETRY || '3', 10);
const QUERY_INTERVAL_SEC = parseInt(__ENV.QUERY_INTERVAL_SEC || '20', 10);
const ISSUE_MIN_MS = parseInt(__ENV.ISSUE_MIN_MS || '6000', 10);

const GAMES_ARG = (__ENV.GAMES || '').split(',').map((s) => s.trim()).filter(Boolean);

export const options = {
    setupTimeout: '5m',
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '40m' } }
};

/** 按游戏族取真实存在过的投注内容格式（跟 gameBetProbe.js 保持一致） */
function contentFor(gameCode) {
    const p = gameCode.split('_')[0];
    if (p === 'K3') return 'NumSame3_111';
    if (p === 'D5') return 'FirstNum_0';
    if (p === 'MotoRace') return 'FirstNum_3';
    return 'BigSmall_Big'; // WinGo / TrxWinGo / LuckyWinGo
}

/** 取可投注期号，剩余时间不足则等待重试，最多4次（跟 gameBetProbe.js 一致） */
function fetchIssue(gameToken, gameCode, gameBaseUrl) {
    for (let i = 0; i < 4; i++) {
        const info = getNowBetNumber(gameToken, gameCode, gameBaseUrl);
        if (!info) return { ok: false, reason: '取期号失败(接口无数据)' };
        const left = info.endTime - Date.now();
        if (left >= ISSUE_MIN_MS) return { ok: true, issueNumber: info.issueNumber, leftMs: left };
        sleep(Math.min(10, Math.ceil(left / 1000) + 2));
    }
    return { ok: false, reason: `连续4次剩余时间都不足 ${ISSUE_MIN_MS}ms` };
}

/**
 * 回查后台某时间窗口内该游戏code的全部注单(不加orderState过滤，拿到全部状态，
 * 由调用方自己判断)。查询接口有同步延迟，一次没查到不代表真的不存在。
 */
function queryBackendOrders(adminToken, userId, gameCode, beginTimeUnix, endTimeUnix) {
    const br = tenantRequest('/api/ThirdGame/GetBetRecordPageList', {
        categoryType: 3, queryTimeType: 'BetTime', userId,
        beginTimeUnix, endTimeUnix, pageNo: 1, pageSize: 50, orderBy: 'Desc', sortField: 'BetTime'
    }, { token: adminToken, isDesk: false, forceTenant: true });
    const list = (br && br.data && br.data.list) || [];
    // 2026-11-25实测确认(limboEndToEndVerify.js)：beginTimeUnix/endTimeUnix不严格
    // 生效，接口会把该userId更早的历史订单也混进来——只靠gameCode过滤不够，复用
    // 账号(非全新注册)时会把历史同游戏记录误判成"这次新增"，必须按betTime二次筛。
    return list.filter((it) => it.gameCode === gameCode && Number(it.betTime) >= beginTimeUnix);
}

/**
 * 核对单笔投注：存在性→结算状态→派奖异常，三层按顺序判断。
 * 查不到/未结算时会按 QUERY_RETRY/QUERY_INTERVAL_SEC 重试，不是查一次就下结论。
 */
function verifyOneBet(adminToken, userId, gameCode, betAt) {
    const windowBegin = betAt - 10000; // 提前10秒留余量，避免betAt本身的时钟误差漏查
    let lastOrders = [];
    for (let attempt = 0; attempt <= QUERY_RETRY; attempt++) {
        const orders = queryBackendOrders(adminToken, userId, gameCode, windowBegin, Date.now());
        lastOrders = orders;
        if (orders.length === 0) {
            if (attempt < QUERY_RETRY) { sleep(QUERY_INTERVAL_SEC); continue; }
            return { exists: false, settled: false, abnormal: true, tag: '❌后台无记录', orders: [] };
        }
        const settled = orders.filter((o) => Number(o.orderState) === 1);
        const unsettledWithWin = orders.filter((o) => Number(o.orderState) !== 1 && parseFloat(o.winAmount || 0) > 0);
        if (unsettledWithWin.length > 0) {
            // 最严重异常：不管还有没有重试次数，立刻判定，不用再等——这个状态不会
            // 因为"再等一会"而变得更正常，继续等只是延迟发现问题。
            return { exists: true, settled: false, abnormal: true, tag: '🔴未结算但已派奖', orders };
        }
        if (settled.length > 0) {
            return { exists: true, settled: true, abnormal: false, tag: '✅已结算', orders };
        }
        // 存在但还没结算：按重试次数再等一下，可能只是结算延迟
        if (attempt < QUERY_RETRY) { sleep(QUERY_INTERVAL_SEC); continue; }
        return { exists: true, settled: false, abnormal: true, tag: '⚠️重试耗尽仍未结算', orders };
    }
    return { exists: lastOrders.length > 0, settled: false, abnormal: true, tag: '⚠️未知', orders: lastOrders };
}

export function setup() {
    const env = getEnvByTenantId(TENANT_ID) || ENV_CONFIG;
    if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, env);
    console.log(`[${TAG}] ===== 租户 ${TENANT_ID} 投注+后台核对闭环(仅ARLottery厂商) =====`);

    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) throw new Error(`[${TAG}] 租户 ${TENANT_ID} 管理员登录失败`);

    // setup 有 60 秒硬上限，商品模式充值按固定面额拆单很容易超时(参考
    // gameBetProbe.js的教训)——这里 setup 只负责账号准备，充值挪到 default 里做。
    let account = ACCOUNT;
    let token = null;
    if (!account) {
        const countryCode = __ENV.COUNTRY_CODE || env.COUNTRY_CODE || '91';
        account = generateRandomPhone(countryCode);
        const r = phoneRegister(account, { token: adminToken }, PASSWORD);
        if (!r || !r.data || !r.data.token) throw new Error(`[${TAG}] 注册失败: ${account}`);
        token = r.data.token;
        console.log(`[${TAG}] ✅ 新注册账号 ${account}`);
    } else {
        token = loginByPasswordRetry(account, PASSWORD);
        if (!token) throw new Error(`[${TAG}] 登录失败: ${account}`);
        console.log(`[${TAG}] ✅ 复用已有账号 ${account}`);
    }

    const info = getFrontUserInfo(token);
    const userId = info && info.userId;
    if (!userId) throw new Error(`[${TAG}] 拿不到 userId: ${account}`);
    console.log(`[${TAG}] userId=${userId}`);

    const games = GAMES_ARG.length ? GAMES_ARG : getCapableGames(TENANT_ID, ['WinGo_30S']);
    console.log(`[${TAG}] 本次测试游戏: ${games.join(', ')}  每游戏${ROUNDS}笔  每注${AMOUNT}`);

    return { adminToken, account, userId, games };
}

export default function (data) {
    const { adminToken, account, userId, games } = data;

    if (RECHARGE > 0) {
        const token0 = loginByPasswordRetry(account, PASSWORD);
        const rr = hybridRecharge({ userToken: token0, adminToken, userId, amount: RECHARGE, frontendFirst: true, remark: TAG });
        if (!rr || !rr.success) throw new Error(`[${TAG}] 充值失败: ${JSON.stringify(rr)}`);
        console.log(`[${TAG}] ✅ 充值成功 ${rr.amount}`);
        sleep(5);
    }

    const results = [];

    for (const gameCode of games) {
        for (let r = 1; r <= ROUNDS; r++) {
            console.log(`\n[${TAG}] ========== ${gameCode} 第${r}/${ROUNDS}笔 ==========`);
            const row = { gameCode, round: r, step: '', ok: false, detail: '', verify: null };

            const token = loginByPasswordRetry(account, PASSWORD);
            if (!token) { row.step = '登录'; row.detail = '重登失败'; results.push(row); continue; }

            const tokenInfo = getBetToken(token, gameCode);
            if (!tokenInfo || !tokenInfo.token) {
                row.step = '开游戏'; row.detail = 'GetGameUrl/token链失败(该游戏对本租户不可用)';
                results.push(row); continue;
            }

            const issue = fetchIssue(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
            if (!issue.ok) { row.step = '期号'; row.detail = issue.reason; results.push(row); continue; }

            const betAt = Date.now();
            const content = contentFor(gameCode);
            const betResp = betWingo(gameCode, AMOUNT, 1, content, issue.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
            if (!(betResp && betResp.code === 0 && betResp.msgCode === 0)) {
                row.step = '下注';
                row.detail = `内容=${content} 失败: ${betResp ? 'code=' + betResp.code + ' msgCode=' + betResp.msgCode + ' msg=' + betResp.msg : '无响应'}`;
                results.push(row); continue;
            }
            row.step = '下注';
            row.ok = true;
            row.detail = `期号=${issue.issueNumber} 内容=${content} 金额=${AMOUNT}`;

            console.log(`[${TAG}] 投注成功，等待${SETTLE_WAIT_SEC}秒后回查后台...`);
            sleep(SETTLE_WAIT_SEC);

            const v = verifyOneBet(adminToken, userId, gameCode, betAt);
            row.verify = v;
            const orderDetail = v.orders.length ? v.orders.map((o) => `单号${o.orderNo} 投${o.betAmount} 派${o.winAmount} 状态${o.orderState}`).join(' | ') : '(无记录)';
            console.log(`[${TAG}] ${v.tag}  ${orderDetail}`);

            results.push(row);
        }
    }

    console.log(`\n[${TAG}] ================= 汇总 租户 ${TENANT_ID} 账号 ${account} (userId=${userId}) =================`);
    let abnormalCount = 0;
    results.forEach((r) => {
        if (!r.ok) {
            console.log(`[${TAG}] ❌投注失败  ${r.gameCode} 第${r.round}笔  [${r.step}] ${r.detail}`);
            abnormalCount++;
            return;
        }
        const v = r.verify;
        if (v && v.abnormal) abnormalCount++;
        console.log(`[${TAG}] ${v ? v.tag : '未核对'}  ${r.gameCode} 第${r.round}笔  ${r.detail}`);
    });
    console.log(`\n[${TAG}] 共${results.length}笔，异常/失败 ${abnormalCount} 笔，正常 ${results.length - abnormalCount} 笔`);

    if (abnormalCount > 0) {
        console.log(`\n[${TAG}] ===== 异常明细 =====`);
        results.forEach((r) => {
            if (!r.ok) { console.log(`[${TAG}] ❌投注失败  ${r.gameCode}第${r.round}笔  ${r.detail}`); return; }
            if (r.verify && r.verify.abnormal) {
                const detail = r.verify.orders.length
                    ? r.verify.orders.map((o) => `单号${o.orderNo} 投${o.betAmount} 派${o.winAmount} orderState=${o.orderState}`).join(' | ')
                    : '(回查窗口内后台无任何该游戏记录)';
                console.log(`[${TAG}] ${r.verify.tag}  ${r.gameCode}第${r.round}笔  ${detail}`);
            }
        });
    }
}
