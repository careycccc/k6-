/**
 * accountFetchByFilter.js —— 按条件(VIP等级+最后登录时间范围)批量获取会员账号，
 * 并把这批账号的登录密码统一重置为统一测试密码。
 *
 * 登录/查询路由：第一优先级走集团后台（复刻自 libs/http/groupRouting.js 的
 * "登录集团、集团查询，失败才降级商户自己登录"策略，不是可选项，是默认行为）：
 *   1. 按 tenantId 落在 GROUP_ADMIN_TEST(覆盖3001~3007) 还是 GROUP_ADMIN_UAT(覆盖3101)，
 *      用该集团账号登录集团后台(BASE_URL 对所有商户一样)。
 *   2. 集团登录成功 → 后续查询/改密码都打集团 BASE_URL，额外带请求头 tenantId=该商户ID
 *      （集团 token 不绑定具体商户，查询范围完全由这个请求头决定——见 groupRouting.js
 *      开头大段实测注释，这里不是我自己猜的）。
 *   3. 集团登录失败或这个 tenantId 不属于任何已配置集团(COVERS_TENANT_IDS 没覆盖) →
 *      降级成商户自己登录查询(每个租户各自的后台地址+管理员账号)。
 *
 * 和同目录 collect-users.js 的区别：collect-users.js 写于集团路由机制(2026-10-30)
 * 之前，至今仍是"各商户各自登录"，没有补上集团优先这一层——这个脚本是新写的，
 * 直接按当前的正确路由策略实现，不是照抄 collect-users.js 的登录部分。签名算法/
 * TOTP验证码计算这两段纯算法逻辑两边一致（复刻自 libs/utils/signature.js 和
 * libs/utils/totp.js），这两处本来就该一致，不是各写各的。
 *
 * API：/api/Users/GetPageList，payload 结构和真实抓包对齐：
 *   { vipLevel, userType:[0], state:[1], loginBeginTime, loginEndTime,
 *     pageNo, pageSize, orderBy:'Desc', random, language, signature, timestamp }
 *
 * 运行（PowerShell）：
 *   $env:TENANT="3004"; $env:VIP_LEVELS="1,2,3,4,5"; $env:COUNT="20"; node accountFetchByFilter.js
 *   # 指定最后登录时间范围(不传则默认"昨天"，按该租户时区计算)：
 *   $env:TENANT="3004"; $env:LOGIN_BEGIN="2026-12-01"; $env:LOGIN_END="2026-12-05"; node accountFetchByFilter.js
 *   # 自定义统一密码(默认 qwer1234)：
 *   $env:NEW_PWD="abcd1234"; node accountFetchByFilter.js
 *   # 临时关掉集团路由，强制走商户自己登录(排查问题用，对齐 USE_GROUP_ADMIN 开关)：
 *   $env:USE_GROUP_ADMIN="false"; node accountFetchByFilter.js
 *   # 顺带导出成 accountLoader.js 能直接读的 CSV(userName,password,userId)，
 *   # 供 k6/tests/performance/mixed/mixedLoadScenario.js 等压测脚本当账号池用
 *   # (不会覆盖仓库自带的 accounts.sample.csv 占位文件，自己指定真实路径，
 *   # 且这个真实文件不要提交进 git)：
 *   $env:TENANT="3004"; $env:COUNT="50"; $env:EXPORT_CSV="C:\\tmp\\real-accounts.csv"; node accountFetchByFilter.js
 *
 * ⚠️ 这个脚本会真实把查到的这批账号密码改成 NEW_PWD（默认 qwer1234），是有副作用
 *    的写操作，不是只读查询——运行前确认这批账号不是你还需要保留原密码的重要账号。
 *
 * 输出：先打印查询到的账号(已去掉区号前缀，一行一个，方便整段复制去登录/造数)，
 *   最后一行统一写明区号和密码，不用每行都重复这两个信息。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ───── 读取项目根目录 .env（真实账号密码/密钥，不进 git） ─────
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[账号获取] ❌ 找不到 ${envPath}`);
    console.error('[账号获取]    请复制 .env.example 为 .env 并填入真实配置值后重试。');
    process.exit(1);
  }
  const map = {};
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const idx = t.indexOf('=');
    if (idx < 0) continue;
    const key = t.slice(0, idx).trim();
    let value = t.slice(idx + 1).trim();
    if (value.length >= 2) {
      const f = value[0], l = value[value.length - 1];
      if ((f === '"' && l === '"') || (f === "'" && l === "'")) value = value.slice(1, -1);
    }
    map[key] = value;
  }
  return map;
}
const ENV_FILE = loadEnvFile();

const TENANTS = {
  '3001': { admin: ENV_FILE['ENV_3001_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3001_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3001_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3001_GOOGLE_SECRET'], code: ENV_FILE['ENV_3001_COUNTRY_CODE'] || '91' },
  '3002': { admin: ENV_FILE['ENV_3002_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3002_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3002_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3002_GOOGLE_SECRET'], code: ENV_FILE['ENV_3002_COUNTRY_CODE'] || '91' },
  '3003': { admin: ENV_FILE['ENV_3003_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3003_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3003_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3003_GOOGLE_SECRET'], code: ENV_FILE['ENV_3003_COUNTRY_CODE'] || '91' },
  '3004': { admin: ENV_FILE['ENV_3004_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3004_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3004_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3004_GOOGLE_SECRET'], code: ENV_FILE['ENV_3004_COUNTRY_CODE'] || '91' },
  '3005': { admin: ENV_FILE['ENV_3005_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3005_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3005_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3005_GOOGLE_SECRET'], code: ENV_FILE['ENV_3005_COUNTRY_CODE'] || '91' },
  '3006': { admin: ENV_FILE['ENV_3006_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3006_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3006_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3006_GOOGLE_SECRET'], code: ENV_FILE['ENV_3006_COUNTRY_CODE'] || '91' },
  '3007': { admin: ENV_FILE['ENV_3007_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3007_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3007_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3007_GOOGLE_SECRET'], code: ENV_FILE['ENV_3007_COUNTRY_CODE'] || '91' },
  '3101': { admin: ENV_FILE['ENV_3101_BASE_ADMIN_URL'], user: ENV_FILE['ENV_3101_ADMIN_USERNAME'], pwd: ENV_FILE['ENV_3101_ADMIN_PASSWORD'], secret: ENV_FILE['ENV_3101_GOOGLE_SECRET'], code: ENV_FILE['ENV_3101_COUNTRY_CODE'] || '91' },
};

// 集团后台配置 —— ⚠️ 不要用 GROUP_ADMIN_TEST/GROUP_ADMIN_UAT 的默认主账号登录！
// 已有多个脚本(seedAccounts.js、workOrderSuite/runWorkOrderFull.test.js、
// blacklistDeviceSuite/lib/blacklistDeviceCommon.js)实跑踩坑过：集团默认主账号
// (carey_jd_11_12)权限不够，查 GetPageList/GetVerifyCodePageList 这类接口会报
// "No operation permission"/"Access is not authorized"。项目里统一改用"主管"级
// 角色账号登录集团：TEST环境用 carey_jt_000(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR)，
// UAT环境用 GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR。这里额外给 TEST 环境加了一个
// 备用账号 carey_jt_001(GROUP_ADMIN_TEST_WITHDRAW_MEMBER2)，主账号登录/查询失败
// 时自动重试——UAT没有现成的"已验证过的备用账号"例子，不臆造，只用 SUPERVISOR。
const GROUP_ADMIN_LIST = [
  {
    name: '测试环境集团后台',
    baseUrl: ENV_FILE['GROUP_ADMIN_TEST_BASE_URL'],
    covers: [3001, 3002, 3003, 3004, 3005, 3006, 3007],
    accounts: [
      { label: 'carey_jt_000(主管)', user: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_USERNAME'], pwd: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_PASSWORD'], secret: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_GOOGLE_SECRET'] },
      { label: 'carey_jt_001(组员2，备用)', user: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_MEMBER2_USERNAME'], pwd: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_MEMBER2_PASSWORD'], secret: ENV_FILE['GROUP_ADMIN_TEST_WITHDRAW_MEMBER2_GOOGLE_SECRET'] },
    ],
  },
  {
    name: '预发布环境集团后台',
    baseUrl: ENV_FILE['GROUP_ADMIN_UAT_BASE_URL'],
    covers: [3101],
    accounts: [
      { label: 'UAT主管', user: ENV_FILE['GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR_USERNAME'], pwd: ENV_FILE['GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR_PASSWORD'], secret: ENV_FILE['GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR_GOOGLE_SECRET'] },
    ],
  },
];
function getGroupAdminByTenantId(tenantId) {
  const id = Number(tenantId);
  return GROUP_ADMIN_LIST.find(g => g.covers.includes(id)) || null;
}
// 对齐 groupRouting.js 的 USE_GROUP_ADMIN 开关：默认集团优先，排查问题时可关掉。
const USE_GROUP_ADMIN = (process.env.USE_GROUP_ADMIN || 'true').toLowerCase() !== 'false';

// 区号 → 时区偏移(小时)，复刻自 libs/common/time.js 的 COUNTRY_CODE_TZ_OFFSET，
// 两处都要维护同一张表，不 import 是因为那边是 ESM、这里是 CommonJS，混用会直接报错。
const COUNTRY_CODE_TZ_OFFSET = {
  '91': 5.5, '880': 6, '92': 5, '52': -6, '1': -5, '86': 8,
};

const TENANT    = String(process.env.TENANT || process.env.TENANT_ID || '3004');
const T         = TENANTS[TENANT] || TENANTS['3004'];
const COUNTRY_CODE = process.env.COUNTRY_CODE || T.code || '91';
const TZ_OFFSET_HOURS = COUNTRY_CODE_TZ_OFFSET[COUNTRY_CODE] !== undefined ? COUNTRY_CODE_TZ_OFFSET[COUNTRY_CODE] : 5.5;
const TZ_OFFSET_MS = TZ_OFFSET_HOURS * 3600 * 1000;

const VIP_LEVELS = (process.env.VIP_LEVELS || '').split(',').map(s => s.trim()).filter(Boolean).map(Number).filter(n => !isNaN(n));
const COUNT      = Math.max(1, parseInt(process.env.COUNT || '20', 10));
const PAGE_SIZE  = Math.min(COUNT, 500);
const LANG       = process.env.LANG_CODE || 'zh';
const NEW_PWD    = process.env.NEW_PWD || 'qwer1234';
const EXPORT_CSV = process.env.EXPORT_CSV || '';

// ───── "YYYY-MM-DD" ↔ 该租户时区下的起止毫秒时间戳 ─────
const DAY_MS = 24 * 3600 * 1000;
function dateStartTs(dateStr) { return new Date(dateStr + 'T00:00:00Z').getTime() - TZ_OFFSET_MS; }
function dateEndTs(dateStr) { return dateStartTs(dateStr) + DAY_MS - 1; }
// 复刻自 libs/common/time.js 的 getDayRange：相对"现在"（按租户时区换算的本地日历日）
// 往前 daysAgo 天的那个自然日起止时间戳。daysAgo=1 就是"昨天"。
function dayRangeAgo(daysAgo) {
  const nowLocal = new Date(Date.now() + TZ_OFFSET_MS);
  const targetLocalMidnight = Date.UTC(nowLocal.getUTCFullYear(), nowLocal.getUTCMonth(), nowLocal.getUTCDate() - daysAgo, 0, 0, 0, 0);
  const startTime = targetLocalMidnight - TZ_OFFSET_MS;
  return { startTime, endTime: startTime + DAY_MS - 1 };
}

let loginBeginTime, loginEndTime;
if (process.env.LOGIN_BEGIN) {
  loginBeginTime = dateStartTs(process.env.LOGIN_BEGIN);
  loginEndTime = process.env.LOGIN_END ? dateEndTs(process.env.LOGIN_END) : dateEndTs(process.env.LOGIN_BEGIN);
} else {
  // 没填最后登录时间 → 默认"昨天"（相对脚本运行当天，按该租户时区计算，不是写死某个日期）
  const y = dayRangeAgo(1);
  loginBeginTime = y.startTime;
  loginEndTime = y.endTime;
}

// ───── 后台谷歌验证码(TOTP)：标准 SHA1 / 30秒 / 6位，复刻自 libs/utils/totp.js ─────
function base32Decode(str) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  str = String(str).toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = '';
  for (const ch of str) { const i = a.indexOf(ch); if (i < 0) continue; bits += i.toString(2).padStart(5, '0'); }
  const by = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) by.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(by);
}
function totp(secret, windowOffset = 0, baseSec) {
  const key = base32Decode(secret);
  const t = (baseSec === undefined ? Math.floor(Date.now() / 1000) : baseSec);
  let ctr = Math.floor(t / 30) + windowOffset;
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) { buf[i] = ctr & 0xff; ctr = Math.floor(ctr / 256); }
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const code = ((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

// ───── 签名：排除 signature/timestamp/track + 空值 → 排序 → JSON → MD5 大写 ─────
// 复刻自 libs/utils/signature.js 的 SignatureUtil.calculateSignature（secret 默认空串，
// 和 collect-users.js 的既有用法一致——那个脚本已经用同一套算法实测验证过改密码/查询
// 两个接口都能用，不是没验证过的假设）。
function sign(fields) {
  const exclude = new Set(['signature', 'timestamp', 'track']);
  const o = {};
  Object.keys(fields).sort().forEach((k) => {
    const v = fields[k];
    if (exclude.has(k) || v === null || v === undefined || v === '') return;
    o[k] = v;
  });
  return crypto.createHash('md5').update(JSON.stringify(o)).digest('hex').toUpperCase();
}
function withSign(payload) {
  const random = Math.floor(1e11 + Math.random() * 9e11); // 后台校验 Random 必须是 12 位数字
  const base = { ...payload, random, language: payload.language || LANG };
  const signature = sign(base);
  return { ...base, timestamp: Math.floor(Date.now() / 1000), signature };
}

function buildHeaders(baseUrl, token, extraHeaders) {
  const headers = { 'Content-Type': 'application/json', 'Domainurl': baseUrl, 'Referrer': baseUrl, ...(extraHeaders || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

async function post(baseUrl, api, payload, token, extraHeaders) {
  const headers = buildHeaders(baseUrl, token, extraHeaders);
  const resp = await fetch(`${baseUrl}${api}`, { method: 'POST', headers, body: JSON.stringify(withSign(payload)) });
  const text = await resp.text();
  let j = null; try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  const code = j ? (j.msgCode !== undefined ? j.msgCode : j.code) : null;
  return { status: resp.status, code, data: j ? j.data : null, msg: j ? j.msg : null, text };
}

// 集团后台登录(单个账号)：5 个时间窗口重试(对齐 groupRouting.js 的 groupAdminLogin，
// 比商户自己登录多试两个窗口[-2,2]，集团后台对时钟偏差更敏感，这不是我随手改的数字)。
async function groupAdminLoginOnce(baseUrl, account) {
  const base = baseUrl.replace(/\/$/, '');
  const baseSec = Math.floor(Date.now() / 1000);
  let lastResp = null;
  for (const off of [0, -1, 1, -2, 2]) {
    const vCode = totp(account.secret, off, baseSec);
    const resp = await post(base, '/api/Login/Login', { userName: account.user, pwd: account.pwd, vCode }, null);
    lastResp = resp;
    if (resp.code === 0 && resp.data && resp.data.token) {
      console.error(`[账号获取] ✅ 集团后台登录成功: ${account.label}`);
      return resp.data.token;
    }
  }
  console.error(`[账号获取] ⚠️ 集团后台登录失败: ${account.label} 最后响应: code=${lastResp && lastResp.code} msg=${lastResp && lastResp.msg}`);
  return null;
}

// 依次尝试同一集团下的多个账号(主管→备用)，第一个登录成功就用它，全部失败才算
// 集团登录失败。对应用户的明确要求："集团后台用carey_jt_000，和carey_jt_001登录"。
async function groupAdminLogin(g) {
  for (const account of g.accounts) {
    if (!account.user || !account.pwd || !account.secret) {
      console.error(`[账号获取] ⚠️ ${g.name} 账号 ${account.label} 在 .env 里没配全，跳过`);
      continue;
    }
    const token = await groupAdminLoginOnce(g.baseUrl, account);
    if (token) return token;
  }
  return null;
}

// 商户自己登录（集团不可用时的降级路径），和 collect-users.js 的登录逻辑一致：
// 配了 GOOGLE_SECRET 则带 vCode，3 个窗口重试。
async function tenantSelfLogin(tenant, t) {
  const baseUrl = t.admin;
  const baseSec = Math.floor(Date.now() / 1000);
  let lastResp = null;
  for (const off of (t.secret ? [0, -1, 1] : [null])) {
    const payload = { userName: t.user, pwd: t.pwd };
    if (off !== null) payload.vCode = totp(t.secret, off, baseSec);
    const resp = await post(baseUrl, '/api/Login/Login', payload, null);
    lastResp = resp;
    if (resp.code === 0 && resp.data && resp.data.token) {
      console.error(`[账号获取] ✅ 商户 ${tenant} 自己登录成功（集团降级路径）`);
      return resp.data.token;
    }
    if (!(resp.code === 1119 || resp.code === 11 || /vcode/i.test(resp.msg || ''))) break;
  }
  console.error(`[账号获取] ❌ 商户 ${tenant} 自己登录也失败: code=${lastResp && lastResp.code} msg=${lastResp && (lastResp.msg || lastResp.text.slice(0, 200))}`);
  return null;
}

/**
 * 第一优先级：集团登录+集团查询；只有集团不可用(未配置该租户所属集团、或集团登录失败)
 * 才降级成商户自己登录查询。返回 { baseUrl, token, extraHeaders, isGroupMode }，
 * 后续所有请求(查询列表、改密码)都要用这同一套路由，不能查询走集团、改密码走商户
 * （token 和域名必须配套，否则后台会报 "Account type does not match the admin site"）。
 */
async function resolveLoginRoute(tenant, t) {
  if (USE_GROUP_ADMIN) {
    const g = getGroupAdminByTenantId(tenant);
    if (g) {
      if (!g.baseUrl || !Array.isArray(g.accounts) || g.accounts.length === 0) {
        console.error(`[账号获取] ⚠️ ${g.name} 覆盖了租户 ${tenant}，但 .env 里 GROUP_ADMIN_* 相关变量没填全，降级商户自己登录`);
      } else {
        const token = await groupAdminLogin(g);
        if (token) {
          return { baseUrl: g.baseUrl.replace(/\/$/, ''), token, extraHeaders: { tenantId: String(tenant) }, isGroupMode: true };
        }
        console.error('[账号获取] 集团登录失败（已尝试所有已配置账号），降级为商户自己登录查询');
      }
    } else {
      console.error(`[账号获取] 租户 ${tenant} 不属于任何已配置的集团实例，走商户自己登录`);
    }
  }
  const token = await tenantSelfLogin(tenant, t);
  if (!token) {
    console.error('[账号获取] ❌ 集团登录和商户自己登录都失败了，无法继续');
    process.exit(1);
  }
  return { baseUrl: t.admin, token, extraHeaders: {}, isGroupMode: false };
}

(async () => {
  const beginStr = new Date(loginBeginTime).toISOString();
  const endStr = new Date(loginEndTime).toISOString();
  console.error(`[账号获取] 租户 ${TENANT}  区号 ${COUNTRY_CODE}(UTC${TZ_OFFSET_HOURS >= 0 ? '+' : ''}${TZ_OFFSET_HOURS})  集团路由=${USE_GROUP_ADMIN ? '优先尝试' : '已关闭(USE_GROUP_ADMIN=false)'}`);
  console.error(`[账号获取] VIP等级=${VIP_LEVELS.length ? VIP_LEVELS.join(',') : '不限'}  最后登录时间=${beginStr}~${endStr}  目标${COUNT}条`);

  // 1) 登录：第一优先级走集团，失败才降级商户自己登录
  const route = await resolveLoginRoute(TENANT, T);
  console.error(`[账号获取] 本次查询走${route.isGroupMode ? '集团路由' : '商户自己域名'}: ${route.baseUrl}`);

  // 2) 分页拉取符合条件的账号(VIP等级 + 最后登录时间范围 + state=1正常会员)
  const users = [];
  for (let pageNo = 1; users.length < COUNT; pageNo++) {
    const listPayload = {
      userType: [0],
      state: [1],
      loginBeginTime,
      loginEndTime,
      pageNo,
      pageSize: PAGE_SIZE,
      orderBy: 'Desc',
    };
    if (VIP_LEVELS.length) listPayload.vipLevel = VIP_LEVELS;
    const r = await post(route.baseUrl, '/api/Users/GetPageList', listPayload, route.token, route.extraHeaders);
    if (r.code !== 0 || !r.data || !Array.isArray(r.data.list)) {
      console.error(`[账号获取] ❌ 第 ${pageNo} 页失败: code=${r.code} msg=${r.msg || r.text.slice(0, 200)}`);
      break;
    }
    if (pageNo === 1) console.error(`[账号获取] 符合条件总数: ${r.data.totalCount}`);
    for (const u of r.data.list) {
      users.push({ userId: u.userId, account: u.account, vipLevel: u.vipLevel });
      if (users.length >= COUNT) break;
    }
    if (r.data.list.length < PAGE_SIZE) break; // 没有更多页
  }

  const final = users.slice(0, COUNT);
  if (final.length === 0) {
    console.error('[账号获取] ❌ 没有查到符合条件的账号（检查VIP等级/最后登录时间范围是否过窄）');
    process.exit(1);
  }
  console.error(`[账号获取] ✅ 查到 ${final.length} 条，开始统一重置密码为「${NEW_PWD}」...`);

  // 3) 批量把这批账号密码统一重置为 NEW_PWD（串行+错峰，避免触发后台限流）
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  let ok = 0, fail = 0;
  const fails = [];
  for (let i = 0; i < final.length; i++) {
    const u = final[i];
    let r = await post(route.baseUrl, '/api/Users/UpdatePassword', { userId: u.userId, password: NEW_PWD }, route.token, route.extraHeaders);
    if (r.code !== 0 && (r.code === 13 || r.code === 11)) {
      await sleep(800);
      r = await post(route.baseUrl, '/api/Users/UpdatePassword', { userId: u.userId, password: NEW_PWD }, route.token, route.extraHeaders);
    }
    if (r.code === 0) ok++; else { fail++; fails.push({ userId: u.userId, code: r.code, msg: r.msg }); }
    await sleep(150);
  }
  console.error(`[账号获取] 改密完成：成功 ${ok} / 失败 ${fail}`);
  if (fails.length) {
    console.error('[账号获取] 改密失败明细：');
    fails.forEach(f => console.error(`   userId=${f.userId}  code=${f.code}  msg=${f.msg}`));
  }

  // 4) 输出：去掉区号前缀的账号列表(一行一个，方便整段复制)，末尾统一写区号+密码。
  //    所有过程日志(登录/翻页/改密进度)都走 console.error(stderr)，这里才是
  //    真正的"结果"，走 console.log(stdout)——方便单独复制这一段，不夹杂日志。
  console.log('');
  const plainAccounts = [];
  for (const u of final) {
    const acc = String(u.account);
    const plain = acc.startsWith(COUNTRY_CODE) ? acc.slice(COUNTRY_CODE.length) : acc;
    plainAccounts.push({ plain, userId: u.userId });
    console.log(plain);
  }
  console.log('');
  console.log(`区号：${COUNTRY_CODE}`);
  console.log(`密码：${NEW_PWD}`);

  // 5) 可选：导出成 accountLoader.js 能直接读的 CSV(userName,password,userId)，
  //    供混合压测脚本等多 VU 场景当账号池；不传 EXPORT_CSV 则不写文件(保持既有行为不变)。
  if (EXPORT_CSV) {
    const csvLines = ['userName,password,userId', ...plainAccounts.map((a) => `${a.plain},${NEW_PWD},${a.userId}`)];
    fs.writeFileSync(EXPORT_CSV, csvLines.join('\n') + '\n', 'utf-8');
    console.error(`[账号获取] ✅ 已导出 ${plainAccounts.length} 条账号到 ${EXPORT_CSV}（该文件含真实账号密码，不要提交进 git）`);
  }
})().catch((e) => { console.error('[账号获取] 运行失败:', e.message); process.exit(1); });
