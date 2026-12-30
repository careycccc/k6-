/**
 * 洗码(CodeWashing)验证 —— 按 VIP 等级洗码费率 × 当日各类型有效投注，核对账变记录（只读查询，不改任何数据）
 *
 * 业务规则（已通过 172239 / tenant=3004 / 2026-12-26 投注 + 2026-12-27 洗码账变 实测反推确认）：
 *   1. T+1 结算：T 日(BET_DATE)的投注，在 T+1 日(WASH_DATE)本地凌晨左右批量生成洗码账变
 *      （/api/Financial/GetUserPageList 返回记录 type==="CodeWashing"，remark="洗码返水-{类型名}"）
 *   2. 洗码金额 amount = round( Σ该类型当日订单.validAmount × VIP等级对应洗码费率 / 100 , 2 )
 *      —— 是订单自带的 validAmount 字段直接求和，不是 betAmount×0.98 的近似算法
 *      （已实测验证：Electronic 5861.80×1/100=58.62、Video 3050.59×3/100=91.52、ChessCard 120×5/100=6.00，全部精确吻合）
 *   3. categoryType ↔ 费率字段 ↔ remark类型名 映射（后两个经实测/配置字段确认）：
 *        0 SLOTS   → electronicCodeWashingRate → remark含"Electronic"
 *        1 CASINO  → videoCodeWashingRate      → remark含"Video"
 *        2 SPORTS  → VIP配置无对应费率字段，体育不洗码
 *        3 LOTTERY → lotteryCodeWashingRate    → remark含"Lottery"
 *        4 POKER   → chessCardCodeWashingRate  → remark含"ChessCard"
 *   4. 验证三点（对应需求里的三条规则）：
 *      ① 金额正确性：实际洗码 amount 与计算出的期望金额是否一致（容差 0.01）
 *      ② 范围正确性：a) 不应出现体育洗码  b) 非体育类型只要「有效投注>0 且 计算出的金额不为0」就必须洗码，查不到判定"漏发洗码"
 *      ③ 频次正确性：同一天同一类型的洗码记录不能超过 1 笔
 *
 * 运行：
 *   k6p -e TENANT_ID=3004 -e USER_ID=172239 -e WASH_DATE=2026-12-27 codeWashingVerify.js
 *   k6p -e TENANT_ID=3004 -e ACCOUNT=912026121951 -e WASH_DATE=2026-12-27 codeWashingVerify.js   （前台账号登录取userId，密码默认qwer1234）
 *   可选：-e BET_DATE=2026-12-26（默认=WASH_DATE的前一天，T+1结算下一般不需要手动传）
 *   可选：-e PASSWORD=xxx
 */

import { sleep } from 'k6';
import { tenantRequest, tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { getTzOffset } from '../../retention/rechargeRetentionApi.js';
import { loginWithPassword, getFrontUserInfoWithLevel } from '../../recharge/rechargeLevel.service.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const ACCOUNT = __ENV.ACCOUNT || '';
const PASSWORD = __ENV.PASSWORD || 'qwer1234';
let USER_ID = parseInt(__ENV.USER_ID || '0', 10);
const WASH_DATE = __ENV.WASH_DATE || '';
const BET_DATE_OVERRIDE = __ENV.BET_DATE || '';
const PAGE_SIZE = 200;
const MAX_PAGES = 100;
const TAG = 'CodeWashingVerify';

export const options = {
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '20m' } }
};

// forceTenant=true：集团token对GetPageList/GetUserDetail这类"具体会员"接口没权限，必须走商户自己登录
const adminReq = (api, payload, token) => tenantRequest(api, payload, { token, isDesk: false, tenantId: TENANT_ID, forceTenant: true });
const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const round2 = v => Math.round((v + Number.EPSILON) * 100) / 100;

// ============================================================
// 日期工具（租户时区）
// ============================================================
function dayRangeUtc(dateStr) {
    const tzMs = getTzOffset(TENANT_ID) * 3600 * 1000;
    const dayMs = 86400 * 1000;
    const [y, m, d] = dateStr.split('-').map(Number);
    const begin = Date.UTC(y, m - 1, d) - tzMs;
    return { begin, end: begin + dayMs - 1000 };
}

function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
}

function fmtTs(ts) {
    const tzMs = getTzOffset(TENANT_ID) * 3600 * 1000;
    return new Date(ts + tzMs).toISOString().replace('T', ' ').substring(0, 19);
}

// ============================================================
// categoryType ↔ 费率字段 ↔ remark类型名
// ============================================================
const CATEGORY_MAP = {
    0: { label: 'Electronic(SLOTS)', rateField: 'electronicCodeWashingRate', remarkName: 'Electronic' },
    1: { label: 'Video(CASINO)', rateField: 'videoCodeWashingRate', remarkName: 'Video' },
    3: { label: 'Lottery(LOTTERY)', rateField: 'lotteryCodeWashingRate', remarkName: 'Lottery' },
    4: { label: 'ChessCard(POKER)', rateField: 'chessCardCodeWashingRate', remarkName: 'ChessCard' }
};
const SPORTS_CATEGORY_TYPE = 2;

// ============================================================
// Step 1: 会员基础信息（含 vipLevel）
// ============================================================
function getUser(token) {
    const res = adminReq('/api/Users/GetPageList', { userId: USER_ID, pageNo: 1, pageSize: 20, orderBy: 'Desc' }, token);
    const list = (res && res.data && res.data.list) || [];
    const u = list.find(x => Number(x.userId) === USER_ID);
    if (!u) throw new Error(`GetPageList 查不到会员 userId=${USER_ID}，msg=${res && res.msg}`);
    return u;
}

// ============================================================
// Step 2: VIP 等级洗码费率
// ============================================================
function getVipRates(token, vipLevel) {
    const res = adminReq('/api/VipLevel/GetVipLevelConfig', {}, token);
    const list = (res && Array.isArray(res.data)) ? res.data : [];
    const cfg = list.find(x => Number(x.level) === Number(vipLevel));
    if (!cfg) throw new Error(`GetVipLevelConfig 找不到 VIP${vipLevel} 的配置，msg=${res && res.msg}`);
    return {
        electronicCodeWashingRate: num(cfg.electronicCodeWashingRate),
        videoCodeWashingRate: num(cfg.videoCodeWashingRate),
        lotteryCodeWashingRate: num(cfg.lotteryCodeWashingRate),
        chessCardCodeWashingRate: num(cfg.chessCardCodeWashingRate)
    };
}

// ============================================================
// Step 3: 投注日各 categoryType 有效投注(Σ validAmount)
// ============================================================
function fetchValidAmountByCategory(token, categoryType, range) {
    let pageNo = 1, total = 0, betTotal = 0, count = 0;
    while (pageNo <= MAX_PAGES) {
        const payload = {
            queryTimeType: 'BetTime', onlySearchFromLastWithdrawal: false,
            beginTimeUnix: range.begin, endTimeUnix: range.end,
            userId: USER_ID, categoryType,
            pageNo, pageSize: PAGE_SIZE, orderBy: 'Desc', sortField: 'BetTime'
        };
        const res = adminReq('/api/ThirdGame/GetBetRecordPageList', payload, token);
        if (!res || res.msgCode !== 0) throw new Error(`GetBetRecordPageList categoryType=${categoryType} 失败 msg=${res && res.msg}`);
        const list = (res.data && res.data.list) || [];
        list.forEach(o => { total += num(o.validAmount); betTotal += num(o.betAmount); count++; });
        const totalPage = res.data ? Number(res.data.totalPage) || 1 : 1;
        if (pageNo >= totalPage || list.length === 0) break;
        pageNo++; sleep(0.2);
    }
    return { validAmount: total, betAmount: betTotal, count };
}

// ============================================================
// Step 4: 洗码日账变记录，筛出 type===CodeWashing
// ============================================================
function fetchCodeWashingRecords(token, range) {
    let pageNo = 1;
    const out = [];
    while (pageNo <= MAX_PAGES) {
        const res = adminReq('/api/Financial/GetUserPageList', {
            startTime: range.begin, endTime: range.end, pageNo, pageSize: PAGE_SIZE,
            orderBy: 'Desc', userId: USER_ID, onlySearchFromLastWithdrawal: false
        }, token);
        if (!res || res.msgCode !== 0) throw new Error(`Financial/GetUserPageList 失败 msg=${res && res.msg}`);
        const list = (res.data && res.data.list) || [];
        list.forEach(r => { if (r.type === 'CodeWashing') out.push(r); });
        const totalPage = res.data ? Number(res.data.totalPage) || 1 : 1;
        if (pageNo >= totalPage || list.length === 0) break;
        pageNo++; sleep(0.3);
    }
    return out;
}

// ============================================================
// main
// ============================================================
export default function () {
    if (!USER_ID && ACCOUNT) {
        const userToken = loginWithPassword(ACCOUNT, PASSWORD);
        if (!userToken) throw new Error(`账号 ${ACCOUNT} 前台登录失败（密码 ${PASSWORD}）`);
        const info = getFrontUserInfoWithLevel(userToken);
        if (!info) throw new Error(`账号 ${ACCOUNT} 获取用户信息失败`);
        USER_ID = Number(info.userId);
        console.log(`[${TAG}] 账号 ${ACCOUNT} 登录成功 → userId=${USER_ID}`);
    }
    if (!USER_ID) throw new Error('请传 -e USER_ID=会员ID 或 -e ACCOUNT=会员账号');
    if (!WASH_DATE) throw new Error('请传 -e WASH_DATE=要查的洗码账变日期（如2026-12-27，即后台/会员账变里出现"洗码返水"那一天）');

    const BET_DATE = BET_DATE_OVERRIDE || addDays(WASH_DATE, -1);
    console.log(`[${TAG}] 洗码查询日 WASH_DATE=${WASH_DATE}（账变）  对应投注日 BET_DATE=${BET_DATE}（T+1结算）`);

    const token = tenantAdminLogin(TENANT_ID, true);
    if (!token) throw new Error('后台登录失败');

    // Step1: 会员信息
    const user = getUser(token);
    const vipLevel = Number(user.vipLevel);
    console.log(`[${TAG}] Step1 会员 ${USER_ID}（${user.account}）VIP等级=${vipLevel}`);

    // Step2: VIP洗码费率
    const rates = getVipRates(token, vipLevel);
    console.log(`[${TAG}] Step2 VIP${vipLevel} 洗码费率：Electronic=${rates.electronicCodeWashingRate}%  Video=${rates.videoCodeWashingRate}%  Lottery=${rates.lotteryCodeWashingRate}%  ChessCard=${rates.chessCardCodeWashingRate}%`);

    // Step3: 投注日各类型有效投注（含体育，用于确认体育确实有投注但不应洗码）
    const betRange = dayRangeUtc(BET_DATE);
    console.log(`[${TAG}] Step3 查投注日 ${BET_DATE} 全部类型投注，时间范围 ${fmtTs(betRange.begin)} ~ ${fmtTs(betRange.end)}`);
    const betStats = {};
    for (const ct of [0, 1, 2, 3, 4]) {
        betStats[ct] = fetchValidAmountByCategory(token, ct, betRange);
        const name = ct === SPORTS_CATEGORY_TYPE ? 'Sports' : CATEGORY_MAP[ct].label;
        console.log(`[${TAG}]   categoryType=${ct}(${name})：${betStats[ct].count}单，betAmount=${betStats[ct].betAmount.toFixed(2)}，有效投注(Σ validAmount)=${betStats[ct].validAmount.toFixed(2)}`);
        sleep(0.2);
    }

    // Step4: 洗码日账变记录
    const washRange = dayRangeUtc(WASH_DATE);
    console.log(`[${TAG}] Step4 查洗码日 ${WASH_DATE} 账变记录，时间范围 ${fmtTs(washRange.begin)} ~ ${fmtTs(washRange.end)}`);
    const washRecords = fetchCodeWashingRecords(token, washRange);
    console.log(`[${TAG}]   找到 CodeWashing 类型账变 ${washRecords.length} 条`);
    washRecords.forEach(r => console.log(`[${TAG}]   - orderNo=${r.orderNo} amount=${r.amount} remark="${r.remark}" createTime=${fmtTs(r.createTime)}`));

    // ============================================================
    // 核对三点
    // ============================================================
    const issues = [];   // { level: '❌'|'⚠️', text }
    const details = [];  // 逐类型明细表

    // ①②：按非体育4个类型逐一核对金额正确性 + 漏洗码
    for (const ct of [0, 1, 3, 4]) {
        const meta = CATEGORY_MAP[ct];
        const stat = betStats[ct];
        const rate = rates[meta.rateField];
        const expectedAmount = round2(stat.validAmount * rate / 100);
        const matched = washRecords.filter(r => String(r.remark || '').includes(meta.remarkName));

        details.push(`  ${meta.label}：有效投注=${stat.validAmount.toFixed(2)} × 费率${rate}% = 期望洗码金额 ${expectedAmount.toFixed(2)}；实际找到 ${matched.length} 条账变`);

        if (expectedAmount === 0) {
            // 有效投注为0或费率为0 → 计算金额为0，不发洗码是正常的（需求明确"计算金额不为0才应洗码"）
            if (matched.length > 0) {
                issues.push({ level: '⚠️', text: `${meta.label}：期望洗码金额为0（有效投注=${stat.validAmount.toFixed(2)}，费率=${rate}%），但却查到了${matched.length}条洗码记录，金额=${matched.map(r => r.amount).join(',')}，需人工核实` });
            }
            continue;
        }

        if (matched.length === 0) {
            issues.push({ level: '❌', text: `${meta.label}：${BET_DATE}有效投注=${stat.validAmount.toFixed(2)}，按VIP${vipLevel}费率${rate}%应洗码${expectedAmount.toFixed(2)}，但${WASH_DATE}完全没有查到该类型的洗码账变记录 → 漏发洗码` });
            continue;
        }

        if (matched.length > 1) {
            issues.push({ level: '❌', text: `${meta.label}：${WASH_DATE}同一天出现了${matched.length}条洗码账变记录（orderNo: ${matched.map(r => r.orderNo).join(', ')}），违反"一天同类型只能一笔"规则` });
        }

        // 逐条核对金额（哪怕因为重复已经违规，仍要把每一条自己的金额是否正确也检查清楚，避免复合问题被漏报）
        matched.forEach(m => {
            const actualAmount = num(m.amount);
            if (Math.abs(actualAmount - expectedAmount) > 0.01) {
                let hint = '';
                if (actualAmount > 0 && expectedAmount > 0) {
                    const ratio = expectedAmount / actualAmount;
                    // 差值恰好是10/100/1000整数倍 → 大概率不是系统bug，而是查询时刻的VIP费率/等级
                    // 与"投注当天"生效的不一致（本脚本用的是查询时刻的实时VIP配置，无法还原历史快照）
                    if (Math.abs(ratio - Math.round(ratio)) < 0.001 && [10, 100, 1000].includes(Math.round(ratio))) {
                        hint = `（差值恰好是${Math.round(ratio)}倍，很可能是该会员VIP等级/费率在 ${BET_DATE} 当天与「当前查询时刻」不一致导致的核对偏差，不一定是系统bug，建议人工核实该会员 ${BET_DATE} 当天的真实VIP等级与费率配置历史）`;
                    }
                }
                issues.push({ level: '❌', text: `${meta.label}：金额不正确 —— 期望${expectedAmount.toFixed(2)}（有效投注${stat.validAmount.toFixed(2)} × 费率${rate}%），实际账变记录amount=${actualAmount.toFixed(2)}，orderNo=${m.orderNo}${hint}` });
            }
        });
    }

    // ②b：体育不应该洗码
    const sportsStat = betStats[SPORTS_CATEGORY_TYPE];
    const sportsWashRecords = washRecords.filter(r => String(r.remark || '').includes('Sports'));
    details.push(`  Sports（体育）：有效投注=${sportsStat.validAmount.toFixed(2)}（${sportsStat.count}单），体育不应产生洗码`);
    if (sportsWashRecords.length > 0) {
        issues.push({ level: '❌', text: `出现了体育类型的洗码账变记录（orderNo: ${sportsWashRecords.map(r => r.orderNo).join(', ')}，amount: ${sportsWashRecords.map(r => r.amount).join(', ')}），违反"体育不洗码"规则` });
    }

    // 兜底：洗码记录里有没有remark完全不认识的类型（无法归类到4个已知类型，也不是Sports）
    const knownNames = Object.values(CATEGORY_MAP).map(m => m.remarkName).concat(['Sports']);
    const unknownRecords = washRecords.filter(r => !knownNames.some(n => String(r.remark || '').includes(n)));
    if (unknownRecords.length > 0) {
        issues.push({ level: '⚠️', text: `发现${unknownRecords.length}条无法识别类型的洗码账变记录：${unknownRecords.map(r => `orderNo=${r.orderNo} remark="${r.remark}"`).join('; ')}，请人工核实` });
    }

    // ============================================================
    // 验证报告
    // ============================================================
    const lines = [];
    lines.push('');
    lines.push('================ 洗码(CodeWashing)验证报告 ================');
    lines.push(`租户 ${TENANT_ID} | 会员 ${USER_ID}（VIP${vipLevel}） | 投注日 ${BET_DATE} → 洗码日 ${WASH_DATE}`);
    lines.push('--------------------------------------------------');
    lines.push('【各类型有效投注 × VIP费率 vs 实际洗码账变】');
    details.forEach(d => lines.push(d));
    lines.push('--------------------------------------------------');
    if (issues.length === 0) {
        lines.push('✅ 全部通过：金额正确、无体育洗码、无漏发洗码、无同类型重复洗码');
    } else {
        lines.push(`发现 ${issues.filter(i => i.level === '❌').length} 处问题、${issues.filter(i => i.level === '⚠️').length} 处需人工核实：`);
        issues.forEach((i, idx) => lines.push(`  ${idx + 1}. ${i.level} ${i.text}`));
    }
    lines.push('=============================================================');
    // 逐行输出，而不是 lines.join('\n') 一次性输出：scriptHub 日志查看器按行展示，
    // 一次性输出的多行报告会变成一条带转义 \n 的超长文本，非常难读
    lines.forEach(line => console.log(`[${TAG}] ${line}`));

    // 常见误操作提示：T+1结算下 WASH_DATE 和 BET_DATE 理论上应该错开一天；
    // 两者相同大概率是忘了"投注日"栏应该留空(让脚本自动算出前一天)，而不是手动填成和洗码查询日一样
    if (BET_DATE === WASH_DATE) {
        console.log(`[${TAG}] ⚠️ 提示：本次 BET_DATE 与 WASH_DATE 相同（都是 ${WASH_DATE}），这通常是误操作——T+1结算下"投注日"应留空由脚本自动算出前一天，而不是手动填成和"洗码账变查询日"一样。如果结果显示大量"漏发洗码"，请检查是否应该把 WASH_DATE 改成实际看到洗码记录的那一天（比如投注日的后一天），并把"投注日"栏清空。`);
    }
}
