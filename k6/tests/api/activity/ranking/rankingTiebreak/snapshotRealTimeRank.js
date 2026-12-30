/**
 * snapshotRealTimeRank.js —「会员排行榜·日榜」实时榜快照（纯 Node，不走 k6）
 *
 * 用途：请求后台 /api/Rank/GetUserRankRealTimeList（当天可查），把整份 list
 * 原样落地成本地 JSON 文件，供后天 verifyAuditAgainstSnapshot.js 比对用。
 * 这是用户要求的"单独的榜单统计脚本"——明天(12-30)下班时手动跑一次即可。
 *
 * 写法照抄 ../../../../playwrith/collect-users.js 已验证过的纯 Node 登录+签名实现
 * （TOTP vCode + MD5 签名，排除 signature/timestamp/track + 空值 → key 排序 → JSON → MD5 大写）。
 *
 * 运行（PowerShell）：
 *   $env:TENANT="3004"; node snapshotRealTimeRank.js
 *   自定义输出目录：$env:OUT_DIR="D:\tmp"; node snapshotRealTimeRank.js
 *
 * 产物：
 *   state/realtime-snapshot-<时间戳>.json   本次完整快照（含每条 rank/userId/validBetAmount/calcTime）
 *   state/realtime-latest.json               指向"最新一次"快照，verifyAuditAgainstSnapshot.js 默认读这个
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '..', '..', '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[快照] ❌ 找不到 ${envPath}`);
    console.error('[快照]    请复制 .env.example 为 .env 并填入真实配置值后重试。');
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

const TENANT = String(process.env.TENANT || process.env.TENANT_ID || '3004');
const ADMIN_URL = process.env.ADMIN_URL || ENV_FILE[`ENV_${TENANT}_BASE_ADMIN_URL`];
const ADMIN_USER = process.env.ADMIN_USER || ENV_FILE[`ENV_${TENANT}_ADMIN_USERNAME`];
const ADMIN_PWD = process.env.ADMIN_PWD || ENV_FILE[`ENV_${TENANT}_ADMIN_PASSWORD`] || '';
const RANK_TYPE = parseInt(process.env.RANK_TYPE || '1', 10); // 1=日榜（本轮范围固定日榜）
const PAGE_SIZE = Math.min(parseInt(process.env.PAGE_SIZE || '200', 10), 500);
const OUT_DIR = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(__dirname, 'state');

function readGoogleSecret(tenant) {
  if (process.env.GOOGLE_SECRET) return process.env.GOOGLE_SECRET.trim();
  return ENV_FILE[`ENV_${tenant}_GOOGLE_SECRET`] || '';
}
const GOOGLE_SECRET = readGoogleSecret(TENANT);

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
  const random = Math.floor(1e11 + Math.random() * 9e11);
  const base = { ...payload, random, language: payload.language || 'zh' };
  const signature = sign(base);
  return { ...base, timestamp: Math.floor(Date.now() / 1000), signature };
}
async function post(api, payload, token) {
  const headers = { 'Content-Type': 'application/json', 'Domainurl': ADMIN_URL, 'Referrer': ADMIN_URL };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const resp = await fetch(`${ADMIN_URL}${api}`, { method: 'POST', headers, body: JSON.stringify(withSign(payload)) });
  const text = await resp.text();
  let j = null; try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  const code = j ? (j.msgCode !== undefined ? j.msgCode : j.code) : null;
  return { status: resp.status, code, data: j ? j.data : null, msg: j ? j.msg : null, text };
}

(async () => {
  console.log(`[快照] 租户 ${TENANT}  后台 ${ADMIN_URL}  admin ${ADMIN_USER}  rankType=${RANK_TYPE}（1=日榜）`);

  // 1) 后台登录（带 vCode，容忍相邻时间窗口）
  let login;
  const baseSec = Math.floor(Date.now() / 1000);
  for (const off of (GOOGLE_SECRET ? [0, -1, 1] : [null])) {
    const payload = { userName: ADMIN_USER, pwd: ADMIN_PWD };
    if (off !== null) { payload.vCode = totp(GOOGLE_SECRET, off, baseSec); console.log(`[快照] 🔐 vCode=${payload.vCode}${off ? ` (窗口${off > 0 ? '+' : ''}${off})` : ''}`); }
    login = await post('/api/Login/Login', payload);
    if ((login.code === 0 && login.data && login.data.token) || !(login.code === 1119 || login.code === 11 || /vcode/i.test(login.msg || ''))) break;
    if (off !== null) console.log(`[快照]   窗口${off} 被拒: ${login.msg}`);
  }
  const token = login.data && login.data.token;
  if (login.code !== 0 || !token) {
    console.error(`[快照] ❌ 后台登录失败: code=${login.code} msg=${login.msg || login.text.slice(0, 200)}`);
    process.exit(1);
  }
  console.log('[快照] ✅ 后台登录成功');

  // 2) 分页拉取实时榜全量数据
  const list = [];
  let totalCount = null, rankIssue = null;
  for (let pageNo = 1; pageNo <= 50; pageNo++) {
    const r = await post('/api/Rank/GetUserRankRealTimeList', { rankType: RANK_TYPE, pageNo, pageSize: PAGE_SIZE, orderBy: 'Asc' }, token);
    if (r.code !== 0 || !r.data || !Array.isArray(r.data.list)) {
      console.error(`[快照] ❌ 第 ${pageNo} 页失败: code=${r.code} msg=${r.msg || r.text.slice(0, 200)}`);
      break;
    }
    if (pageNo === 1) {
      totalCount = r.data.totalCount;
      rankIssue = r.data.rankIssue || (r.data.list[0] && r.data.list[0].issue) || null;
      console.log(`[快照] totalCount=${totalCount}  rankIssue=${rankIssue}`);
    }
    list.push(...r.data.list);
    console.log(`[快照] 第 ${pageNo} 页，累计 ${list.length}/${totalCount}`);
    if (r.data.list.length < PAGE_SIZE || list.length >= (totalCount || Infinity)) break;
  }

  if (list.length === 0) {
    console.error('[快照] ❌ 未查到任何实时榜数据');
    process.exit(1);
  }

  list.sort((a, b) => Number(a.rank) - Number(b.rank));

  // 3) 写文件：带时间戳一份 + latest 一份
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  const nowIso = new Date().toISOString();
  const snapshot = {
    tenant: TENANT, rankType: RANK_TYPE, rankIssue, totalCount, listLength: list.length,
    capturedAt: nowIso, list
  };
  const stamp = nowIso.replace(/[:.]/g, '-');
  const timedPath = path.join(OUT_DIR, `realtime-snapshot-${stamp}.json`);
  const latestPath = path.join(OUT_DIR, 'realtime-latest.json');
  fs.writeFileSync(timedPath, JSON.stringify(snapshot, null, 2), 'utf-8');
  fs.writeFileSync(latestPath, JSON.stringify(snapshot, null, 2), 'utf-8');

  console.log(`[快照] ✅ 已写入:`);
  console.log(`[快照]    ${timedPath}`);
  console.log(`[快照]    ${latestPath}（验证脚本默认读这份）`);
  console.log(`[快照] 前 15 名预览:`);
  list.slice(0, 15).forEach((item) => {
    console.log(`[快照]   rank=${item.rank}  userId=${item.userId}  validBetAmount=${item.validBetAmount}  calcTime=${item.calcTime}`);
  });

  // 顺手标出"有效投注完全相同"的并列组，方便现场一眼看出 tiebreak 是否生效
  const groups = {};
  for (const item of list) {
    const key = String(item.validBetAmount);
    (groups[key] = groups[key] || []).push(item);
  }
  const tieGroups = Object.entries(groups).filter(([, arr]) => arr.length > 1);
  if (tieGroups.length) {
    console.log(`[快照] 发现 ${tieGroups.length} 组「有效投注相同」的并列:`);
    for (const [amount, arr] of tieGroups) {
      const sorted = arr.slice().sort((a, b) => Number(a.rank) - Number(b.rank));
      console.log(`[快照]   validBetAmount=${amount}: ${sorted.map(x => `rank${x.rank}/uid${x.userId}/calc${x.calcTime}`).join('  ')}`);
    }
  } else {
    console.log('[快照] 本次快照没有发现有效投注完全相同的并列组。');
  }
})().catch((e) => { console.error('[快照] 运行失败:', e.message); process.exit(1); });
