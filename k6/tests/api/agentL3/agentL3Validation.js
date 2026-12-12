import { logger } from '../../../libs/utils/logger.js';
import { sendQueryRequest } from '../common/request.js';
import { GetConfig, GetListInviteTaskConfig, GetListRebateLevelRate } from './agentL3Api.js';
import { sleep } from 'k6';

export const agentL3Tag = 'agentL3Validation';

// ============================================================
// ============ 核心配置 ======================================
// ============================================================
// 灵活配置：计算团队总人数和团队总投注时，是否包含总代自身？
const INCLUDE_SELF = true;

// 说明：后台 RebateList 里没有独立的"首存返佣"字段，首存返佣金额已直接并入 totalCommission。
// 因此核对首存返佣时用「totalCommission 反推」：
//   隐含首存返佣 = totalCommission - 充值返佣(rechargeCommission_L1) - 投注返佣(betCommission_L1+L2+L3)

// ============================================================
// ============ 日期时间工具 ==================================
// ============================================================

/**
 * 获取昨天和今天的精准时间戳和格式化时间
 */
function getTimeRanges() {
    const now = new Date();

    // 今日
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);

    // 昨日
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const ydStart = new Date(yesterday);
    ydStart.setHours(0, 0, 0, 0);
    const ydEnd = new Date(yesterday);
    ydEnd.setHours(23, 59, 59, 999);

    return {
        today: {
            startTs: todayStart.getTime(),
            endTs: todayEnd.getTime(),
            dateStr: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
        },
        yesterday: {
            startTs: ydStart.getTime(),
            endTs: ydEnd.getTime(),
            dateStr: `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
        }
    };
}

// ============================================================
// ============ 辅助：构建树形映射与查询 ======================
// ============================================================

function buildChildrenMap(memberList) {
    const map = {};
    memberList.forEach((m) => {
        if (!map[m.userId]) map[m.userId] = [];
        if (m.parentId && m.parentId !== 0) {
            if (!map[m.parentId]) map[m.parentId] = [];
            map[m.parentId].push(m.userId);
        }
    });
    return map;
}

// ============================================================
// ============ API: 获取团队充值与投注 =======================
// ============================================================

function getRechargeAmount(data, userId, startTs, endTs) {
    const api = '/api/RechargeOrder/GetRechargeOrderPageList';
    const payload = { rechargeState: 'Payed', userId, startTime: startTs, endTime: endTs };
    let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);

    if (typeof result !== 'object') {
        try { result = JSON.parse(result); } catch (e) { return 0; }
    }

    let totalAmt = 0;
    if (result && result.list && result.list.length > 0) {
        result.list.forEach((item) => {
            const amt = Number(item.actualAmount || 0);
            if (!isNaN(amt)) {
                totalAmt += amt;
            }
        });
    }
    return totalAmt;
}

/**
 * 查询用户在指定日期(dateStr, 格式 YYYY-MM-DD)内的"首存(首充)"金额。
 * 复用平台既有口径：/api/RptUserInfo/GetUserRptRechargePageList 里 rechargeType==='R1' 即首充，
 * 金额取 actualAmount。若该用户人生第一笔充值不在此窗口内，则窗口内无 R1 记录，返回 0。
 * @returns {number} 首存金额；无首存返回 0
 */
function getFirstRechargeAmount(data, userId, dateStr) {
    const api = '/api/RptUserInfo/GetUserRptRechargePageList';
    const payload = {
        memberIdType: 1,
        memberId: userId,
        startTime: `${dateStr} 00:00:00`,
        endTime: `${dateStr} 23:59:59`
    };
    let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
    if (typeof result !== 'object') {
        try { result = JSON.parse(result); } catch (e) { return 0; }
    }
    const list = (result && result.list) ? result.list : [];
    const r1 = list.find(r => r.rechargeType === 'R1');
    return r1 ? (parseFloat(r1.actualAmount || r1.rechargeAmount || 0) || 0) : 0;
}

/**
 * 获取时间段内的投注记录，同时计算有效投注(validAmount)和总投注(betAmount)
 * @returns {Object} 包含总计和各类别的对象
 */
function getBetData(data, userId, startTs, endTs) {
    const api = '/api/ThirdGame/GetBetRecordPageList';
    const bets = {
        totalBetAmount: 0,
        totalValidAmount: 0,
        categories: {
            electronic: { bet: 0, valid: 0 }, // 0
            liveCasino: { bet: 0, valid: 0 }, // 1
            sports: { bet: 0, valid: 0 },     // 2
            lottery: { bet: 0, valid: 0 },    // 3
            chessCard: { bet: 0, valid: 0 }   // 4
        }
    };

    for (let type = 0; type < 5; type++) {
        const payload = {
            categoryType: type,
            queryTimeType: 'BetTime',
            userId: userId,
            beginTimeUnix: startTs,
            endTimeUnix: endTs,
            pageSize: 500,
            sortField: 'BetTime'
        };
        let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
        if (typeof result !== 'object') {
            try { result = JSON.parse(result); } catch (e) { continue; }
        }

        if (result && result.sum) {
            let catBet = parseFloat(result.sum.betAmountSum) || 0;
            let catValid = parseFloat(result.sum.validAmountSum) || 0;

            bets.totalBetAmount += catBet;
            bets.totalValidAmount += catValid;

            if (type === 0) { bets.categories.electronic.bet = catBet; bets.categories.electronic.valid = catValid; }
            if (type === 1) { bets.categories.liveCasino.bet = catBet; bets.categories.liveCasino.valid = catValid; }
            if (type === 2) { bets.categories.sports.bet = catBet; bets.categories.sports.valid = catValid; }
            if (type === 3) { bets.categories.lottery.bet = catBet; bets.categories.lottery.valid = catValid; }
            if (type === 4) { bets.categories.chessCard.bet = catBet; bets.categories.chessCard.valid = catValid; }
        } else if (result && result.list && result.list.length > 0) {
            // 兼容性保留: 如果 API 没有 sum 对象，就累加 list 里的
            let catValid = 0;
            let catBet = 0;
            result.list.forEach(item => {
                catValid += (parseFloat(item.validAmount) || 0);
                catBet += (parseFloat(item.betAmount) || 0);
            });

            bets.totalBetAmount += catBet;
            bets.totalValidAmount += catValid;

            if (type === 0) { bets.categories.electronic.bet = catBet; bets.categories.electronic.valid = catValid; }
            if (type === 1) { bets.categories.liveCasino.bet = catBet; bets.categories.liveCasino.valid = catValid; }
            if (type === 2) { bets.categories.sports.bet = catBet; bets.categories.sports.valid = catValid; }
            if (type === 3) { bets.categories.lottery.bet = catBet; bets.categories.lottery.valid = catValid; }
            if (type === 4) { bets.categories.chessCard.bet = catBet; bets.categories.chessCard.valid = catValid; }
        }
    }
    return bets;
}

/**
 * 解析 agentL3InviteBetLimitGame 配置（JSON 字符串），返回"有效邀请生效游戏"限定范围。
 * 空值/"[]"/解析失败 均视为"全体游戏不限"，返回空数组。
 * @returns {Array<{vendorCode: string, gameCode?: string[]}>}
 */
function parseInviteBetLimitGame(configData) {
    const raw = configData && configData.agentL3InviteBetLimitGame && configData.agentL3InviteBetLimitGame.value1;
    if (!raw) return [];
    let arr;
    try { arr = JSON.parse(raw); } catch (e) { return []; }
    return Array.isArray(arr) ? arr : [];
}

/**
 * 判定"有效邀请"是否达标，按 agentL3InviteConditionMode 动态切换：
 * mode === '2' → 满足其一(充值 OR 投注)；否则(mode==='1'或未配置) → 同时满足(充值 AND 投注，老行为默认)。
 */
function checkInviteValid(recharge, betValidAmount, rechargeThreshold, betThreshold, conditionMode) {
    if (conditionMode === '2') {
        return (recharge >= rechargeThreshold) || (betValidAmount >= betThreshold);
    }
    return (recharge >= rechargeThreshold) && (betValidAmount >= betThreshold);
}

/**
 * 按"有效邀请生效游戏"限定范围(gameLimit)查询投注有效金额汇总(只返回总额,不分类)。
 * gameLimit 为空数组时返回 null(代表不限游戏，调用方应直接使用 getBetData 返回的全游戏 totalValidAmount)。
 * 查询拆解方式照搬 agentL3/inviteCondition/api.js 里 buildBetQueries 已验证过的写法：
 *   只有 vendorCode(无 gameCode)  → 查该厂商全部子游戏
 *   vendorCode + gameCode         → 逐个子游戏查(限定具体游戏时不再按 categoryType 遍历)
 */
function getBetDataByGameLimit(data, userId, startTs, endTs, gameLimit) {
    if (!gameLimit || gameLimit.length === 0) return null;

    const queries = [];
    for (const g of gameLimit) {
        const codes = Array.isArray(g.gameCode) ? g.gameCode : [];
        if (codes.length === 0) {
            queries.push({ vendorCode: g.vendorCode });
        } else {
            codes.forEach((code) => queries.push({ vendorCode: g.vendorCode, gameCode: code }));
        }
    }

    const api = '/api/ThirdGame/GetBetRecordPageList';
    let totalBetAmount = 0;
    let totalValidAmount = 0;

    queries.forEach((q) => {
        const payload = Object.assign({
            queryTimeType: 'BetTime',
            userId: userId,
            beginTimeUnix: startTs,
            endTimeUnix: endTs,
            pageSize: 500,
            sortField: 'BetTime'
        }, q);
        let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
        if (typeof result !== 'object') {
            try { result = JSON.parse(result); } catch (e) { return; }
        }

        if (result && result.sum) {
            totalBetAmount += parseFloat(result.sum.betAmountSum) || 0;
            totalValidAmount += parseFloat(result.sum.validAmountSum) || 0;
        } else if (result && result.list && result.list.length > 0) {
            result.list.forEach((item) => {
                totalValidAmount += (parseFloat(item.validAmount) || 0);
                totalBetAmount += (parseFloat(item.betAmount) || 0);
            });
        }
    });

    return { totalBetAmount, totalValidAmount };
}

/**
 * 综合 getBetData(全游戏) 与 getBetDataByGameLimit(限定游戏) 两次查询，
 * 返回"有效邀请"判定真正应使用的有效投注金额：配置了限定游戏范围时用限定口径，否则用全游戏口径。
 */
function resolveInviteValidBet(fullBetData, limitedBetData) {
    return limitedBetData ? limitedBetData.totalValidAmount : fullBetData.totalValidAmount;
}

// ============================================================
// ============ API: 获取被邀请列表（支持翻页）================
// ============================================================

/**
 * 获取某代理直推被邀请成员列表，自动翻页
 */
function getInvitedListAllPages(data, agentId) {
    const api = '/api/AgentL3/GetPageListInvitedList';
    const pageSize = 500;
    let allItems = [];
    let pageNo = 1;

    while (true) {
        const payload = { agentId, pageNo, pageSize, orderBy: 'Desc' };
        let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
        if (typeof result !== 'object') {
            try { result = JSON.parse(result); } catch (e) { break; }
        }
        const list = (result && result.list) ? result.list : [];
        allItems = allItems.concat(list);
        const totalPage = (result && result.totalPage) ? result.totalPage : 1;
        if (pageNo >= totalPage || list.length === 0) break;
        pageNo++;
        sleep(0.3);
    }
    return allItems;
}

/**
 * 递归获取完整团队 L1~L3 成员，每个成员带 relHier 字段。
 * 同时从 L1 成员的 parentIdL2 推断 root 自身的 parentId。
 */
function getAllTeamMembers(data, rootId) {
    const memberList = [];
    let rootParentId = 0;

    const l1List = getInvitedListAllPages(data, rootId);
    if (l1List.length > 0 && l1List[0].parentIdL2 !== undefined) {
        rootParentId = l1List[0].parentIdL2 || 0;
    }

    for (const m of l1List) {
        memberList.push({ ...m, relHier: 1 });
        sleep(0.2);

        const l2List = getInvitedListAllPages(data, m.userId);
        for (const m2 of l2List) {
            memberList.push({ ...m2, relHier: 2 });
            sleep(0.2);

            const l3List = getInvitedListAllPages(data, m2.userId);
            for (const m3 of l3List) {
                memberList.push({ ...m3, relHier: 3 });
            }
        }
    }

    return { memberList, rootParentId };
}

/**
 * 获取 root 用户自身信息（注册时间、parentId 等）。
 * 新团队 API GetPageListInvitedList 不返回 root 本身，用 GetPageList 补齐。
 * @returns {object|null} 用户记录（含 registerTime / parentId），查不到返回 null
 */
function getUserSelfInfo(data, userId) {
    const api = '/api/Users/GetPageList';
    const payload = { userId, pageNo: 1, pageSize: 20, orderBy: 'Desc' };
    let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
    if (typeof result !== 'object') {
        try { result = JSON.parse(result); } catch (e) { return null; }
    }
    const list = (result && result.list) ? result.list : [];
    return list.find(u => Number(u.userId) === Number(userId)) || list[0] || null;
}

/**
 * 查询某用户近半年内累计获得的「邀请成功奖励(L3InviteOkReward)」次数。
 * 用于被邀请奖金判定：上级累计发放次数 <= 总上限，才算有效邀请，下级才得被邀请奖金。
 * 只取 totalCount（记录总数），无需翻页。
 * @param {object} data   - 含 token 的管理员数据
 * @param {number} userId - 直属上级 userId
 * @returns {number} 近半年累计发放次数；查询失败返回 0
 */
function getInviteOkRewardCount(data, userId) {
    const api = '/api/Financial/GetPageList';
    const now = Date.now();
    const halfYearMs = 182 * 24 * 60 * 60 * 1000; // 约半年
    const payload = {
        searchUserIdType: 1,          // 1=会员id
        userId,
        financialTypeList: ['L3InviteOkReward'],
        startTime: now - halfYearMs,  // 从现在向前推半年
        endTime: now,
        pageNo: 1,
        pageSize: 20,
        orderBy: 'Desc'
    };
    let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
    if (typeof result !== 'object') {
        try { result = JSON.parse(result); } catch (e) { return 0; }
    }
    return (result && typeof result.totalCount === 'number') ? result.totalCount : 0;
}

// ============================================================
// ============ 核心计算逻辑 ==================================
// ============================================================

export function runAgentL3Validation(data, targetUid) {
    if (!targetUid) {
        logger.error(`[${agentL3Tag}] 缺少参数: targetUid`);
        return;
    }
    const rootId = Number(targetUid);
    const timeRange = getTimeRanges();

    console.log(`\n${'='.repeat(70)}`);
    console.log(`📊 3级代理(AgentL3) 验证 - UID=${rootId}`);
    console.log(`   昨日时间: ${timeRange.yesterday.dateStr} | 今日时间: ${timeRange.today.dateStr}`);
    console.log(`${'='.repeat(70)}\n`);

    // 1. 获取所有配置
    console.log('【Step 1】获取 3 级代理相关配置...');
    const configData = GetConfig(data);
    const taskConfig = GetListInviteTaskConfig(data) || [];
    const rebateLevelRates = GetListRebateLevelRate(data) || [];

    if (!configData || !taskConfig.length || !rebateLevelRates.length) {
        logger.error(`[${agentL3Tag}] 配置获取失败，终止验证流程。`);
        return;
    }

    // 解析有效邀请门槛
    const validInviteRecharge = Number(configData.agentL3InviteRechargeAmount.value1) || 0;
    const validInviteBet = Number(configData.agentL3InviteBetAmount.value1) || 0;
    const inviterReward = Number(configData.agentL3InviteRewardAmount.value1) || 0;
    const invitedReward = Number(configData.agentL3InvitedRewardAmount.value1) || 0;
    const inviteDayLimitCount = configData.agentL3InviteDayLimitCount ? (Number(configData.agentL3InviteDayLimitCount.value1) || 999999) : 999999;
    // 有效邀请达标条件：mode 2=满足其一(OR)，否则(1/未配置)=同时满足(AND，老行为默认)
    const inviteConditionMode = configData.agentL3InviteConditionMode ? String(configData.agentL3InviteConditionMode.value1) : '1';
    // 有效邀请生效游戏范围：空数组=不限(全游戏)
    const inviteBetLimitGame = parseInviteBetLimitGame(configData);

    console.log(`   ► 有效邀请门槛: 充值 >= ${validInviteRecharge}, 投注 >= ${validInviteBet}`);
    console.log(`   ► 有效邀请达标条件: ${inviteConditionMode === '2' ? '满足其一(OR)' : '同时满足(AND)'}${inviteBetLimitGame.length ? ` | 生效游戏范围: ${JSON.stringify(inviteBetLimitGame)}` : ' | 不限游戏范围'}`);
    console.log(`   ► 每日有效邀请上限: ${inviteDayLimitCount === 999999 ? '无上限' : inviteDayLimitCount} 人`);
    console.log(`   ► 单人邀请奖金: 邀请人=${inviterReward}, 被邀请人=${invitedReward}`);
    console.log(`   ► 团队等级门槛共 ${rebateLevelRates.length} 档 | 任务奖励共 ${taskConfig.length} 档\n`);

    // 2. 获取团队成员
    console.log('【Step 2】获取团队成员列表...');

    // 先拿 root 自身信息（注册时间、parentId），新团队 API 不返回 root 本身
    const rootSelf = getUserSelfInfo(data, rootId);

    const { memberList, rootParentId } = getAllTeamMembers(data, rootId);

    if (!memberList.length) {
        logger.error(`[${agentL3Tag}] 未获取到任何成员(或者团队为空)`);
        return;
    }
    console.log(`   ✅ 共获取团队成员 ${memberList.length} 人（不含自身）\n`);

    // root 自身记录：优先用 GetPageList 的真实数据（含 registerTime），
    // 兜底用 L1 成员 parentIdL2 反推 parentId
    const rootRecord = rootSelf
        ? { ...rootSelf, parentId: rootSelf.parentId || 0, registerTime: rootSelf.registerTime || 0 }
        : { userId: rootId, parentId: rootParentId, registerTime: 0 };

    // ==========================================
    // 新增：判断是否拥有被邀请奖励
    // ==========================================
    let myInvitedReward = 0;
    console.log('\n【Step 2.1】计算自身是否获得被邀请奖励...');
    if (rootRecord.parentId === 0) {
        console.log(`   ► 账号属性: 这是一个总代账号没有被邀请奖金`);
    } else if (rootRecord.parentId > 0) {
        const regYesterday = rootRecord.registerTime >= timeRange.yesterday.startTs && rootRecord.registerTime <= timeRange.yesterday.endTs;
        if (!regYesterday) {
            console.log(`   ► 账号非昨日注册 (注册时间戳: ${rootRecord.registerTime})，无被邀请奖金`);
        } else {
            // 是昨日注册的，检查是否达标有效邀请条件
            const selfYdRecharge = getRechargeAmount(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
            const selfYdBet = getBetData(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
            const selfYdLimitedBet = getBetDataByGameLimit(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs, inviteBetLimitGame);
            const selfYdValidBet = resolveInviteValidBet(selfYdBet, selfYdLimitedBet);
            let selfIsValidYd = checkInviteValid(selfYdRecharge, selfYdValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);
            // 增加僵尸用户过滤
            if (selfYdRecharge === 0 && selfYdValidBet === 0) {
                selfIsValidYd = false;
            }
            
            if (selfIsValidYd) {
                // 自身达标后，还需校验直属上级的「邀请成功奖励」发放次数未超总上限：
                // 上级近半年累计发放(L3InviteOkReward) <= 总上限 才算有效邀请，下级才得被邀请奖金
                const inviteTotalLimit = configData.agentL3InviteTotalLimitCount
                    ? (Number(configData.agentL3InviteTotalLimitCount.value1) || 999999)
                    : 999999;
                const parentOkCount = getInviteOkRewardCount(data, rootRecord.parentId);
                console.log(`   ► 直属上级 UID=${rootRecord.parentId} 近半年已发放邀请成功奖励 ${parentOkCount} 次 | 总上限 ${inviteTotalLimit === 999999 ? '无上限' : inviteTotalLimit} 次`);

                if (parentOkCount <= inviteTotalLimit) {
                    myInvitedReward = invitedReward;
                    console.log(`   ✅ 满足被邀请条件 (昨日充值: ${selfYdRecharge}, 有效投注: ${selfYdValidBet.toFixed(2)}; 上级未超总上限)，被邀请奖金: ${myInvitedReward}`);
                } else {
                    console.log(`   ❌ 直属上级邀请成功奖励已达总上限 (${parentOkCount} > ${inviteTotalLimit})，无被邀请奖金`);
                }
            } else {
                console.log(`   ❌ 未满足被邀请的达标条件 (昨日充值: ${selfYdRecharge}, 有效投注: ${selfYdValidBet.toFixed(2)})，无被邀请奖金`);
            }
        }
    }

    // 3. 筛选 L1~L3 成员并获取昨日和今日的数据
    console.log('【Step 3】获取成员(L1~L3及自身) 昨日+今日 的充值与投注数据...');
    const enrichedMembers = [];

    // root 自身 (L0)
    enrichedMembers.push({
        ...rootRecord, relHier: 0,
        yesterday: { recharge: 0, bet: null },
        today: { recharge: 0, bet: null },
        isValidYesterday: false, isValidToday: false
    });

    // L1~L3 成员已在 getAllTeamMembers 中标注 relHier
    memberList.forEach(m => {
        enrichedMembers.push({
            ...m,
            yesterday: { recharge: 0, bet: null },
            today: { recharge: 0, bet: null },
            isValidYesterday: false,
            isValidToday: false
        });
    });

    console.log(`   需要查询数据的核心成员: ${enrichedMembers.length} 人...`);

    // 挨个查询 (包含自身)
    enrichedMembers.forEach((m, idx) => {
        sleep(0.5);
        if (idx % 5 === 0 && idx > 0) console.log(`   ...已查询 ${idx}/${enrichedMembers.length}人 ...`);

        // 增加对下级注册日期的判断
        const isRegYesterday = m.registerTime >= timeRange.yesterday.startTs && m.registerTime <= timeRange.yesterday.endTs;
        const isRegToday = m.registerTime >= timeRange.today.startTs && m.registerTime <= timeRange.today.endTs;

        // 昨日
        const ydRecharge = getRechargeAmount(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
        const ydBet = getBetData(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
        const ydLimitedBet = getBetDataByGameLimit(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs, inviteBetLimitGame);
        const ydValidBet = resolveInviteValidBet(ydBet, ydLimitedBet);
        m.yesterday.recharge = ydRecharge;
        m.yesterday.bet = ydBet;
        m.yesterday.validBet = ydValidBet;
        m.isValidYesterday = isRegYesterday && checkInviteValid(ydRecharge, ydValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);
        if (ydRecharge === 0 && ydValidBet === 0) {
            m.isValidYesterday = false;
        }

        // 今日
        const tdRecharge = getRechargeAmount(data, m.userId, timeRange.today.startTs, timeRange.today.endTs);
        const tdBet = getBetData(data, m.userId, timeRange.today.startTs, timeRange.today.endTs);
        const tdLimitedBet = getBetDataByGameLimit(data, m.userId, timeRange.today.startTs, timeRange.today.endTs, inviteBetLimitGame);
        const tdValidBet = resolveInviteValidBet(tdBet, tdLimitedBet);
        m.today.recharge = tdRecharge;
        m.today.bet = tdBet;
        m.today.validBet = tdValidBet;
        m.isValidToday = isRegToday && checkInviteValid(tdRecharge, tdValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);
        if (tdRecharge === 0 && tdValidBet === 0) {
            m.isValidToday = false;
        }
    });
    console.log(`   ✅ 数据查询完毕\n`);

    // 4. 计算有效邀请 (只算直推 L1)
    console.log('【Step 4】计算有效邀请奖励...');
    const l1Members = enrichedMembers.filter(m => m.relHier === 1);

    const validYesterdayL1 = l1Members.filter(m => m.isValidYesterday);
    const validTodayL1 = l1Members.filter(m => m.isValidToday);

    const validYesterdayL1Count = Math.min(validYesterdayL1.length, inviteDayLimitCount);
    const validTodayL1Count = Math.min(validTodayL1.length, inviteDayLimitCount);

    console.log(`   ➤ 昨日达标有效邀请 ${validYesterdayL1.length} 人 ( L1总数=${l1Members.length} ), 每日上限=${inviteDayLimitCount} -> 实际计算: ${validYesterdayL1Count} 人`);
    console.log(`   ➤ 今日达标有效邀请 ${validTodayL1.length} 人 ( L1总数=${l1Members.length} ), 每日上限=${inviteDayLimitCount} -> 实际计算: ${validTodayL1Count} 人`);

    const inviteRewardYesterday = validYesterdayL1Count * inviterReward;
    const inviteRewardToday = validTodayL1Count * inviterReward;
    console.log(`   ► 邀请成功奖金: ${inviteRewardYesterday + inviteRewardToday} 元 (昨日: ${inviteRewardYesterday}, 今日: ${inviteRewardToday})`);

    // 5. 计算邀请任务阶梯奖励 (按日独立的达标人数匹配)
    console.log('\n【Step 5】计算邀请任务阶梯奖励...');
    let taskRewardYesterday = 0;
    let taskRewardToday = 0;

    // 匹配所有满足条件的档位并累加奖励
    const getTaskReward = (validCount) => {
        let totalReward = 0;
        // 把配置按 count 从小到大排
        const sortedTasks = [...taskConfig].sort((a, b) => a.inviteUserCount - b.inviteUserCount);
        for (const t of sortedTasks) {
            if (validCount >= t.inviteUserCount) {
                totalReward += t.rewardAmount;  // 累加所有满足条件的档位奖励
            } else {
                break;
            }
        }
        return totalReward;
    };

    taskRewardYesterday = getTaskReward(validYesterdayL1Count);
    taskRewardToday = getTaskReward(validTodayL1Count);
    console.log(`   ► 邀请任务奖金: ${taskRewardYesterday + taskRewardToday} 元 (昨日: ${taskRewardYesterday}, 今日: ${taskRewardToday})`);
    if (myInvitedReward > 0) {
        console.log(`   ► 被邀请奖金: ${myInvitedReward} 元`);
    }
    
    // 汇总并单独展示总任务奖励
    const totalTaskReward = inviteRewardYesterday + inviteRewardToday + taskRewardYesterday + taskRewardToday + myInvitedReward;
    if (myInvitedReward > 0) {
        console.log(`   ► 总任务奖励(邀请成功+邀请任务+被邀请): ${totalTaskReward} 元`);
    } else {
        console.log(`   ► 总任务奖励(邀请成功+邀请任务): ${totalTaskReward} 元`);
    }

    // 6. 计算团队返佣 (仅昨日数据)
    console.log('\n【Step 6】计算团队返佣 (定级+结算, 使用昨日数据)...');

    // 定级
    let teamPeoples = 0;
    let teamRechargeAmt = 0; // 为了对比配置？配置里没有要求，只要求 people和 betAmount
    let teamBetAmt = 0;

    enrichedMembers.forEach(m => {
        // 如果不包含自身，则跳过 root (relHier === 0)
        if (!INCLUDE_SELF && m.relHier === 0) return;

        teamPeoples++;
        teamRechargeAmt += m.yesterday.recharge;
        teamBetAmt += m.yesterday.bet.totalValidAmount; // 团队总有效投注金额
    });

    console.log(`   ➤ 团队结算基础 (INCLUDE_SELF=${INCLUDE_SELF}) :`);
    console.log(`      总人数: ${teamPeoples} 人 | 昨日团队总有效投注: ${teamBetAmt.toFixed(2)} | 昨日总充值: ${teamRechargeAmt.toFixed(2)}`);

    // 匹配团队等级 (找最大的能同时满足人数和投注门槛的等级)
    let finalLevelConfig = null;
    const sortedLevels = [...rebateLevelRates].sort((a, b) => b.teamLevel - a.teamLevel);
    for (const lvl of sortedLevels) {
        if (teamPeoples >= lvl.teamPeoples && teamBetAmt >= lvl.teamBetAmount) {
            finalLevelConfig = lvl;
            break;
        }
    }

    let finalRechargeRebate = 0;
    let finalFirstRechargeRebate = 0; // 新增：直属下级(L1)首存返佣
    let finalBetRebateL1 = 0;
    let finalBetRebateL2 = 0;
    let finalBetRebateL3 = 0;
    let finalSumBet = 0;
    let calculatedTeamLevel = 0;

    if (!finalLevelConfig) {
        console.log(`   ► ⚠️ 未满足任何团队等级门槛，无法获得团队返佣。`);

        console.log(`\n   ► 团队成员明细 (昨日数据):`);
        let tSumRech = 0, tSumBet = 0, tSumValid = 0, tSumRechReb = 0, tSumBetReb = 0;
        console.log(`      ┌──────┬────────────┬────────────┬────────────┬────────────┬────────────┬────────────┐`);
        console.log(`      │ 层级 │    UID     │  充值金额  │  投注金额  │  有效投注  │  充值返佣  │  投注返佣  │`);
        console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);
        enrichedMembers.forEach(m => {
            if (m.relHier === 0) return;
            const hierStr = `L${m.relHier}`.padEnd(4);
            const uidStr = String(m.userId).padEnd(10);
            const rechAmtStr = m.yesterday.recharge.toFixed(2).padStart(10);
            const betAmtStr = m.yesterday.bet.totalBetAmount.toFixed(2).padStart(10);
            const validAmtStr = m.yesterday.bet.totalValidAmount.toFixed(2).padStart(10);
            const rechRebStr = "0.00".padStart(10);
            const betRebStr = "0.00".padStart(10);

            tSumRech += m.yesterday.recharge;
            tSumBet += m.yesterday.bet.totalBetAmount;
            tSumValid += m.yesterday.bet.totalValidAmount;

            console.log(`      │ ${hierStr} │ ${uidStr} │ ${rechAmtStr} │ ${betAmtStr} │ ${validAmtStr} │ ${rechRebStr} │ ${betRebStr} │`);
        });
        console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);
        const countStr = String(enrichedMembers.length - 1) + '人';
        console.log(`      │ 总计 │ ${countStr.padStart(10)} │ ${tSumRech.toFixed(2).padStart(10)} │ ${tSumBet.toFixed(2).padStart(10)} │ ${tSumValid.toFixed(2).padStart(10)} │ ${"0.00".padStart(10)} │ ${"0.00".padStart(10)} │`);
        console.log(`      └──────┴────────────┴────────────┴────────────┴────────────┴────────────┴────────────┘`);

        let totalBonusStr = myInvitedReward > 0 
            ? "邀请成功奖金+邀请任务奖金+被邀请奖金" 
            : "邀请成功奖金+邀请任务奖金";
        console.log(`\n   💰 今日最终可领取(${totalBonusStr}) 约: ${(inviteRewardYesterday + inviteRewardToday + taskRewardYesterday + taskRewardToday + myInvitedReward).toFixed(4)} 元`);
        console.log(`${'='.repeat(70)}\n`);
    } else {
        console.log(`   ► 匹配团队等级: Level ${finalLevelConfig.teamLevel}`);

        // 计算返佣
        const rateRecharge = Number(finalLevelConfig.teamRechargeRewardRate) / 100;
        const rateBet = finalLevelConfig.teamBetRewardRate;
        // 新增：直属下级首存比例（该等级配置里的 teamFirstTopRechargeRewardRate）
        const rateFirstRecharge = (Number(finalLevelConfig.teamFirstTopRechargeRewardRate) || 0) / 100;

        // 仅当该等级首存比例 > 0 时才逐个查询 L1 昨日首存(R1)，避免无谓接口调用
        if (rateFirstRecharge > 0) {
            console.log(`   ► 该等级直属下级首存比例=${finalLevelConfig.teamFirstTopRechargeRewardRate}%，查询直属下级(L1)昨日首存(R1)...`);
            enrichedMembers.forEach(m => {
                if (m.relHier === 1) {
                    m.firstRechargeYd = getFirstRechargeAmount(data, m.userId, timeRange.yesterday.dateStr);
                    sleep(0.3);
                }
            });
        }

        let totalRechargeRebate = 0;
        let totalFirstRechargeRebate = 0; // 新增：首存返佣累计
        let totalBetRebate = { L1: 0, L2: 0, L3: 0, electronic: 0, video: 0, sports: 0, lottery: 0, chessCard: 0 };

        console.log(`\n   ► 团队成员明细 (昨日数据):`);
        let tSumRech = 0, tSumBet = 0, tSumValid = 0, tSumRechReb = 0, tSumBetReb = 0;
        console.log(`      ┌──────┬────────────┬────────────┬────────────┬────────────┬────────────┬────────────┐`);
        console.log(`      │ 层级 │    UID     │  充值金额  │  投注金额  │  有效投注  │  充值返佣  │  投注返佣  │`);
        console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);

        enrichedMembers.forEach(m => {
            if (m.relHier === 0) return; // 自己不给自己返

            // ============== 充值返佣 (仅 L1) ==============
            let myRechargeRebate = 0;
            if (m.relHier === 1) {
                myRechargeRebate = m.yesterday.recharge * rateRecharge;
                totalRechargeRebate += myRechargeRebate;
            }

            // ============== 首存返佣 (仅 L1 直属下级) ==============
            // 直属下级昨日首存(R1)金额 × 该等级首存比例
            let myFirstRechargeRebate = 0;
            if (m.relHier === 1 && rateFirstRecharge > 0) {
                myFirstRechargeRebate = (m.firstRechargeYd || 0) * rateFirstRecharge;
                totalFirstRechargeRebate += myFirstRechargeRebate;
            }

            // 这里恢复按有效投注额计算（最新用户要求）
            const b = m.yesterday.bet.categories;
            const hl = `teamBetRewardRate_L${m.relHier}`;

            // 获取各分类对应层级的比率 / 100
            const rElec = (Number(rateBet.electronic[hl]) || 0) / 100;
            const rVid = (Number(rateBet.video[hl]) || 0) / 100;
            const rSpo = (Number(rateBet.sports[hl]) || 0) / 100;
            const rLot = (Number(rateBet.lottery[hl]) || 0) / 100;
            const rChe = (Number(rateBet.chessCard[hl]) || 0) / 100;

            const eRebate = b.electronic.valid * rElec;
            const vRebate = b.liveCasino.valid * rVid;
            const sRebate = b.sports.valid * rSpo;
            const lRebate = b.lottery.valid * rLot;
            const cRebate = b.chessCard.valid * rChe;

            const userBetRebateTotal = eRebate + vRebate + sRebate + lRebate + cRebate;

            if (m.relHier === 1) totalBetRebate.L1 += userBetRebateTotal;
            if (m.relHier === 2) totalBetRebate.L2 += userBetRebateTotal;
            if (m.relHier === 3) totalBetRebate.L3 += userBetRebateTotal;

            totalBetRebate.electronic += eRebate;
            totalBetRebate.video += vRebate;
            totalBetRebate.sports += sRebate;
            totalBetRebate.lottery += lRebate;
            totalBetRebate.chessCard += cRebate;

            const hierStr = `L${m.relHier}`.padEnd(4);
            const uidStr = String(m.userId).padEnd(10);
            const rechAmtStr = m.yesterday.recharge.toFixed(2).padStart(10);
            const betAmtStr = m.yesterday.bet.totalBetAmount.toFixed(2).padStart(10);
            const validAmtStr = m.yesterday.bet.totalValidAmount.toFixed(2).padStart(10);
            const rechRebStr = myRechargeRebate.toFixed(2).padStart(10);
            const betRebStr = userBetRebateTotal.toFixed(2).padStart(10);

            tSumRech += m.yesterday.recharge;
            tSumBet += m.yesterday.bet.totalBetAmount;
            tSumValid += m.yesterday.bet.totalValidAmount;
            tSumRechReb += myRechargeRebate;
            tSumBetReb += userBetRebateTotal;

            console.log(`      │ ${hierStr} │ ${uidStr} │ ${rechAmtStr} │ ${betAmtStr} │ ${validAmtStr} │ ${rechRebStr} │ ${betRebStr} │`);
        });
        console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);
        const countStr = String(enrichedMembers.length - 1) + '人';
        console.log(`      │ 总计 │ ${countStr.padStart(10)} │ ${tSumRech.toFixed(2).padStart(10)} │ ${tSumBet.toFixed(2).padStart(10)} │ ${tSumValid.toFixed(2).padStart(10)} │ ${tSumRechReb.toFixed(2).padStart(10)} │ ${tSumBetReb.toFixed(2).padStart(10)} │`);
        console.log(`      └──────┴────────────┴────────────┴────────────┴────────────┴────────────┴────────────┘`);

        const sumBet = Object.values(totalBetRebate).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0) / 2; // 因为我存在了分类和层级里，属于加了两次
        const realSumBet = totalBetRebate.L1 + totalBetRebate.L2 + totalBetRebate.L3;

        finalRechargeRebate = totalRechargeRebate;
        finalFirstRechargeRebate = totalFirstRechargeRebate;
        finalBetRebateL1 = totalBetRebate.L1;
        finalBetRebateL2 = totalBetRebate.L2;
        finalBetRebateL3 = totalBetRebate.L3;
        finalSumBet = realSumBet;
        calculatedTeamLevel = finalLevelConfig.teamLevel;

        console.log(`\n   ► 团队返佣合计: ${(totalRechargeRebate + realSumBet + totalFirstRechargeRebate).toFixed(4)} 元`);
        console.log(`      └─ 充值返佣 (仅L1): ${totalRechargeRebate.toFixed(4)}`);
        if (rateFirstRecharge > 0 || totalFirstRechargeRebate > 0) {
            console.log(`      └─ 首存返佣 (仅L1直属下级, 首存×${finalLevelConfig.teamFirstTopRechargeRewardRate}%): ${totalFirstRechargeRebate.toFixed(4)}`);
        }
        console.log(`      └─ 投注返佣 : L1=${totalBetRebate.L1.toFixed(4)}, L2=${totalBetRebate.L2.toFixed(4)}, L3=${totalBetRebate.L3.toFixed(4)}`);

        let totalBonusStr = myInvitedReward > 0
            ? "邀请成功奖金+邀请任务奖金+被邀请奖金+团队返佣"
            : "邀请成功奖金+邀请任务奖金+团队返佣";
        console.log(`\n   💰 今日最终可领取(${totalBonusStr}) 约: ${(inviteRewardYesterday + inviteRewardToday + taskRewardYesterday + taskRewardToday + totalRechargeRebate + realSumBet + totalFirstRechargeRebate + myInvitedReward).toFixed(4)} 元`);
        console.log(`${'='.repeat(70)}\n`);
    }

    // 汇总"总任务奖励金额"真实口径：邀请成功奖金+邀请任务奖金+被邀请奖金+团队返佣合计
    // (后台 GetPageListInviteList.totalRewardAmount 实测把团队返佣也并入了，不是只含邀请相关三项)
    const grandTotal = totalTaskReward + finalRechargeRebate + finalSumBet + finalFirstRechargeRebate;

    // 6.1 新增：团队成员明细 (今日数据)
    console.log(`\n   ► 团队成员明细 (今日数据 - 仅统计活动):`);
    let tdSumRech = 0, tdSumBet = 0, tdSumValid = 0;
    console.log(`      ┌──────┬────────────┬────────────┬────────────┬────────────┬────────────┬────────────┐`);
    console.log(`      │ 层级 │    UID     │  充值金额  │  投注金额  │  有效投注  │  充值返佣  │  投注返佣  │`);
    console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);
    enrichedMembers.forEach(m => {
        if (m.relHier === 0) return;
        const hierStr = `L${m.relHier}`.padEnd(4);
        const uidStr = String(m.userId).padEnd(10);
        const rechAmtStr = m.today.recharge.toFixed(2).padStart(10);
        const betAmtStr = m.today.bet.totalBetAmount.toFixed(2).padStart(10);
        const validAmtStr = m.today.bet.totalValidAmount.toFixed(2).padStart(10);
        const rechRebStr = "0.00".padStart(10); // 今日返佣尚未结算，显示为 0.00
        const betRebStr = "0.00".padStart(10);

        tdSumRech += m.today.recharge;
        tdSumBet += m.today.bet.totalBetAmount;
        tdSumValid += m.today.bet.totalValidAmount;

        console.log(`      │ ${hierStr} │ ${uidStr} │ ${rechAmtStr} │ ${betAmtStr} │ ${validAmtStr} │ ${rechRebStr} │ ${betRebStr} │`);
    });
    console.log(`      ├──────┼────────────┼────────────┼────────────┼────────────┼────────────┼────────────┤`);
    const tdCountStr = String(enrichedMembers.length - 1) + '人';
    console.log(`      │ 总计 │ ${tdCountStr.padStart(10)} │ ${tdSumRech.toFixed(2).padStart(10)} │ ${tdSumBet.toFixed(2).padStart(10)} │ ${tdSumValid.toFixed(2).padStart(10)} │ ${"0.00".padStart(10)} │ ${"0.00".padStart(10)} │`);
    console.log(`      └──────┴────────────┴────────────┴────────────┴────────────┴────────────┴────────────┘`);

    // ============================================================
    // ============ V E R I F I C A T I O N  ======================
    // ============================================================
    console.log('\n【Step 7】后台接口自动化对比验证...');

    const checkTolerance = (name, actual, expected, tolerance = 5) => {
        const diff = Math.abs(actual - expected);
        if (diff <= tolerance) {
            console.log(`   ✅ [验证通过] ${name} | 计算值: ${expected.toFixed(4)} | 接口值: ${actual.toFixed(4)}`);
        } else {
            console.log(`   ❌ [验证失败] ${name} | 计算值: ${expected.toFixed(4)} | 接口值: ${actual.toFixed(4)} (误差: ${diff.toFixed(4)}，超出控制阈值5!)`);
        }
    };
    
    const checkExact = (name, actual, expected) => {
        const diff = Math.abs(actual - expected);
        if (diff === 0) {
            console.log(`   ✅ [验证通过] ${name} | 计算值: ${expected} | 接口值: ${actual}`);
        } else {
            console.log(`   ❌ [验证失败] ${name} | 计算值: ${expected} | 接口值: ${actual} (存在差异!)`);
        }
    };

    // 1. 验证 InviteList
    const inviteApi = '/api/AgentL3/GetPageListInviteList';
    const invitePayload = { userId: rootId, pageNo: 1, pageSize: 20, orderBy: 'Desc' };
    let inviteRes = sendQueryRequest(invitePayload, inviteApi, agentL3Tag, false, data.token, true);
    if (typeof inviteRes !== 'object') {
        try { inviteRes = JSON.parse(inviteRes); } catch(e) {}
    }
    
    if (inviteRes && inviteRes.list && inviteRes.list.length > 0) {
        console.log(`\n   ► 验证 InviteList (API 返回第 1 条，UID=${inviteRes.list[0].userId}):`);
        const item = inviteRes.list[0];
        checkExact('团队匹配等级(teamLevel)', item.teamLevel, calculatedTeamLevel);
        checkTolerance('总任务奖励金额', item.totalRewardAmount, grandTotal);
        checkTolerance('当月邀请成功奖金', item.inviteRewardAmount, inviteRewardYesterday + inviteRewardToday);
        checkExact('达标有效邀请人数', item.inviteRewardUserCount, validYesterdayL1Count + validTodayL1Count);
        checkTolerance('当月邀请任务奖金', item.inviteTaskRewardAmount, taskRewardYesterday + taskRewardToday);
    } else {
        console.log(`\n   ⚠️ 未能查到该用户的 InviteList 数据。`);
    }
    
    // 2. 验证 RebateList
    console.log(`\n   ► 验证昨日 RebateList (${timeRange.yesterday.dateStr} 记录):`);
    const rebateApi = '/api/AgentL3/GetPageListRebateList';
    const rebatePayload = { reportDate: timeRange.yesterday.dateStr, userId: rootId, pageNo: 1, pageSize: 20, orderBy: "Desc" };
    let rebateRes = sendQueryRequest(rebatePayload, rebateApi, agentL3Tag, false, data.token, true);
    if (typeof rebateRes !== 'object') {
        try { rebateRes = JSON.parse(rebateRes); } catch(e) {}
    }
    
    if (rebateRes && rebateRes.list && rebateRes.list.length > 0) {
        // 取本总代自己的返佣记录（按 userId 匹配，找不到再退回第一条）
        const item = rebateRes.list.find(r => Number(r.userId) === rootId) || rebateRes.list[0];
        checkTolerance('充值返佣 (L1)', item.rechargeCommission_L1, finalRechargeRebate);
        checkTolerance('一级投注返佣 (L1)', item.betCommission_L1, finalBetRebateL1);
        checkTolerance('二级投注返佣 (L2)', item.betCommission_L2, finalBetRebateL2);
        checkTolerance('三级投注返佣 (L3)', item.betCommission_L3, finalBetRebateL3);
        // 首存返佣：后台无独立字段，已并入 totalCommission，这里用 totalCommission 反推后单独核对
        const backendFirstRecharge = Number(item.totalCommission || 0)
            - Number(item.rechargeCommission_L1 || 0)
            - Number(item.betCommission_L1 || 0)
            - Number(item.betCommission_L2 || 0)
            - Number(item.betCommission_L3 || 0);
        checkTolerance('首存返佣 (L1, 由totalCommission反推)', backendFirstRecharge, finalFirstRechargeRebate);
        checkTolerance('团队总返佣合计', item.totalCommission, finalRechargeRebate + finalSumBet + finalFirstRechargeRebate);
    } else {
        console.log(`   ⚠️ 未能查到昨日(${timeRange.yesterday.dateStr}) 的 RebateList 返佣明细记录！`);
    }

    console.log(`\n${'='.repeat(70)}\n`);
}

// ============================================================
// 增强版 L3 验证：支持传入原始 L1 成员集合（解绑绑定场景专用）
// ============================================================

/**
 * 快照某个总代当前的 L1 直推成员 userId 集合
 * 在 swap 操作前调用，用于后续有效邀请计算的过滤依据
 *
 * @param {object} data       - 包含 token 的管理员数据
 * @param {number} rootUserId - 总代 userId
 * @returns {Set<number>}     - L1 成员 userId 的 Set
 */
export function snapshotL1Members(data, rootUserId) {
    const api = '/api/Agent/GetPageListAgentList';
    const payload = {
        userId: rootUserId,
        isAll: true,
        isIncludeSelfAndParent: true,
        pageNo: 1,
        pageSize: 500
    };

    let result = sendQueryRequest(payload, api, agentL3Tag, false, data.token, true);
    if (typeof result !== 'object') {
        try { result = JSON.parse(result); } catch (e) { return new Set(); }
    }

    let memberList = [];
    if (result && Array.isArray(result.list)) memberList = result.list;
    else if (result && result.data && Array.isArray(result.data.list)) memberList = result.data.list;

    // 找到 root 自身的 hierarchy 基准
    const rootRecord = memberList.find(m => m.userId === rootUserId);
    if (!rootRecord) return new Set();

    const l1Set = new Set(
        memberList
            .filter(m => (m.hierarchy - rootRecord.hierarchy) === 1)
            .map(m => m.userId)
    );

    console.log(`[L3Snapshot] 总代 ${rootUserId} 原始 L1 成员快照: ${l1Set.size} 人 → [${[...l1Set].join(', ')}]`);
    return l1Set;
}

/**
 * 增强版 L3 验证（解绑绑定场景专用）
 *
 * 与 runAgentL3Validation 的唯一区别：
 *   有效邀请计算时，只统计 originalL1Set 中的 L1 成员（即解绑绑定前的原始团队成员）
 *   返佣计算不受影响，仍按当前团队全量成员计算
 *
 * @param {object}     data          - 包含 token 的管理员数据
 * @param {number}     targetUid     - 总代 userId
 * @param {Set<number>} originalL1Set - swap 前快照的原始 L1 成员 userId 集合
 */
export function runAgentL3ValidationWithOriginalTeam(data, targetUid, originalL1Set) {
    if (!targetUid) {
        logger.error(`[${agentL3Tag}] 缺少参数: targetUid`);
        return;
    }

    const rootId = Number(targetUid);
    const timeRange = getTimeRanges();
    const hasOriginalFilter = originalL1Set && originalL1Set.size > 0;

    console.log(`\n${'='.repeat(70)}`);
    console.log(`📊 [增强版] 3级代理(AgentL3) 验证 - UID=${rootId}`);
    console.log(`   昨日时间: ${timeRange.yesterday.dateStr} | 今日时间: ${timeRange.today.dateStr}`);
    if (hasOriginalFilter) {
        console.log(`   🔒 有效邀请过滤: 仅统计原始 L1 成员 (${originalL1Set.size} 人)`);
    }
    console.log(`${'='.repeat(70)}\n`);

    // Step 1: 获取配置
    console.log('【Step 1】获取 3 级代理相关配置...');
    const configData = GetConfig(data);
    const taskConfig = GetListInviteTaskConfig(data) || [];
    const rebateLevelRates = GetListRebateLevelRate(data) || [];

    if (!configData || !taskConfig.length || !rebateLevelRates.length) {
        logger.error(`[${agentL3Tag}] 配置获取失败，终止验证流程。`);
        return;
    }

    const validInviteRecharge  = Number(configData.agentL3InviteRechargeAmount.value1) || 0;
    const validInviteBet       = Number(configData.agentL3InviteBetAmount.value1) || 0;
    const inviterReward        = Number(configData.agentL3InviteRewardAmount.value1) || 0;
    const invitedReward        = Number(configData.agentL3InvitedRewardAmount.value1) || 0;
    const inviteDayLimitCount  = configData.agentL3InviteDayLimitCount
        ? (Number(configData.agentL3InviteDayLimitCount.value1) || 999999)
        : 999999;
    // 有效邀请达标条件：mode 2=满足其一(OR)，否则(1/未配置)=同时满足(AND，老行为默认)
    const inviteConditionMode  = configData.agentL3InviteConditionMode ? String(configData.agentL3InviteConditionMode.value1) : '1';
    // 有效邀请生效游戏范围：空数组=不限(全游戏)
    const inviteBetLimitGame   = parseInviteBetLimitGame(configData);

    console.log(`   ► 有效邀请门槛: 充值 >= ${validInviteRecharge}, 投注 >= ${validInviteBet}`);
    console.log(`   ► 有效邀请达标条件: ${inviteConditionMode === '2' ? '满足其一(OR)' : '同时满足(AND)'}${inviteBetLimitGame.length ? ` | 生效游戏范围: ${JSON.stringify(inviteBetLimitGame)}` : ' | 不限游戏范围'}`);
    console.log(`   ► 每日有效邀请上限: ${inviteDayLimitCount === 999999 ? '无上限' : inviteDayLimitCount} 人`);
    console.log(`   ► 单人邀请奖金: 邀请人=${inviterReward}, 被邀请人=${invitedReward}\n`);

    // Step 2: 获取当前团队成员（用于返佣计算）
    console.log('【Step 2】获取当前团队成员列表（用于返佣计算）...');
    const agentListApi = '/api/Agent/GetPageListAgentList';
    const agentPayload = { userId: rootId, isAll: true, isIncludeSelfAndParent: true, pageNo: 1, pageSize: 500 };
    let agentResult = sendQueryRequest(agentPayload, agentListApi, agentL3Tag, false, data.token, true);
    if (typeof agentResult !== 'object') {
        try { agentResult = JSON.parse(agentResult); } catch (e) { return; }
    }

    let memberList = [];
    if (agentResult && Array.isArray(agentResult.list)) memberList = agentResult.list;
    else if (agentResult && agentResult.data && Array.isArray(agentResult.data.list)) memberList = agentResult.data.list;

    if (!memberList.length) {
        logger.error(`[${agentL3Tag}] 未获取到任何成员`);
        return;
    }

    const rootRecord = memberList.find(m => m.userId === rootId);
    if (!rootRecord) {
        logger.error(`[${agentL3Tag}] 成员列表中不包含总代本身`);
        return;
    }
    console.log(`   ✅ 当前团队成员 ${memberList.length} 人（含自身）\n`);

    // Step 2.1: 被邀请奖励
    let myInvitedReward = 0;
    console.log('【Step 2.1】计算自身是否获得被邀请奖励...');
    if (rootRecord.parentId === 0) {
        console.log(`   ► 总代账号，无被邀请奖金`);
    } else {
        const regYesterday = rootRecord.registerTime >= timeRange.yesterday.startTs && rootRecord.registerTime <= timeRange.yesterday.endTs;
        if (!regYesterday) {
            console.log(`   ► 非昨日注册，无被邀请奖金`);
        } else {
            const selfYdRecharge = getRechargeAmount(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
            const selfYdBet = getBetData(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
            const selfYdLimitedBet = getBetDataByGameLimit(data, rootId, timeRange.yesterday.startTs, timeRange.yesterday.endTs, inviteBetLimitGame);
            const selfYdValidBet = resolveInviteValidBet(selfYdBet, selfYdLimitedBet);
            const selfIsValid = selfYdRecharge > 0 && checkInviteValid(selfYdRecharge, selfYdValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);
            if (selfIsValid) {
                myInvitedReward = invitedReward;
                console.log(`   ✅ 满足被邀请条件，奖金: ${myInvitedReward}`);
            } else {
                console.log(`   ❌ 未满足被邀请条件`);
            }
        }
    }

    // Step 3: 查询 L1~L3 成员数据
    console.log('【Step 3】获取成员(L1~L3及自身) 昨日+今日 的充值与投注数据...');
    const enrichedMembers = [];
    memberList.forEach(m => {
        const relHier = m.hierarchy - rootRecord.hierarchy;
        if (relHier >= 0 && relHier <= 3) {
            enrichedMembers.push({
                ...m, relHier,
                yesterday: { recharge: 0, bet: null },
                today: { recharge: 0, bet: null },
                isValidYesterday: false,
                isValidToday: false
            });
        }
    });

    enrichedMembers.forEach((m, idx) => {
        sleep(0.5);
        if (idx % 5 === 0 && idx > 0) console.log(`   ...已查询 ${idx}/${enrichedMembers.length}人...`);

        const isRegYesterday = m.registerTime >= timeRange.yesterday.startTs && m.registerTime <= timeRange.yesterday.endTs;
        const isRegToday     = m.registerTime >= timeRange.today.startTs     && m.registerTime <= timeRange.today.endTs;

        const ydRecharge = getRechargeAmount(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
        const ydBet      = getBetData(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs);
        const ydLimitedBet = getBetDataByGameLimit(data, m.userId, timeRange.yesterday.startTs, timeRange.yesterday.endTs, inviteBetLimitGame);
        const ydValidBet = resolveInviteValidBet(ydBet, ydLimitedBet);
        m.yesterday.recharge = ydRecharge;
        m.yesterday.bet      = ydBet;
        m.yesterday.validBet = ydValidBet;
        m.isValidYesterday   = isRegYesterday && ydRecharge > 0 && checkInviteValid(ydRecharge, ydValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);

        const tdRecharge = getRechargeAmount(data, m.userId, timeRange.today.startTs, timeRange.today.endTs);
        const tdBet      = getBetData(data, m.userId, timeRange.today.startTs, timeRange.today.endTs);
        const tdLimitedBet = getBetDataByGameLimit(data, m.userId, timeRange.today.startTs, timeRange.today.endTs, inviteBetLimitGame);
        const tdValidBet = resolveInviteValidBet(tdBet, tdLimitedBet);
        m.today.recharge = tdRecharge;
        m.today.bet      = tdBet;
        m.today.validBet = tdValidBet;
        m.isValidToday   = isRegToday && tdRecharge > 0 && checkInviteValid(tdRecharge, tdValidBet, validInviteRecharge, validInviteBet, inviteConditionMode);
    });
    console.log(`   ✅ 数据查询完毕\n`);

    // Step 4: 有效邀请计算（关键：只统计原始 L1 成员）
    console.log('【Step 4】计算有效邀请奖励（仅统计原始团队 L1 成员）...');
    const l1Members = enrichedMembers.filter(m => m.relHier === 1);

    // 过滤：如果有原始快照，只算原始 L1 成员；否则全量计算（兼容无 swap 场景）
    const eligibleL1 = hasOriginalFilter
        ? l1Members.filter(m => originalL1Set.has(m.userId))
        : l1Members;

    const swappedInL1 = hasOriginalFilter
        ? l1Members.filter(m => !originalL1Set.has(m.userId))
        : [];

    if (hasOriginalFilter) {
        console.log(`   ► 当前 L1 总数: ${l1Members.length} 人`);
        console.log(`   ► 原始 L1 成员（参与有效邀请计算）: ${eligibleL1.length} 人`);
        console.log(`   ► 换入的 L1 成员（不计入有效邀请）: ${swappedInL1.length} 人 → [${swappedInL1.map(m => m.userId).join(', ')}]`);
    }

    const validYesterdayL1 = eligibleL1.filter(m => m.isValidYesterday);
    const validTodayL1     = eligibleL1.filter(m => m.isValidToday);

    const validYesterdayL1Count = Math.min(validYesterdayL1.length, inviteDayLimitCount);
    const validTodayL1Count     = Math.min(validTodayL1.length, inviteDayLimitCount);

    console.log(`   ➤ 昨日达标有效邀请 ${validYesterdayL1.length} 人 → 实际计算: ${validYesterdayL1Count} 人`);
    console.log(`   ➤ 今日达标有效邀请 ${validTodayL1.length} 人 → 实际计算: ${validTodayL1Count} 人`);

    const inviteRewardYesterday = validYesterdayL1Count * inviterReward;
    const inviteRewardToday     = validTodayL1Count * inviterReward;
    console.log(`   ► 邀请成功奖金: ${inviteRewardYesterday + inviteRewardToday} 元`);

    // Step 5: 邀请任务阶梯奖励
    console.log('\n【Step 5】计算邀请任务阶梯奖励...');
    const getTaskReward = (validCount) => {
        let total = 0;
        const sorted = [...taskConfig].sort((a, b) => a.inviteUserCount - b.inviteUserCount);
        for (const t of sorted) {
            if (validCount >= t.inviteUserCount) total += t.rewardAmount;
            else break;
        }
        return total;
    };
    const taskRewardYesterday = getTaskReward(validYesterdayL1Count);
    const taskRewardToday     = getTaskReward(validTodayL1Count);
    const totalTaskReward     = inviteRewardYesterday + inviteRewardToday + taskRewardYesterday + taskRewardToday + myInvitedReward;
    console.log(`   ► 邀请任务奖金: ${taskRewardYesterday + taskRewardToday} 元`);
    console.log(`   ► 总任务奖励: ${totalTaskReward} 元`);

    // Step 6: 团队返佣（按当前全量成员计算，不受 swap 影响）
    console.log('\n【Step 6】计算团队返佣（使用当前全量成员昨日数据）...');
    let teamPeoples = 0, teamBetAmt = 0, teamRechargeAmt = 0;
    enrichedMembers.forEach(m => {
        if (!INCLUDE_SELF && m.relHier === 0) return;
        teamPeoples++;
        teamRechargeAmt += m.yesterday.recharge;
        teamBetAmt      += m.yesterday.bet.totalValidAmount;
    });
    console.log(`   ➤ 团队人数: ${teamPeoples} | 昨日有效投注: ${teamBetAmt.toFixed(2)} | 昨日充值: ${teamRechargeAmt.toFixed(2)}`);

    let finalLevelConfig = null;
    const sortedLevels = [...rebateLevelRates].sort((a, b) => b.teamLevel - a.teamLevel);
    for (const lvl of sortedLevels) {
        if (teamPeoples >= lvl.teamPeoples && teamBetAmt >= lvl.teamBetAmount) {
            finalLevelConfig = lvl;
            break;
        }
    }

    let finalRechargeRebate = 0, finalFirstRechargeRebate = 0, finalBetRebateL1 = 0, finalBetRebateL2 = 0, finalBetRebateL3 = 0, finalSumBet = 0;
    let calculatedTeamLevel = 0;

    if (!finalLevelConfig) {
        console.log(`   ► ⚠️ 未满足任何团队等级门槛，无团队返佣`);
    } else {
        calculatedTeamLevel = finalLevelConfig.teamLevel;
        console.log(`   ► 匹配团队等级: Level ${calculatedTeamLevel}`);

        const rateRecharge = Number(finalLevelConfig.teamRechargeRewardRate) / 100;
        const rateBet      = finalLevelConfig.teamBetRewardRate;
        const rateFirstRecharge = (Number(finalLevelConfig.teamFirstTopRechargeRewardRate) || 0) / 100;
        const totalBetRebate = { L1: 0, L2: 0, L3: 0 };

        // 仅当该等级首存比例 > 0 时才查 L1 昨日首存(R1)
        if (rateFirstRecharge > 0) {
            enrichedMembers.forEach(m => {
                if (m.relHier === 1) { m.firstRechargeYd = getFirstRechargeAmount(data, m.userId, timeRange.yesterday.dateStr); sleep(0.3); }
            });
        }

        enrichedMembers.forEach(m => {
            if (m.relHier === 0) return;
            let myRechargeRebate = 0;
            if (m.relHier === 1) {
                myRechargeRebate = m.yesterday.recharge * rateRecharge;
                finalRechargeRebate += myRechargeRebate;
            }
            // 新增：直属下级(L1)首存返佣
            if (m.relHier === 1 && rateFirstRecharge > 0) {
                finalFirstRechargeRebate += (m.firstRechargeYd || 0) * rateFirstRecharge;
            }
            const b  = m.yesterday.bet.categories;
            const hl = `teamBetRewardRate_L${m.relHier}`;
            const userBetRebate =
                b.electronic.valid * ((Number(rateBet.electronic[hl]) || 0) / 100) +
                b.liveCasino.valid  * ((Number(rateBet.video[hl])      || 0) / 100) +
                b.sports.valid      * ((Number(rateBet.sports[hl])     || 0) / 100) +
                b.lottery.valid     * ((Number(rateBet.lottery[hl])    || 0) / 100) +
                b.chessCard.valid   * ((Number(rateBet.chessCard[hl])  || 0) / 100);

            if (m.relHier === 1) totalBetRebate.L1 += userBetRebate;
            if (m.relHier === 2) totalBetRebate.L2 += userBetRebate;
            if (m.relHier === 3) totalBetRebate.L3 += userBetRebate;
        });

        finalBetRebateL1 = totalBetRebate.L1;
        finalBetRebateL2 = totalBetRebate.L2;
        finalBetRebateL3 = totalBetRebate.L3;
        finalSumBet      = totalBetRebate.L1 + totalBetRebate.L2 + totalBetRebate.L3;

        console.log(`   ► 团队返佣合计: ${(finalRechargeRebate + finalSumBet + finalFirstRechargeRebate).toFixed(4)} 元`);
        console.log(`      └─ 充值返佣(L1): ${finalRechargeRebate.toFixed(4)}`);
        if (rateFirstRecharge > 0 || finalFirstRechargeRebate > 0) {
            console.log(`      └─ 首存返佣(L1直属下级, 首存×${finalLevelConfig.teamFirstTopRechargeRewardRate}%): ${finalFirstRechargeRebate.toFixed(4)}`);
        }
        console.log(`      └─ 投注返佣: L1=${finalBetRebateL1.toFixed(4)}, L2=${finalBetRebateL2.toFixed(4)}, L3=${finalBetRebateL3.toFixed(4)}`);
    }

    const grandTotal = totalTaskReward + finalRechargeRebate + finalSumBet + finalFirstRechargeRebate;
    console.log(`\n   💰 最终可领取合计: ${grandTotal.toFixed(4)} 元`);
    console.log(`${'='.repeat(70)}\n`);

    // Step 7: 后台接口对比验证
    console.log('【Step 7】后台接口自动化对比验证...');

    const checkTolerance = (name, actual, expected, tolerance = 5) => {
        const diff = Math.abs(actual - expected);
        if (diff <= tolerance) {
            console.log(`   ✅ [验证通过] ${name} | 计算值: ${expected.toFixed(4)} | 接口值: ${actual.toFixed(4)}`);
        } else {
            console.log(`   ❌ [验证失败] ${name} | 计算值: ${expected.toFixed(4)} | 接口值: ${actual.toFixed(4)} (误差: ${diff.toFixed(4)})`);
        }
    };
    const checkExact = (name, actual, expected) => {
        if (actual === expected) {
            console.log(`   ✅ [验证通过] ${name} | 计算值: ${expected} | 接口值: ${actual}`);
        } else {
            console.log(`   ❌ [验证失败] ${name} | 计算值: ${expected} | 接口值: ${actual}`);
        }
    };

    const inviteApi = '/api/AgentL3/GetPageListInviteList';
    let inviteRes = sendQueryRequest({ userId: rootId, pageNo: 1, pageSize: 20, orderBy: 'Desc' }, inviteApi, agentL3Tag, false, data.token, true);
    if (typeof inviteRes !== 'object') { try { inviteRes = JSON.parse(inviteRes); } catch(e) {} }

    if (inviteRes && inviteRes.list && inviteRes.list.length > 0) {
        const item = inviteRes.list[0];
        console.log(`\n   ► 验证 InviteList (UID=${item.userId}):`);
        checkExact('团队匹配等级', item.teamLevel, calculatedTeamLevel);
        checkTolerance('总任务奖励金额', item.totalRewardAmount, grandTotal);
        checkTolerance('邀请成功奖金', item.inviteRewardAmount, inviteRewardYesterday + inviteRewardToday);
        checkExact('达标有效邀请人数', item.inviteRewardUserCount, validYesterdayL1Count + validTodayL1Count);
        checkTolerance('邀请任务奖金', item.inviteTaskRewardAmount, taskRewardYesterday + taskRewardToday);
    } else {
        console.log(`\n   ⚠️ 未能查到 InviteList 数据`);
    }

    const rebateApi = '/api/AgentL3/GetPageListRebateList';
    let rebateRes = sendQueryRequest({ reportDate: timeRange.yesterday.dateStr, userId: rootId, pageNo: 1, pageSize: 20, orderBy: 'Desc' }, rebateApi, agentL3Tag, false, data.token, true);
    if (typeof rebateRes !== 'object') { try { rebateRes = JSON.parse(rebateRes); } catch(e) {} }

    if (rebateRes && rebateRes.list && rebateRes.list.length > 0) {
        const item = rebateRes.list.find(r => Number(r.userId) === rootId) || rebateRes.list[0];
        console.log(`\n   ► 验证昨日 RebateList (${timeRange.yesterday.dateStr}):`);
        checkTolerance('充值返佣(L1)', item.rechargeCommission_L1, finalRechargeRebate);
        checkTolerance('一级投注返佣(L1)', item.betCommission_L1, finalBetRebateL1);
        checkTolerance('二级投注返佣(L2)', item.betCommission_L2, finalBetRebateL2);
        checkTolerance('三级投注返佣(L3)', item.betCommission_L3, finalBetRebateL3);
        // 首存返佣：后台无独立字段，已并入 totalCommission，用 totalCommission 反推核对
        const backendFirstRecharge = Number(item.totalCommission || 0)
            - Number(item.rechargeCommission_L1 || 0)
            - Number(item.betCommission_L1 || 0)
            - Number(item.betCommission_L2 || 0)
            - Number(item.betCommission_L3 || 0);
        checkTolerance('首存返佣(L1, 由totalCommission反推)', backendFirstRecharge, finalFirstRechargeRebate);
        checkTolerance('团队总返佣', item.totalCommission, finalRechargeRebate + finalSumBet + finalFirstRechargeRebate);
    } else {
        console.log(`   ⚠️ 未能查到昨日 RebateList 数据`);
    }

    console.log(`\n${'='.repeat(70)}\n`);
}
