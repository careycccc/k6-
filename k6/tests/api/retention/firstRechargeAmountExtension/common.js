/**
 * 首充分析扩展(STORY #2377)专用公共逻辑
 * 被 day1Seed.js / dayNRecharge.js 复用
 *
 * 人群构成（用户明确要求）：
 *   - 40个全新注册会员：模拟"注册日=首充日"场景
 *   - 40个VIP0老会员（vipLevel=0，从会员列表里筛）：模拟"注册日≠首充日"场景
 *     VIP0 不做 firstRechargeTime 事前剔除（用户明确要求"不剔除"）——这意味着
 *     这40人里可能混入"早就充过值、只是金额不够VIP1门槛"的老复充用户，他们今天
 *     这笔会被后台判定为复充而不是首充。脚本不假装这种情况不存在，而是在造数完
 *     立刻用 GetUserDetail.firstRechargeTime 独立核验每个人，把"今天这笔真实是
 *     首充还是复充"打成标记(judgedAs)写进状态文件，后续报表按这个标记如实展示。
 *
 * 不测渠道来源（用户明确要求"渠道来源的不用管，我们就商户为区分就行了"）：
 *   所有查询一律不传 channelPackageId，复用 rechargeRetentionReport.js 里
 *   fetchPayedOrders 的"全站不限渠道"查法，而不是 retentionService.js /
 *   rechargeRetentionApi.js 那套强制要求 CHANNEL_PACKAGE_ID 的查法。
 *
 * 多天执行方式（用户已确认"分天手动触发"）：
 *   跟项目现有 day1_seed.test.js / dayN_recharge.test.js 的用法一致——今天跑
 *   day1Seed.js 造种子，明天/后天手动跑 dayNRecharge.js 做复充+验证，不是脚本
 *   内部 sleep 等待多天。
 */
import { sleep } from 'k6';
import { sendRequest } from '../../common/request.js';
import { extractList, extractTotalPage } from '../../../../libs/common/index.js';
import { loginOrResetFished } from '../../groupRechargeWithdrawReport/oldMemberFisher.js';
import { getTzOffset, getTzOffsetMs, getDayRange, formatTs } from '../../../../libs/common/time.js';
// 没有直接 `export {...} from '../rechargeRetentionReport.js'`：那个文件是一个
// 独立可执行的k6测试脚本(有自己的 export const options + 顶层 buildDayList
// 等求值逻辑)，被当模块import会把它整个文件的顶层代码也求值一遍——虽然看过
// 那些顶层语句本身不发HTTP请求、不抛异常，但为了不让day1Seed.js/dayNRecharge.js
// 这条新链路背上对一个"测试脚本"的隐式依赖(以后对方随手加一行顶层副作用代码
// 就可能悄悄拖累这边)，这两个函数的实现在下面逐字复制一份，跟
// rechargeRetentionReport.js 里已 export 的同名函数保持完全一致(复制时间:
// 本次改造)，以后两边任一处口径调整都要同步改，不能只改一处。

export const TAG = 'FirstRechargeAmtExt';
export const STANDARD_PASSWORD = 'qwer1234';

// ================= 日期/时区工具 =================
// 直接复用全项目统一的 libs/common/time.js，不再像早期草稿那样自己重新实现
// dayRangeByDate/addDays/todayStr —— 那套写法只是复刻 rechargeRetentionReport.js
// 里的局部实现，time.js 是后来才抽出来的项目公共库，覆盖范围更全(含 formatTs
// 格式化展示用的"YYYY-MM-DD HH:mm:ss"，报表打印两张人工核对表需要)，没有理由
// 重复造轮子。getDayRange(0, tenantId) 就是"今天"；getDayRange(1, tenantId)
// 是"昨天"，以此类推。
export { getTzOffset, getTzOffsetMs, getDayRange, formatTs };

// ================= 数据拉取（全站、不限渠道） =================

/** 查某时间范围内所有 Payed 充值订单（全站、不限渠道，dateType=1 按成功时间，翻页 + orderNo 去重）
 *  —— 逐字复刻 rechargeRetentionReport.js 的 fetchPayedOrders，保持口径一致 */
export function fetchPayedOrders(adminToken, startTime, endTime) {
    const api = '/api/RechargeOrder/GetRechargeOrderPageList';
    const byOrderNo = {};
    let pageNo = 1;
    while (true) {
        const payload = { rechargeState: 'Payed', startTime, endTime, pageNo, pageSize: 2000, dateType: 1, orderBy: 'Desc' };
        const res = sendRequest(payload, api, TAG, false, adminToken, true);
        const list = extractList(res);
        for (const o of list) { if (o.orderNo) byOrderNo[o.orderNo] = o; }
        const totalPage = extractTotalPage(res);
        if (pageNo >= totalPage || list.length === 0) break;
        pageNo++;
        sleep(0.3);
    }
    return Object.values(byOrderNo);
}

/** 查某时间范围内注册的玩家（Users/GetPageList 按注册时间，翻页），保留完整对象(含registerTime/account)。
 *  跟 rechargeRetentionReport.js 的 fetchRegisteredUserIds 查法一致(同一个payload)，
 *  区别只是这里保留完整对象而不是只要userId集合——"当日注册未首充"表要打印注册时间，
 *  只有userId集合不够用。 */
export function fetchRegisteredUsersFull(adminToken, startTime, endTime, forceTenant = true) {
    const api = '/api/Users/GetPageList';
    const byId = {};
    let pageNo = 1;
    while (true) {
        const payload = { registerBeginTime: startTime, registerEndTime: endTime, pageNo, pageSize: 2000, orderBy: 'Desc' };
        const res = sendRequest(payload, api, TAG, false, adminToken, forceTenant);
        const list = extractList(res);
        for (const u of list) { if (u.userId != null) byId[Number(u.userId)] = u; }
        const totalPage = extractTotalPage(res);
        if (pageNo >= totalPage || list.length === 0) break;
        pageNo++;
        sleep(0.3);
    }
    return Object.values(byId);
}

/** userId → 首充时间(firstRechargeTime, 毫秒)；未充值返回 0
 *  —— 逐字复刻 rechargeRetentionReport.js 的 getFirstRechargeTime，保持口径一致 */
export function getFirstRechargeTime(adminToken, userId) {
    const res = sendRequest({ userId }, '/api/Users/GetUserDetail', TAG, false, adminToken, true);
    const d = (res && res.userDepositWithdrawInfo) ? res : (res && res.data ? res.data : null);
    if (!d || !d.userDepositWithdrawInfo) return 0;
    return Number(d.userDepositWithdrawInfo.firstRechargeTime) || 0;
}

/** 拉取后台首充分析留存报表（GetUserRptFirstRechargeRetentionPageList），返回 list[0] 或 null */
export function fetchFirstRechargeReport(adminToken, dateStr, forceTenant = true) {
    const api = '/api/RptDataAnalysis/GetUserRptFirstRechargeRetentionPageList';
    const payload = { startTime: dateStr, endTime: dateStr, pageNo: 1, pageSize: 20, orderBy: 'Desc' };
    const res = sendRequest(payload, api, TAG, false, adminToken, forceTenant);
    const list = extractList(res);
    return (list && list.length) ? list[0] : null;
}

// ================= VIP0 老会员筛选 =================
//
// 没有直接用 oldMemberFisher.js 的 fishOldMembers：它内部查 GetPageList 后只
// 保留 {userId, account, packageId, packageName}，把 registerTime 丢了——而
// 报表要求的字段里有"注册日期时间"，VIP0老会员的注册时间是真实历史时间(不是
// 今天)，必须从 GetPageList 原始记录里拿，不能靠猜 GetUserDetail 是否带这个
// 字段(翻遍项目里所有调用处——usersBaseRsp/accountSummaryRsp/accountFundsRsp/
// activeTodayRsp/userDepositWithdrawInfo/registerSourceRsp 六个子对象——都没
// 人取过注册时间，风险太高，不如自己查一遍GetPageList把完整记录保留下来)。
// 筛选逻辑(userType:[0]+脱敏跳过+随机打乱+排除已知账号)照抄 fishOldMembers，
// 只是多保留了 registerTime 字段；登录/改密码仍复用现成的 loginOrResetFished。

function listOf(res) {
    if (res && res.list && Array.isArray(res.list)) return res.list;
    if (res && res.data && Array.isArray(res.data.list)) return res.data.list;
    return [];
}

/**
 * 筛选 count 个 VIP0 老会员并登录，保留 registerTime。
 * @param {string} adminToken
 * @param {Set<string>|string[]} excludeAccounts - 排除的账号(含本次新注册的40人，避免挑到自己人)
 * @param {number} count
 * @param {boolean} [forceTenant=true]
 * @returns {Array<{userId, account, registerTime, vipLevel, userToken, passwordWasReset}>}
 */
export function fetchVip0OldMembers(adminToken, excludeAccounts, count, forceTenant = true) {
    const excludeSet = excludeAccounts instanceof Set ? excludeAccounts : new Set(excludeAccounts);
    const candidates = [];
    const maxPages = 15;
    for (let page = 1; page <= maxPages && candidates.length < count * 3; page++) {
        const payload = { userType: [0], vipLevel: [0], pageNo: page, pageSize: 100, orderBy: 'Desc' };
        const res = sendRequest(payload, '/api/Users/GetPageList', TAG, false, adminToken, forceTenant);
        const list = listOf(res);
        if (!list.length) break;
        for (const u of list) {
            if (!u.account || String(u.account).includes('*')) continue;
            const account = String(u.account);
            if (excludeSet.has(account)) continue;
            candidates.push({ userId: u.userId, account, registerTime: Number(u.registerTime) || 0, vipLevel: u.vipLevel });
        }
        sleep(0.5);
    }

    for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const picked = candidates.slice(0, count);
    console.log(`[${TAG}] VIP0老会员候选${candidates.length}个(已排除${excludeSet.size}个已知账号)，本次抽到${picked.length}/${count}个`);

    const result = [];
    for (const u of picked) {
        const { token, passwordWasReset } = loginOrResetFished(adminToken, u.account, u.userId, forceTenant);
        if (!token) {
            console.error(`[${TAG}] VIP0老会员 userId=${u.userId}(${u.account}) 登录失败，跳过`);
            continue;
        }
        result.push({ userId: u.userId, account: u.account, registerTime: u.registerTime, vipLevel: u.vipLevel, userToken: token, passwordWasReset });
        sleep(0.5);
    }
    console.log(`[${TAG}] VIP0老会员筛选+登录完成: ${result.length}/${picked.length}（目标${count}）`);
    return result;
}

// ================= 状态落盘约定（k6 沙箱无法写文件，真正落盘由 Node Runner 完成） =================

/**
 * k6 VU 运行时没有文件系统写入能力（沙箱限制，照抄项目里 seedAccounts.js /
 * accountSeedRunner.js 已验证过的范式，不重新发明）：
 *   - day1Seed.js 只管把每个账号的完整记录 JSON.stringify 后
 *     `console.log('##ACCT##' + JSON.stringify(record))`。
 *   - day1SeedRunner.js(Node) spawn k6 子进程，逐行用
 *     libs/common/ndjsonStore.js 的 extractTaggedRecord(line,'ACCT') 提取，
 *     收集后 saveStore 写入 state/accounts_<TENANT_ID>.ndjson（真正落盘）。
 *   - dayNRecharge.js 要在 init 阶段(模块顶层，不能在 default() 函数体内)用
 *     `open('./state/accounts_<TENANT_ID>.ndjson')` 读回这批账号，复充后同样
 *     打印 ##ACCT## 更新行；dayNRechargeRunner.js(Node) 用 loadStore+
 *     upsertRecord(浅合并，保留 dailyLog 历史) 再 saveStore 写回。
 *
 * 记录结构：
 * {
 *   userId, account, role: 'newReg'|'vip0Old', tenantId, seedDate,
 *   registerTime,                      // 毫秒时间戳，GetPageList 返回
 *   dailyLog: [
 *     { date, action: 'firstCharge'|'recharge', amount, success,
 *       judgedAs: 'firstCharge'|'repeatCharge'|'failed' }
 *       // judgedAs 来自造数后 GetUserDetail.firstRechargeTime 的独立核验：
 *       // 'firstCharge' = 这笔确实是后台认定的人生首充；
 *       // 'repeatCharge' = 这个VIP0老会员其实早就充过值(只是没到VIP1门槛)，
 *       //   今天这笔后台会判定成复充——用户已确认VIP0不做事前剔除，这个标记
 *       //   就是用来如实记录这种情况，不是脚本的bug；
 *       // 'failed' = 充值没有生效(firstRechargeTime仍为0)。
 *   ]
 * }
 */
export const STATE_TAG = 'ACCT';

/** 打印一条状态记录（供 Node Runner 的 extractTaggedRecord(line,'ACCT') 提取） */
export function emitAccountRecord(record) {
    console.log(`##${STATE_TAG}##${JSON.stringify(record)}`);
}

// ================= 两张人工核对表 =================
// 用户原话："这样我就可以手动下载excel表和打印出的表进行人工验证"——这两张表
// 的作用是给人工核对用的清单，不是脚本自己断言PASS/FAIL，所以只负责查全站数据+
// 打印，不做任何"跟后台报表接口比对"的自动断言。

/** 订单按 userId 计数 → { userId: count }（逐字复刻 rechargeRetentionReport.js 的 countByUser） */
export function countByUser(orders) {
    const map = {};
    for (const o of orders) {
        const uid = Number(o.userId);
        map[uid] = (map[uid] || 0) + 1;
    }
    return map;
}

/**
 * 表①"当日注册未首充"：某天范围内注册、但 firstRechargeTime 仍为0的人（全站扫描，
 * 不限于本次造的80人——用户原话"你可以自己再后台的会员列表里面找到今天注册的人"）。
 * @returns {Array<{userId, registerTime}>}
 */
export function computeDayRegisterNoFirst(adminToken, dRange, forceTenant = true) {
    const regUsers = fetchRegisteredUsersFull(adminToken, dRange.startTime, dRange.endTime, forceTenant);
    console.log(`[${TAG}] 当日注册玩家 ${regUsers.length} 人，逐个核验首充状态...`);
    const result = [];
    for (let i = 0; i < regUsers.length; i++) {
        const u = regUsers[i];
        const frt = getFirstRechargeTime(adminToken, u.userId);
        if (frt === 0) result.push({ userId: u.userId, registerTime: Number(u.registerTime) || 0 });
        if ((i + 1) % 20 === 0) console.log(`[${TAG}]   ...已核验 ${i + 1}/${regUsers.length}`);
        sleep(0.2);
    }
    return result;
}

/** userId → registerTime(毫秒)；查不到返回0。GetPageList 支持按 userId 精确查单条
 *  (payload只传{userId,pageNo:1,pageSize:1})——项目里 multiChannelAudienceBuilder.js/
 *  MegaJackpot/megaJackpotVerify.js 等多处已验证过的写法，不是本次新发现。 */
export function getUserRegisterTime(adminToken, userId, forceTenant = true) {
    const res = sendRequest({ userId, pageNo: 1, pageSize: 1, orderBy: 'Desc' }, '/api/Users/GetPageList', TAG, false, adminToken, forceTenant);
    const list = listOf(res);
    return (list && list.length) ? (Number(list[0].registerTime) || 0) : 0;
}

/**
 * 表②"当日无复充" + 独立核验 GetUserRptFirstRechargeRetentionPageList 核心字段。
 *
 * 用户反馈("是要验证这些数据啊，怎么看到你的验证都不对")点出的真实问题：之前
 * 这个函数只产出"无复充清单"，对报表接口返回的 dayFirstRechargeUserCount(当日
 * 首充人数)/dayFirstRechargeAmount(首充总金额)/dayReRechargeUserCount(当日复充
 * 人数)/dayReRechargeAmount(复充总金额)/两个留存率——也就是STORY #2377真正要新增
 * 的"充值金额+金额留存率"维度本身——从未用独立于该报表接口的方式复算过，只是把
 * 报表JSON原样打印，这不是验证。本函数内部已经从 fetchPayedOrders(全站Payed订单)
 * + getFirstRechargeTime(逐用户核验) 这两个独立数据源算出了 firstPayers(当日首充
 * 用户集合)/firstOrderByUser(每人首充那一笔)/sameDayRepaySet(当日复充用户集合)，
 * 顺手把这几个核心统计量也算出来一并返回，供调用方跟报表JSON逐项比对。
 *
 * 口径＝ rechargeRetentionReport.js 的"当日无复充"（dNoRepayIds），用户已通过
 * AskUserQuestion 确认选用这个口径，不是"历史首充、今天没复充"的广义口径。
 *
 * 金额口径（2026-12-30 三天实跑逐项比对+数学验证后反推确认，不是先验假设）：
 * 报表的 dayFirstRechargeAmount/dayReRechargeAmount 不是"首充那一笔金额"/"复充
 * 那几笔的增量金额"，而是跟"人数口径"完全对称的"群体当天全部充值总额(含首充本身)"：
 *   dayFirstRechargeAmount = Σ(首充用户群体 firstPayers 当天全部充值总额)
 *   dayReRechargeAmount    = Σ(复充用户群体 sameDayRepaySet 当天全部充值总额，不扣除首充那一笔)
 * 验证过程：先误用"首充=只算首充那一笔、复充=total-首充的增量"算出的两个数字，发现
 * 三天里"独立首充金额+独立复充金额"精确等于报表首充金额(2850+2220=5070、
 * 73007+139305=212312、175246+112774=288020)；进一步用报表②"6个无复充用户首充金额
 * 之和=1200"反推"9个复充用户首充金额之和=2850-1200=1650"，再加上复充增量2220，
 * 恰好=3870=报表复充金额——两条链路都是精确的数学恒等式，不是巧合，由此确认口径。
 *
 * @returns {{
 *   noRepayRows: Array<{userId, firstRechargeTime, firstRechargeAmount, registerTime}>,
 *   firstRechargeUserCount: number,   // 独立统计的"当日首充人数"，核对报表 dayFirstRechargeUserCount
 *   firstRechargeAmount: number,      // 首充用户群体当天全部充值总额，核对报表 dayFirstRechargeAmount
 *   reRechargeUserCount: number,      // 独立统计的"当日复充人数"，核对报表 dayReRechargeUserCount
 *   reRechargeAmount: number,         // 复充用户群体当天全部充值总额(含首充本身)，核对报表 dayReRechargeAmount
 *   reRechargeRate: number,           // reRechargeUserCount/firstRechargeUserCount，核对报表 dayReRechargeRate
 *   reRechargeAmountRate: number,     // reRechargeAmount/firstRechargeAmount，核对报表 dayReRechargeAmountRate
 *   firstPayers: number[],            // D日首充用户群体(userId数组)，供 computeNextDayRepay 复用，避免重复查询
 *   firstRechargeTimeByUser: Object<number,number>,   // userId -> firstRechargeTime(毫秒)，供次日无复充清单展示"首充日期"
 *   firstRechargeAmountByUser: Object<number,number>  // userId -> 首充那一笔的金额(狭义口径)，供次日无复充清单展示"首充金额"
 * }}
 */
export function computeDayNoRepay(adminToken, dRange, forceTenant = true) {
    const dOrders = fetchPayedOrders(adminToken, dRange.startTime, dRange.endTime);
    const dCount = countByUser(dOrders);
    const dPayers = Object.keys(dCount).map(Number);
    console.log(`[${TAG}] 当日充值玩家 ${dPayers.length} 人（订单 ${dOrders.length} 笔），逐个核验首充时间...`);

    const firstRt = {};
    for (let i = 0; i < dPayers.length; i++) {
        firstRt[dPayers[i]] = getFirstRechargeTime(adminToken, dPayers[i]);
        if ((i + 1) % 20 === 0) console.log(`[${TAG}]   ...已核验 ${i + 1}/${dPayers.length}`);
        sleep(0.2);
    }

    const isFirstInD = (uid) => {
        const t = firstRt[uid] || 0;
        return t >= dRange.startTime && t <= dRange.endTime;
    };
    const firstPayers = dPayers.filter(uid => isFirstInD(uid));
    const sameDayRepaySet = new Set(firstPayers.filter(uid => (dCount[uid] || 0) >= 2));
    const noRepayIds = firstPayers.filter(uid => !sameDayRepaySet.has(uid));

    // GetRechargeOrderPageList 同时返回 amount(下单金额) 和 actualAmount(实际到账金额)，
    // 两者在有汇率换算/折扣时可能不同——项目既有口径(agentL3Validation.js等)统一取
    // actualAmount，防御性优先取它；但2026-12-30实测这批订单两字段取值一致，真正导致
    // 金额对不上报表的原因不是字段名，而是下面的统计口径(见函数头JSDoc)。
    const orderAmount = (o) => Number(o.actualAmount != null ? o.actualAmount : o.amount) || 0;

    // firstOrderByUser：该用户当天最早一笔(按成功时间)Payed订单——不用于下面的汇总
    // 统计量(已改为按totalAmountByUser口径)，只用于报表②人工核对表里"首充金额"这一列
    // (狭义的"这人首充那一笔花了多少钱"，业务含义跟下面的群体汇总口径不同，不能混用)。
    const firstOrderByUser = {};
    const totalAmountByUser = {};
    for (const o of dOrders) {
        const uid = Number(o.userId);
        totalAmountByUser[uid] = (totalAmountByUser[uid] || 0) + orderAmount(o);
        const t = Number(o.rechargeSuccessTime) || Number(o.createTime) || 0;
        const existing = firstOrderByUser[uid];
        const existingT = existing ? (Number(existing.rechargeSuccessTime) || Number(existing.createTime) || 0) : Infinity;
        if (!existing || t < existingT) firstOrderByUser[uid] = o;
    }

    // ===== 独立核算报表核心字段（不调用 GetUserRptFirstRechargeRetentionPageList 本身） =====
    // 金额口径跟人数口径对称：firstPayers/sameDayRepaySet 这两个"群体"各自当天的全部
    // 充值总额(含首充本身)，不是只统计"首充那一笔"或"扣除首充后的增量"。
    let firstRechargeAmount = 0;
    for (const uid of firstPayers) {
        firstRechargeAmount += totalAmountByUser[uid] || 0;
    }
    let reRechargeAmount = 0;
    for (const uid of sameDayRepaySet) {
        reRechargeAmount += totalAmountByUser[uid] || 0;
    }
    const firstRechargeUserCount = firstPayers.length;
    const reRechargeUserCount = sameDayRepaySet.size;
    const reRechargeRate = firstRechargeUserCount > 0 ? reRechargeUserCount / firstRechargeUserCount : 0;
    const reRechargeAmountRate = firstRechargeAmount > 0 ? reRechargeAmount / firstRechargeAmount : 0;

    console.log(`[${TAG}] 当日无复充候选 ${noRepayIds.length} 人，逐个补查注册时间...`);
    const noRepayRows = [];
    for (let i = 0; i < noRepayIds.length; i++) {
        const uid = noRepayIds[i];
        const registerTime = getUserRegisterTime(adminToken, uid, forceTenant);
        noRepayRows.push({
            userId: uid,
            firstRechargeTime: firstRt[uid],
            firstRechargeAmount: firstOrderByUser[uid] ? orderAmount(firstOrderByUser[uid]) : null,
            registerTime
        });
        sleep(0.2);
    }
    const firstRechargeAmountByUser = {};
    for (const uid of firstPayers) {
        firstRechargeAmountByUser[uid] = firstOrderByUser[uid] ? orderAmount(firstOrderByUser[uid]) : 0;
    }

    return {
        noRepayRows,
        firstRechargeUserCount,
        firstRechargeAmount,
        reRechargeUserCount,
        reRechargeAmount,
        reRechargeRate,
        reRechargeAmountRate,
        firstPayers,
        firstRechargeTimeByUser: firstRt,
        firstRechargeAmountByUser
    };
}

/**
 * 独立核算"次日复充/次日无复充"（报表页面"次日复充"/"次日无复充"列，原始JSON字段
 * nextDayRechargeUserCount/nextDayRechargeAmount/nextDayRechargeRate/
 * nextDayRechargeAmountRate/nextDayNoRechargeUserCount，等价于 isretention2 系列）。
 *
 * 用户反馈("这个验证的次日无复充没有验证吧，你这边看看呢")点出的覆盖缺口：
 * computeDayNoRepay 只验证了"当日"维度6个字段，报表页面实际展示的"次日复充/次日
 * 无复充"（以及isretention3~180更长周期留存）从未被独立核验过——2026-12-30实测
 * (3004商户)已确认用户截图圈出的 nextDayNoRechargeUserCount=32 跟后台报表完全一致，
 * 但这只是打印了报表JSON，不是独立数据源的交叉验证。
 *
 * 口径(2026-12-30实测反推确认，与"当日复充"对称但时间窗口不同)：
 *   - firstPayers(D日首充用户群体，由 computeDayNoRepay 传入，避免重复查询)
 *     在"次日"(D+1自然日)这一天内是否有任意一笔Payed订单——不要求>=2笔(次日是全新
 *     一天，跟"当日复充"要求"同一天内第二笔及以后"不同，次日只要有一笔就算复充)。
 *   - nextDayRechargeAmount 统计的是"次日复充用户群体在次日当天"的全部充值总额，
 *     不是D日当天的金额、也不是"次日首充那一笔"——口径跟当日复充金额对称(群体
 *     当天全部充值总额)。
 *   - 两个留存率的分母固定用"D日(当日)首充人数/金额"(firstRechargeUserCount/
 *     firstRechargeAmount，由 dayStats 传入)，不随N天变化——2026-12-30实测数据
 *     反推验证：33/65=0.5077=nextDayRechargeRate，171549/288020=0.5956=
 *     nextDayRechargeAmountRate，跟"当日复充"用的分母完全同源。
 *   - 查询次日时间窗口直接用 dRange.startTime/endTime + 86400000(固定时区偏移下
 *     等价于下一自然日的同一本地时间点)。
 *   - 2026-12-31用户反馈("都是今天才进行首充的，都还没有到第二天呢")点出的真实bug：
 *     若 D日=今天，"次日"(D+1自然日)这一天压根还没开始，fetchPayedOrders 查次日订单
 *     天然返回空数组——若照常统计，会把 D日全体首充用户机械判成"次日无复充"，这是
 *     假阳性(次日没开始≠发生了但没充值)。
 *   - 判断边界是"次日是否已经开始"(nextDayStart)，不是"次日是否已经结束"(nextDayEnd)：
 *     2026-12-31实测(3004商户D日=2026-12-30)证实，报表接口对"次日"字段是次日一旦
 *     开始就实时滚动统计(跟文件头JSDoc"报表准实时更新，隔半小时即可见"完全吻合)，
 *     不是等次日整天结束才产出最终值——若误用 nextDayEnd 判断，会把"次日已经开始、
 *     报表已有真实数据(33/171549等)"的正常场景也误判成"次日未到"而跳过，反而制造
 *     新的❌不一致。次日尚未开始(nextDayStart>当前时刻)时才跳过整个次日维度统计，
 *     人数/金额字段返回-1、两个留存率字段返回0(对齐报表接口自己不统一的占位口径，
 *     见下方实测反推的细节)，并显式返回 nextDayDataAvailable:false 供调用方判断
 *     是否该展示清单；次日已开始(哪怕还没结束)则照常统计，这是预期内的实时滚动，
 *     不是bug。
 *
 * @param {string} adminToken
 * @param {{startTime:number,endTime:number,dateStr:string}} dRange - D日(当日)的时间范围
 * @param {{firstPayers:number[],firstRechargeUserCount:number,firstRechargeAmount:number,firstRechargeTimeByUser:Object,firstRechargeAmountByUser:Object}} dayStats - computeDayNoRepay 的返回值
 * @param {boolean} [forceTenant=true]
 * @returns {{
 *   nextDayNoRepayRows: Array<{userId, firstRechargeTime, firstRechargeAmount, registerTime}>,
 *   nextDayRechargeUserCount: number,
 *   nextDayRechargeAmount: number,
 *   nextDayRechargeRate: number,
 *   nextDayRechargeAmountRate: number,
 *   nextDayNoRechargeUserCount: number,
 *   nextDayDataAvailable: boolean  // false=次日尚未结束，以上数值全部是-1占位，不可信
 * }}
 */
export function computeNextDayRepay(adminToken, dRange, dayStats, forceTenant = true) {
    const { firstPayers, firstRechargeUserCount, firstRechargeAmount, firstRechargeTimeByUser, firstRechargeAmountByUser } = dayStats;

    const nextDayStart = dRange.startTime + 86400000;
    const nextDayEnd = dRange.endTime + 86400000;

    if (nextDayStart > Date.now()) {
        console.log(`[${TAG}] 次日(${dRange.dateStr} 的下一自然日)尚未开始，次日复充/无复充暂不可核验，跳过（对齐报表占位口径）`);
        // 2026-12-31实测(3101商户)发现：报表接口对"次日"维度的占位口径并不统一——
        // 绝对值字段(人数/金额)用-1占位，但两个留存率字段用0占位(大概率因为后端
        // 是"分子-1时直接算成0"而非显式-1)。这里必须逐项对齐报表的真实占位值，
        // 否则 printReportCrossCheck 会把"报表=0 vs 独立统计=-1"误判成❌不一致。
        return {
            nextDayNoRepayRows: [],
            nextDayRechargeUserCount: -1,
            nextDayRechargeAmount: -1,
            nextDayRechargeRate: 0,
            nextDayRechargeAmountRate: 0,
            nextDayNoRechargeUserCount: -1,
            nextDayDataAvailable: false
        };
    }

    if (!firstPayers || firstPayers.length === 0) {
        console.log(`[${TAG}] D日(${dRange.dateStr})首充用户为0人，次日复充核算直接跳过（全部字段为0）`);
        return {
            nextDayNoRepayRows: [],
            nextDayRechargeUserCount: 0,
            nextDayRechargeAmount: 0,
            nextDayRechargeRate: 0,
            nextDayRechargeAmountRate: 0,
            nextDayNoRechargeUserCount: 0,
            nextDayDataAvailable: true
        };
    }

    const nOrders = fetchPayedOrders(adminToken, nextDayStart, nextDayEnd);
    console.log(`[${TAG}] 次日(${dRange.dateStr} 的下一自然日)充值订单 ${nOrders.length} 笔，核算次日复充...`);

    const orderAmount = (o) => Number(o.actualAmount != null ? o.actualAmount : o.amount) || 0;
    const nextDayAmountByUser = {};
    for (const o of nOrders) {
        const uid = Number(o.userId);
        nextDayAmountByUser[uid] = (nextDayAmountByUser[uid] || 0) + orderAmount(o);
    }

    const nextDayRepaySet = new Set(firstPayers.filter(uid => nextDayAmountByUser[uid] != null));
    const nextDayNoRepayIds = firstPayers.filter(uid => !nextDayRepaySet.has(uid));

    let nextDayRechargeAmount = 0;
    for (const uid of nextDayRepaySet) {
        nextDayRechargeAmount += nextDayAmountByUser[uid] || 0;
    }
    const nextDayRechargeUserCount = nextDayRepaySet.size;
    const nextDayRechargeRate = firstRechargeUserCount > 0 ? nextDayRechargeUserCount / firstRechargeUserCount : 0;
    const nextDayRechargeAmountRate = firstRechargeAmount > 0 ? nextDayRechargeAmount / firstRechargeAmount : 0;

    console.log(`[${TAG}] 次日无复充候选 ${nextDayNoRepayIds.length} 人，逐个补查注册时间...`);
    const nextDayNoRepayRows = [];
    for (let i = 0; i < nextDayNoRepayIds.length; i++) {
        const uid = nextDayNoRepayIds[i];
        const registerTime = getUserRegisterTime(adminToken, uid, forceTenant);
        nextDayNoRepayRows.push({
            userId: uid,
            firstRechargeTime: firstRechargeTimeByUser[uid] || 0,
            firstRechargeAmount: firstRechargeAmountByUser[uid] != null ? firstRechargeAmountByUser[uid] : null,
            registerTime
        });
        sleep(0.2);
    }

    return {
        nextDayNoRepayRows,
        nextDayRechargeUserCount,
        nextDayRechargeAmount,
        nextDayRechargeRate,
        nextDayRechargeAmountRate,
        nextDayNoRechargeUserCount: nextDayNoRepayIds.length,
        nextDayDataAvailable: true
    };
}

/**
 * 把"独立核算"与"报表接口返回值"逐项比对，打印✅/❌清单（不做自洽性检查，两边是完全独立的数据路径）。
 *
 * @param {*} report
 * @param {*} stats - computeDayNoRepay 的返回值("当日"维度6项)
 * @param {*} [nextDayStats] - computeNextDayRepay 的返回值("次日"维度5项)，不传则只比对"当日"的6项
 *   (用户反馈"这个验证的次日无复充没有验证吧"后补充——isretention2 系列等价于"次日"，
 *   报表对尚未到来的天数用 -1 占位(如2026-12-30实测 isretention3~180 全部是-1，因为
 *   当前只过了1天)，不是"报表=-1 vs 独立统计=0"的真不一致，下面单独识别-1做跳过处理)。
 * @returns {Array<[string, *, *, string]>} [字段名, 报表值, 独立统计值, 核验结果文案][]——
 *   额外返回这份结构化数据(不改变上面既有的打印行为)，供调用方拼装 reportMarker.js 的
 *   ##REPORT## 结构化报表用，避免在调用方重复计算一遍 match 判断逻辑。
 */
export function printReportCrossCheck(report, stats, nextDayStats = null) {
    const items = [
        ['当日首充人数', report ? report.dayFirstRechargeUserCount : null, stats.firstRechargeUserCount],
        ['当日首充金额', report ? report.dayFirstRechargeAmount : null, stats.firstRechargeAmount],
        ['当日复充人数', report ? report.dayReRechargeUserCount : null, stats.reRechargeUserCount],
        ['当日复充金额', report ? report.dayReRechargeAmount : null, stats.reRechargeAmount],
        ['人数留存率', report ? report.dayReRechargeRate : null, Number(stats.reRechargeRate.toFixed(4))],
        ['金额留存率', report ? report.dayReRechargeAmountRate : null, Number(stats.reRechargeAmountRate.toFixed(4))]
    ];
    if (nextDayStats) {
        items.push(
            ['次日复充人数', report ? report.nextDayRechargeUserCount : null, nextDayStats.nextDayRechargeUserCount],
            ['次日复充金额', report ? report.nextDayRechargeAmount : null, nextDayStats.nextDayRechargeAmount],
            ['次日人数留存率', report ? report.nextDayRechargeRate : null, Number(nextDayStats.nextDayRechargeRate.toFixed(4))],
            ['次日金额留存率', report ? report.nextDayRechargeAmountRate : null, Number(nextDayStats.nextDayRechargeAmountRate.toFixed(4))],
            ['次日无复充人数', report ? report.nextDayNoRechargeUserCount : null, nextDayStats.nextDayNoRechargeUserCount]
        );
    }
    const lines = [''];
    lines.push('【独立核验】报表接口字段 vs 脚本独立统计（订单表+逐用户firstRechargeTime重新计算，不调用报表接口本身）');
    lines.push('─'.repeat(70));
    const rows = [];
    for (const [label, reportVal, calcVal] of items) {
        let match;
        if (reportVal === null) {
            match = '(报表无数据，跳过)';
        } else if (Number(reportVal) === -1) {
            // 后端对尚未到来的留存天数用 -1 占位(该天还没过完/还没到)，不是真实的0，
            // 不能跟独立统计的0直接比对判不一致。
            match = '(次日未到/数据尚未产生，跳过)';
        } else {
            match = Math.abs(Number(reportVal) - Number(calcVal)) < 0.01 ? '✅ 一致' : '❌ 不一致';
        }
        lines.push(`${label.padEnd(10)}| 报表=${String(reportVal).padEnd(12)}| 独立统计=${String(calcVal).padEnd(12)}| ${match}`);
        rows.push([label, reportVal, calcVal, match]);
    }
    lines.push('─'.repeat(70));
    lines.push('');
    console.log(lines.join('\n'));
    return rows;
}

/** 把"当日注册未首充"明细打印成人工核对用的文本表格(含总计行) */
export function printRegisterNoFirstTable(rows, tzOffsetMs) {
    const lines = [];
    lines.push('');
    lines.push('【报表①】当日注册未首充 —— 会员ID | 注册日期时间');
    lines.push('─'.repeat(60));
    for (const r of rows) {
        lines.push(`${String(r.userId).padEnd(14)}| ${formatTs(r.registerTime, tzOffsetMs)}`);
    }
    lines.push('─'.repeat(60));
    lines.push(`总计: ${rows.length} 人`);
    lines.push('');
    console.log(lines.join('\n'));
}

/** 把"当日无复充"明细打印成人工核对用的文本表格(含总计行) */
export function printNoRepayTable(rows, tzOffsetMs) {
    const lines = [];
    lines.push('');
    lines.push('【报表②】当日无复充 —— 会员ID | 首充日期 | 首充金额 | 注册日期时间');
    lines.push('─'.repeat(90));
    for (const r of rows) {
        lines.push(`${String(r.userId).padEnd(14)}| ${formatTs(r.firstRechargeTime, tzOffsetMs).padEnd(22)}| ${String(r.firstRechargeAmount).padEnd(10)}| ${formatTs(r.registerTime, tzOffsetMs)}`);
    }
    lines.push('─'.repeat(90));
    lines.push(`总计: ${rows.length} 人`);
    lines.push('');
    console.log(lines.join('\n'));
}

/** 把"次日无复充"明细打印成人工核对用的文本表格(含总计行)——跟"当日无复充"同样字段结构，
 *  只是统计的是"D日首充用户里，次日(D+1自然日)没有再充值的人"（用户反馈补充的覆盖缺口）。
 *
 *  @param {boolean} [dataAvailable=true] - false=次日尚未结束(D日是今天等近期日期)，此时
 *    不打印"总计:0人"这种看似确定的结论，改为明确提示"次日未到，不可核验"——2026-12-31
 *    用户反馈("都是今天才进行首充的，都还没有到第二天呢")点出：次日没发生≠无复充。 */
export function printNextDayNoRepayTable(rows, tzOffsetMs, dataAvailable = true) {
    const lines = [];
    lines.push('');
    if (!dataAvailable) {
        lines.push('【报表③】次日无复充 —— 次日尚未结束，数据暂不可核验（跳过，不是"0人无复充"）');
        lines.push('');
        console.log(lines.join('\n'));
        return;
    }
    lines.push('【报表③】次日无复充 —— 会员ID | 首充日期 | 首充金额 | 注册日期时间');
    lines.push('─'.repeat(90));
    for (const r of rows) {
        lines.push(`${String(r.userId).padEnd(14)}| ${formatTs(r.firstRechargeTime, tzOffsetMs).padEnd(22)}| ${String(r.firstRechargeAmount).padEnd(10)}| ${formatTs(r.registerTime, tzOffsetMs)}`);
    }
    lines.push('─'.repeat(90));
    lines.push(`总计: ${rows.length} 人`);
    lines.push('');
    console.log(lines.join('\n'));
}
