/**
 * 会员排行榜「有效投注并列 tiebreak」造数脚本（日榜，rankType=1）
 *
 * 背景：见同目录 rankingTiebreak.testcases.md。maxRank 已从 500 改成 10（12-30 生效）。
 * 本脚本造 20 个会员（5 老会员 + 15 新注册会员），让他们依次下「完全相同金额」的一笔注单，
 * 每人下注间隔错开，这样 20 人的 validBetAmount 会完全相同，但下注完成（结算）时间依次错开，
 * 用来验证需求："有效投注相同时按结算时间早到晚入选，填满榜单人数"。
 *
 * 跑法（PowerShell，租户 3004）：
 *   k6 run -e TENANT_ID=3004 seedTiebreakMembers.js
 *
 * 可调参数（-e 传，不传用默认值）：
 *   OLD_COUNT=5      要拉几个老会员
 *   NEW_COUNT=15     要新注册几个会员
 *   BET_UNIT=100     单注金额
 *   BET_MULTIPLE=10  下注倍数（本金 = BET_UNIT * BET_MULTIPLE，默认即 1000）
 *   RECHARGE_AMOUNT=2000  每人充值金额（留够本金+缓冲）
 *   GAP_SEC=90       每人下注之间错开的秒数
 *   FIXED_PWD=qwer1234   新会员密码 / 老会员改密码后用的密码
 *
 * 重要：这是"单VU单迭代、顺序执行"脚本，不是压测，不要加并发。20人 × GAP_SEC 间隔，
 * 跑完大约需要 (20 * GAP_SEC + 注册充值耗时) 秒，GAP_SEC=90 时约 35~40 分钟，请预留时间。
 *
 * 跑完后把控制台完整输出保存一份（比如 `k6 run ... *>&1 | Tee-Object seed-log.txt`），
 * 里面有「20人完整清单」(含userId/account/下注顺序/下注时间)，供人工核对用；
 * 本脚本本身不落地文件（k6沙箱限制），落地文件的是同目录 snapshotRealTimeRank.js。
 */

import { sleep, check } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { sendRequest } from '../../../common/request.js';
import { registerAccountsForTenant } from '../../../../../services/registerService.js';
import { manualRecharge } from '../../../recharge/manualRecharge.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { loginWithPassword } from '../../../recharge/rechargeLevel.service.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { betWingo } from '../../../runbet/bet.js';
import { isBet } from '../../../runbet/issueNumber.js';
import { getAccountBalance } from '../../../balance/balance.test.js';
import { getCapableGames } from '../../../runbet/gameCapability.js';

export const options = { vus: 1, iterations: 1 };

const TAG = 'TiebreakSeed';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const OLD_COUNT = parseInt(__ENV.OLD_COUNT || '5', 10);
const NEW_COUNT = parseInt(__ENV.NEW_COUNT || '15', 10);
const BET_UNIT = parseInt(__ENV.BET_UNIT || '100', 10);
const BET_MULTIPLE = parseInt(__ENV.BET_MULTIPLE || '10', 10);
const RECHARGE_AMOUNT = parseInt(__ENV.RECHARGE_AMOUNT || '2000', 10);
const GAP_SEC = parseInt(__ENV.GAP_SEC || '90', 10);
const FIXED_PWD = __ENV.FIXED_PWD || 'qwer1234';
const BET_TARGET = BET_UNIT * BET_MULTIPLE;

/** 拉 N 个真实老会员（userId+account），统一改密码，方便后面用已知密码登录前台 */
function pickOldMembers(adminToken, count) {
    const r = sendRequest(
        { userType: [0], pageNo: 1, pageSize: count, orderBy: 'Desc' },
        '/api/Users/GetPageList', TAG, false, adminToken, true
    );
    if (!r || r.msgCode !== 0 || !r.data || !Array.isArray(r.data.list) || r.data.list.length === 0) {
        console.error(`[${TAG}] 拉老会员失败: ${JSON.stringify(r)}`);
        return [];
    }
    const list = r.data.list.slice(0, count);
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

/** 固定金额下注（照 inviteWheelRetention.day.js 的 betFixed 写法），返回实际下注完成时刻 */
function betFixedAt(token) {
    const games = getCapableGames(TENANT_ID, ['WinGo_5M', 'WinGo_30S', 'TrxWinGo_10M']);
    const contents = ['BigSmall_Big', 'BigSmall_Small', 'Color_Green', 'Color_Red'];
    for (const gameCode of games) {
        const tokenInfo = getBetToken(token, gameCode);
        if (!tokenInfo || !tokenInfo.token) continue;
        const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
        if (!betInfo || !betInfo.canBet) continue;
        const betContent = contents[Math.floor(Math.random() * contents.length)];
        const r = betWingo(gameCode, BET_UNIT, BET_MULTIPLE, betContent, betInfo.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
        if (r && r.code === 0 && r.msgCode === 0 && r.msg === 'Succeed') {
            return { ok: true, gameCode, betAt: Date.now() };
        }
    }
    return { ok: false };
}

export default function () {
    console.log(`[${TAG}] ========== 开始造数：租户=${TENANT_ID} 老会员=${OLD_COUNT} 新会员=${NEW_COUNT} 本金=${BET_TARGET} 间隔=${GAP_SEC}s ==========`);

    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) {
        console.error(`[${TAG}] ❌ 后台管理员登录失败，终止`);
        return;
    }
    console.log(`[${TAG}] ✅ 后台管理员登录成功`);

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

    const allMembers = oldMembers.concat(newMembers).filter(m => m.token);
    console.log(`[${TAG}] 最终参与造数的会员数: ${allMembers.length}（老${oldMembers.filter(m => m.token).length} + 新${newMembers.filter(m => m.token).length}）`);

    if (allMembers.length === 0) {
        console.error(`[${TAG}] ❌ 没有任何可用会员，终止`);
        return;
    }

    // 依次：充值免打码 → 固定金额下注 → 记录下注顺序和时间 → 错开间隔
    const results = [];
    for (let i = 0; i < allMembers.length; i++) {
        const m = allMembers[i];
        console.log(`[${TAG}] ---------- 第 ${i + 1}/${allMembers.length} 个：userId=${m.userId} account=${m.account} type=${m.type} ----------`);

        const rechargeResult = manualRecharge(adminToken, m.userId, RECHARGE_AMOUNT, 0, 'Tiebreak seed recharge', 3, true);
        const rechargeOk = !!(rechargeResult && (rechargeResult.msgCode === 0 || rechargeResult.code === 0));
        check(rechargeResult, { [`[${TAG}] userId=${m.userId} 充值应成功`]: () => rechargeOk });
        if (!rechargeOk) {
            console.error(`[${TAG}] userId=${m.userId} 充值失败，跳过本人: ${JSON.stringify(rechargeResult)}`);
            results.push({ seq: i + 1, userId: m.userId, account: m.account, type: m.type, betOk: false, reason: 'recharge_failed' });
            continue;
        }
        sleep(2); // 等充值到账

        const betResult = betFixedAt(m.token);
        if (betResult.ok) {
            console.log(`[${TAG}] ✅ userId=${m.userId} 下注成功 本金=${BET_TARGET} 游戏=${betResult.gameCode} betAt=${new Date(betResult.betAt).toISOString()}`);
            results.push({
                seq: i + 1, userId: m.userId, account: m.account, type: m.type,
                betOk: true, gameCode: betResult.gameCode, betAt: betResult.betAt, betAtIso: new Date(betResult.betAt).toISOString(),
                betAmount: BET_TARGET
            });
        } else {
            console.error(`[${TAG}] ❌ userId=${m.userId} 下注失败`);
            results.push({ seq: i + 1, userId: m.userId, account: m.account, type: m.type, betOk: false, reason: 'bet_failed' });
        }

        if (i < allMembers.length - 1) {
            console.log(`[${TAG}] 等待 ${GAP_SEC}s 再下一个人...`);
            sleep(GAP_SEC);
        }
    }

    const okCount = results.filter(r => r.betOk).length;
    console.log(`[${TAG}] ========== 造数完成：成功下注 ${okCount}/${allMembers.length} ==========`);
    console.log(`[${TAG}] ##TIEBREAK_SEED_RESULT##` + JSON.stringify({
        tenantId: TENANT_ID, betTarget: BET_TARGET, gapSec: GAP_SEC, finishedAt: new Date().toISOString(),
        members: results
    }));

    // 顺手查一次当前实时榜，把这批人命中的记录打出来，方便现场快速看一眼（不是正式验证，正式验证走 snapshotRealTimeRank.js + verifyAuditAgainstSnapshot.js）
    sleep(5);
    console.log(`[${TAG}] ---------- 顺手自检：查一次实时日榜 ----------`);
    const rankR = tenantRequest('/api/Rank/GetUserRankRealTimeList', { rankType: 1, pageNo: 1, pageSize: 200, orderBy: 'Asc' }, { isDesk: false, tenantId: TENANT_ID, forceTenant: true, token: adminToken });
    if (rankR && rankR.msgCode === 0 && rankR.data && Array.isArray(rankR.data.list)) {
        const seededUserIds = new Set(results.filter(r => r.betOk).map(r => String(r.userId)));
        const hits = rankR.data.list.filter(item => seededUserIds.has(String(item.userId)));
        console.log(`[${TAG}] 实时榜总人数(totalCount)=${rankR.data.totalCount}，本次造数的会员里命中榜单 ${hits.length}/${okCount} 个：`);
        hits.sort((a, b) => Number(a.rank) - Number(b.rank));
        for (const h of hits) {
            console.log(`[${TAG}]   rank=${h.rank} userId=${h.userId} validBetAmount=${h.validBetAmount} calcTime=${h.calcTime}`);
        }
    } else {
        console.error(`[${TAG}] 自检查询实时榜失败（不影响已造好的数据）: ${JSON.stringify(rankR)}`);
    }
}
