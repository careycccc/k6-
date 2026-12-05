/**
 * 数据导出中心 —— 「连续登录且未充值会员」专项 验证/造数脚本
 *
 * 需求背景（2026-11-27 产品需求「数据导出中心·按业务场景导出会员名单」首期专项）：
 *   报表管理 → 数据分析 → 数据导出中心 → 会员数据导出申请 → 导出类型选「连续登录且未充值会员」，
 *   只需填【连续登录天数】N（默认7，支持1-366整数），右侧【统计区间】只读联动显示。
 *
 * 统计口径（与需求文档逐条对应）：
 *   · 按商户配置的时区统计，以商户时间的"昨天"为统计区间最后一天，向前取 N 个完整自然日
 *     （起止日期均计入，运营设备所在时区不影响结果）。
 *   · 同一会员同时满足以下两个条件才入选：
 *       1) 连续登录——统计区间内每天至少成功登录一次（同一天登录多次算一天，漏登一天就不符合）
 *       2) 期间未充值——统计区间内没有成功充值（充值按"成功时间"归属日期，区间外的充值不影响结果）
 *   · 例：商户日期 11/26，填 7 天 → 统计区间 11/19~11/25；这 7 天每天都登录、区间内没充值过
 *     → 入选（即使 11/18 充值过也不影响）。
 *
 * 本脚本只是"按需求口径独立计算出一份名单+统计"的验证/造数工具，不改后台/前端任何现有逻辑；
 * 全站按天预取登录/充值集合的接口与口径，直接复用 retention/retentionVerify.js 里已验证过的实现
 * （GetUserLoginLogPageList 查某天登录用户、GetRechargeOrderPageList dateType=1 查按成功时间
 * 归属的充值用户），避免对同一批接口的口径出现两套不一致的理解。
 *
 * 算法（比逐个会员判断快很多，纯集合运算）：
 *   1) 区间内逐天查「当天登录用户集合」，N 天集合求交集 = 连续登录候选集合
 *      （交集提前为空即停止，不必查完剩余天数）
 *   2) 整个区间一次性查「成功充值(Payed)用户集合」（不按天拆，含人工充值）
 *   3) 结果 = 连续登录候选集合 − 区间充值集合
 *   4) 对结果逐个查明文手机号（GetUserDetail 的 account 是脱敏的，要用 GetPageList 按 userId 查）
 *
 * 用法（在本目录内运行）：
 *   k6p -e TENANT_ID=3101 -e DAYS=1 continuousLoginNoRechargeVerify.js
 * 参数：
 *   TENANT_ID   租户ID（默认 3004，全站）
 *   DAYS        连续登录天数 N，1-366 整数（默认 7，对应需求文档「连续登录天数」输入框；
 *               超出范围/非整数直接报错退出，呼应需求里的前端校验文案）
 *   MAX_SCAN    单次全站翻页保护上限（默认 200 页 × 500 = 10 万条，防异常空跑）
 */

import { sleep } from 'k6';
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../config/envconfig.js';
import { sendRequest } from '../common/request.js';
import { getTzOffset, fetchAllPages, extractList } from '../../../libs/common/index.js';
import encoding from 'k6/encoding';

const TAG = 'ContLoginNoRecharge';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const DAYS_RAW = __ENV.DAYS || '7';
const MAX_SCAN_PAGES = parseInt(__ENV.MAX_SCAN || '200', 10);
const PAGE_SIZE = 500;

export const options = {
    scenarios: {
        v: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '180m' }
    }
};

// ================= 日期 / 时区工具（口径照抄 retentionVerify.js，避免两套实现产生偏差） =================

function pad2(n) { return String(n).padStart(2, '0'); }

/** 指定日期字符串在租户时区下的自然日 [00:00, 23:59:59.999] 的 UTC 毫秒范围 */
function dayRangeByDate(dateStr, tzOffsetHours) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const tzMs = tzOffsetHours * 3600 * 1000;
    const localMidnight = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    const startTime = localMidnight - tzMs;
    const endTime = startTime + 86400000 - 1;
    return { startTime, endTime };
}

/** 日期字符串 + n 天 → 新日期字符串 */
function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** 租户时区下的"今天" YYYY-MM-DD */
function todayStr(tzOffsetHours) {
    const nowLocal = new Date(Date.now() + tzOffsetHours * 3600 * 1000);
    return `${nowLocal.getUTCFullYear()}-${pad2(nowLocal.getUTCMonth() + 1)}-${pad2(nowLocal.getUTCDate())}`;
}

/** [start, end] 闭区间的日期字符串列表 */
function dateRangeList(start, end) {
    const list = [];
    let cur = start, guard = 0;
    while (cur <= end && guard < 400) { list.push(cur); cur = addDays(cur, 1); guard++; }
    return list;
}

// ================= 全站按天 / 按区间 预取（单 VU 串行翻页，与 retentionVerify.js 同款口径） =================

/** 某自然日全站「登录用户」userId 集：/api/RptUserInfo/GetUserLoginLogPageList（同一天多次登录只算一天） */
function fetchLoginUsers(token, dateStr) {
    const api = '/api/RptUserInfo/GetUserLoginLogPageList';
    const set = new Set();
    const list = fetchAllPages(pageNo => {
        const payload = {
            memberIdType: 1,
            startTime: `${dateStr} 00:00:00`,
            endTime: `${dateStr} 23:59:59`,
            pageNo, pageSize: PAGE_SIZE, orderBy: 'Desc'
        };
        return sendRequest(payload, api, TAG, false, token, true);
    }, { maxPages: MAX_SCAN_PAGES, pause: 0.3 });
    for (const it of list) {
        if (it.userId != null && (!it.loginDate || it.loginDate === dateStr)) set.add(Number(it.userId));
    }
    return set;
}

/** 整个区间全站「成功充值(Payed)用户」userId 集（含人工充值）：GetRechargeOrderPageList，dateType=1 按成功时间归属 */
function fetchRechargeUsers(token, startTime, endTime) {
    const api = '/api/RechargeOrder/GetRechargeOrderPageList';
    const set = new Set();
    const list = fetchAllPages(pageNo => {
        const payload = { rechargeState: 'Payed', startTime, endTime, pageNo, pageSize: PAGE_SIZE, dateType: 1, orderBy: 'Desc' };
        return sendRequest(payload, api, TAG, false, token, true);
    }, { maxPages: MAX_SCAN_PAGES, pause: 0.3 });
    for (const o of list) { if (o.userId != null) set.add(Number(o.userId)); }
    return set;
}

/** 明文手机号：GetUserDetail 的 account 是脱敏的，要用 GetPageList(按 userId) 的 account */
function plainAccount(token, userId) {
    const res = sendRequest({ userId: Number(userId), pageNo: 1, pageSize: 20, orderBy: 'Desc' }, '/api/Users/GetPageList', TAG, false, token, true);
    const list = extractList(res);
    const u = list.find(x => Number(x.userId) === Number(userId));
    return u ? u.account : '';
}

// ================= Setup =================

export function setup() {
    const n = parseInt(DAYS_RAW, 10);
    // 呼应需求文档的前端校验：空值/非整数/超出 1-366 范围
    if (DAYS_RAW === '' || DAYS_RAW == null) {
        throw new Error(`[${TAG}] ❌ 请输入连续登录天数`);
    }
    if (!Number.isInteger(n) || String(n) !== String(DAYS_RAW).trim() || n < 1 || n > 366) {
        throw new Error(`[${TAG}] ❌ 请输入 1-366 的整数（当前传入 DAYS=${DAYS_RAW}）`);
    }
    console.log(`[${TAG}] ========== 「连续登录${n}天且未充值会员」验证 租户=${TENANT_ID} ==========`);

    const envConfig = getEnvByTenantId(TENANT_ID) || ENV_CONFIG;
    if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);

    const token = tenantAdminLogin(TENANT_ID, true);
    if (!token) throw new Error(`[${TAG}] ❌ 租户 ${TENANT_ID} 管理员登录失败`);
    console.log(`[${TAG}] ✅ 管理员登录成功`);

    return { token, envConfig, n };
}

// ================= VU：预取 + 集合运算 + 输出 =================

export default function (data) {
    const { token, envConfig, n } = data;
    if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);

    const tz = getTzOffset(TENANT_ID);
    const today = todayStr(tz);
    const yesterday = addDays(today, -1);

    // 统计区间：以"昨天"为最后一天，向前取 N 个完整自然日（起止日期均计入）
    const endDate = yesterday;
    const startDate = addDays(endDate, -(n - 1));
    const dates = dateRangeList(startDate, endDate);

    console.log(`[${TAG}] 商户今天=${today}（时区UTC${tz >= 0 ? '+' : ''}${tz}）  统计区间=${startDate} 至 ${endDate}（共${dates.length}天）`);

    // ---- 1) 逐天查登录集合，边查边求交集 = 连续登录候选集合（交集提前为空就不再继续翻页省请求） ----
    let continuousSet = null;
    for (const d of dates) {
        const daySet = fetchLoginUsers(token, d);
        continuousSet = continuousSet === null ? daySet : new Set([...continuousSet].filter(uid => daySet.has(uid)));
        console.log(`[${TAG}]   ${d} 当日登录人数=${daySet.size}  累计连续登录交集=${continuousSet.size}`);
        if (continuousSet.size === 0) {
            console.log(`[${TAG}]   交集已为空，提前结束剩余天数的登录预取`);
            break;
        }
    }
    continuousSet = continuousSet || new Set();

    // ---- 2) 整个区间一次性查充值集合（不按天拆） ----
    const { startTime } = dayRangeByDate(startDate, tz);
    const { endTime } = dayRangeByDate(endDate, tz);
    const rechargeSet = fetchRechargeUsers(token, startTime, endTime);
    console.log(`[${TAG}] 区间内全站成功充值(Payed)人数=${rechargeSet.size}`);

    // ---- 3) 结果 = 连续登录候选 − 区间内充值 ----
    const resultIds = Array.from(continuousSet).filter(uid => !rechargeSet.has(uid)).sort((a, b) => a - b);
    console.log(`[${TAG}] ✅ 命中「连续登录${n}天且未充值」会员数 = ${resultIds.length}（连续登录候选${continuousSet.size}人中剔除${continuousSet.size - resultIds.length}个期间充值过的）`);

    // ---- 4) 逐个查明文手机号，便于核对 ----
    const rows = [];
    for (let i = 0; i < resultIds.length; i++) {
        const uid = resultIds[i];
        const account = plainAccount(token, uid);
        rows.push({ userId: uid, account });
        if ((i + 1) % 30 === 0) console.log(`[${TAG}]   ...查账号 ${i + 1}/${resultIds.length}`);
        sleep(0.15);
    }

    console.log(`[${TAG}] ===== 命中名单（userId, account）=====`);
    for (const r of rows) console.log(`##HIT## ${r.userId},${r.account}`);

    const summary = {
        tenant: TENANT_ID, days: n, today, yesterday, startDate, endDate,
        continuousLoginCount: continuousSet.size,
        rechargeInRangeCount: rechargeSet.size,
        resultCount: resultIds.length,
        rows
    };
    console.log(`##CLNR_SUMMARY## ${encoding.b64encode(JSON.stringify(summary))}`);
    console.log(`[${TAG}] ✅ 全部完成`);
}
