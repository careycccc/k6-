/**
 * verifyAuditAgainstSnapshot.js —「会员排行榜·日榜」次日审核列表 vs 前一天实时榜快照 比对（纯 Node）
 *
 * 用途：次日(比如 12-31)跑这个脚本，查 /api/Rank/GetUserRankAuditList（前一天 12-30 的
 * 审核派发记录，只有过了这一天才能查到），和 snapshotRealTimeRank.js 落地的最新实时榜
 * 快照（应该是 12-30 下班时跑的那次）逐条比对 rank/userId 对应关系是否一致。
 * 本轮只管"会员ID和名次能不能对应上"，不管金额（reviewState 当前已知是 Pending，金额
 * 多半还没真正到账）。
 *
 * 运行（PowerShell，默认读 snapshotRealTimeRank.js 落地的 state/realtime-latest.json）：
 *   $env:TENANT="3004"; node verifyAuditAgainstSnapshot.js
 *   指定具体查哪一天的审核记录(默认=快照里 capturedAt 当天)：
 *   $env:TENANT="3004"; $env:RANK_DATE="2026-12-30"; node verifyAuditAgainstSnapshot.js
 *   指定别的快照文件：
 *   $env:SNAPSHOT_FILE="D:\tmp\realtime-snapshot-xxx.json"; node verifyAuditAgainstSnapshot.js
 *
 * 产物：state/audit-verify-report-<时间戳>.json（完整比对结果，供回溯）
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '..', '..', '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[审核比对] ❌ 找不到 ${envPath}`);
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
const RANK_TYPE = parseInt(process.env.RANK_TYPE || '1', 10);
const PAGE_SIZE = Math.min(parseInt(process.env.PAGE_SIZE || '200', 10), 500);
const STATE_DIR = path.join(__dirname, 'state');
const SNAPSHOT_FILE = process.env.SNAPSHOT_FILE ? path.resolve(process.env.SNAPSHOT_FILE) : path.join(STATE_DIR, 'realtime-latest.json');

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
  if (!fs.existsSync(SNAPSHOT_FILE)) {
    console.error(`[审核比对] ❌ 找不到快照文件 ${SNAPSHOT_FILE}`);
    console.error('[审核比对]    请先跑 snapshotRealTimeRank.js 产出快照，或用 $env:SNAPSHOT_FILE 指定一份已有快照。');
    process.exit(1);
  }
  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf-8'));
  console.log(`[审核比对] 读取快照: ${SNAPSHOT_FILE}`);
  console.log(`[审核比对]   快照时间 capturedAt=${snapshot.capturedAt}  rankType=${snapshot.rankType}  共 ${snapshot.list.length} 条`);

  // 查哪一天的审核记录：默认取快照 capturedAt 当天（也就是造数/快照那天），可用 RANK_DATE 覆盖
  const RANK_DATE = process.env.RANK_DATE || (snapshot.capturedAt || '').slice(0, 10);
  if (!RANK_DATE) {
    console.error('[审核比对] ❌ 无法确定要查哪一天的审核记录，请设置 $env:RANK_DATE="YYYY-MM-DD"');
    process.exit(1);
  }
  console.log(`[审核比对] 本次核对目标日期: ${RANK_DATE}（查这一天的 GetUserRankAuditList）`);

  console.log(`[审核比对] 租户 ${TENANT}  后台 ${ADMIN_URL}  admin ${ADMIN_USER}`);

  // 1) 后台登录
  let login;
  const baseSec = Math.floor(Date.now() / 1000);
  for (const off of (GOOGLE_SECRET ? [0, -1, 1] : [null])) {
    const payload = { userName: ADMIN_USER, pwd: ADMIN_PWD };
    if (off !== null) { payload.vCode = totp(GOOGLE_SECRET, off, baseSec); console.log(`[审核比对] 🔐 vCode=${payload.vCode}${off ? ` (窗口${off > 0 ? '+' : ''}${off})` : ''}`); }
    login = await post('/api/Login/Login', payload);
    if ((login.code === 0 && login.data && login.data.token) || !(login.code === 1119 || login.code === 11 || /vcode/i.test(login.msg || ''))) break;
  }
  const token = login.data && login.data.token;
  if (login.code !== 0 || !token) {
    console.error(`[审核比对] ❌ 后台登录失败: code=${login.code} msg=${login.msg || login.text.slice(0, 200)}`);
    process.exit(1);
  }
  console.log('[审核比对] ✅ 后台登录成功');

  // 2) 分页拉审核列表
  const auditList = [];
  const rankDateMin = `${RANK_DATE} 00:00:00`;
  const rankDateMax = `${RANK_DATE} 23:59:59`;
  for (let pageNo = 1; pageNo <= 50; pageNo++) {
    const r = await post('/api/Rank/GetUserRankAuditList', { rankType: RANK_TYPE, rankDateMin, rankDateMax, pageNo, pageSize: PAGE_SIZE, orderBy: 'Asc' }, token);
    if (r.code !== 0 || !r.data || !Array.isArray(r.data.list)) {
      console.error(`[审核比对] ❌ 第 ${pageNo} 页失败: code=${r.code} msg=${r.msg || r.text.slice(0, 200)}`);
      break;
    }
    auditList.push(...r.data.list);
    console.log(`[审核比对] 第 ${pageNo} 页，累计 ${auditList.length}/${r.data.totalCount}`);
    if (r.data.list.length < PAGE_SIZE) break;
  }

  if (auditList.length === 0) {
    console.error(`[审核比对] ❌ ${RANK_DATE} 这天查不到任何审核记录。`);
    console.error('[审核比对]    可能：(1) 日期不对，试试 $env:RANK_DATE 指定别的日期；');
    console.error('[审核比对]          (2) 这天的结算/生成审核记录还没跑完，过会再试；');
    console.error('[审核比对]          (3) rankDateMin/rankDateMax 的日期格式和后台实际要求的不一致，需要对照真实后台页面的请求抓包核实。');
    process.exit(1);
  }
  console.log(`[审核比对] ✅ 查到 ${RANK_DATE} 这天审核记录共 ${auditList.length} 条，reviewState 分布: ${JSON.stringify(
    auditList.reduce((acc, x) => { acc[x.reviewState] = (acc[x.reviewState] || 0) + 1; return acc; }, {})
  )}`);

  // 3) 比对：按 userId 建两份索引，逐条核对 rank 是否一致
  const snapByUser = new Map(snapshot.list.map(x => [String(x.userId), x]));
  const auditByUser = new Map(auditList.map(x => [String(x.userId), x]));

  const matched = [];      // 两边都有，rank 一致
  const rankMismatch = []; // 两边都有，rank 不一致
  const onlyInSnapshot = []; // 只在快照里，审核列表没有
  const onlyInAudit = [];    // 只在审核列表里，快照没有

  for (const [userId, snapItem] of snapByUser) {
    const auditItem = auditByUser.get(userId);
    if (!auditItem) { onlyInSnapshot.push({ userId, snapRank: snapItem.rank, snapValidBetAmount: snapItem.validBetAmount }); continue; }
    if (String(snapItem.rank) === String(auditItem.rank)) {
      matched.push({ userId, rank: snapItem.rank });
    } else {
      rankMismatch.push({ userId, snapRank: snapItem.rank, auditRank: auditItem.rank, validBetAmount: snapItem.validBetAmount });
    }
  }
  for (const [userId, auditItem] of auditByUser) {
    if (!snapByUser.has(userId)) onlyInAudit.push({ userId, auditRank: auditItem.rank });
  }

  console.log(`[审核比对] ========== 比对结果 ==========`);
  console.log(`[审核比对] rank 完全一致: ${matched.length}`);
  console.log(`[审核比对] rank 不一致(同一个userId两边rank不同): ${rankMismatch.length}`);
  console.log(`[审核比对] 只在快照出现(审核列表没有，可能未入选/未结算): ${onlyInSnapshot.length}`);
  console.log(`[审核比对] 只在审核列表出现(快照没有，异常，需要留意): ${onlyInAudit.length}`);

  if (rankMismatch.length) {
    console.log(`[审核比对] ⚠️ rank 不一致明细:`);
    rankMismatch.forEach(x => console.log(`[审核比对]   userId=${x.userId}  快照rank=${x.snapRank}  审核rank=${x.auditRank}  validBetAmount=${x.validBetAmount}`));
  }
  if (onlyInAudit.length) {
    console.log(`[审核比对] ⚠️ 只在审核列表出现的明细（快照本来应该是全量，正常不该有这种情况）:`);
    onlyInAudit.forEach(x => console.log(`[审核比对]   userId=${x.userId}  审核rank=${x.auditRank}`));
  }

  const verdict = (rankMismatch.length === 0 && onlyInAudit.length === 0) ? 'PASS' : 'MISMATCH';
  console.log(`[审核比对] ========== 结论: ${verdict} ==========`);

  // 4) 落地报告
  if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(STATE_DIR, `audit-verify-report-${stamp}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({
    tenant: TENANT, rankType: RANK_TYPE, rankDate: RANK_DATE,
    snapshotFile: SNAPSHOT_FILE, snapshotCapturedAt: snapshot.capturedAt,
    verifiedAt: new Date().toISOString(), verdict,
    summary: { matched: matched.length, rankMismatch: rankMismatch.length, onlyInSnapshot: onlyInSnapshot.length, onlyInAudit: onlyInAudit.length },
    rankMismatch, onlyInSnapshot, onlyInAudit, matched
  }, null, 2), 'utf-8');
  console.log(`[审核比对] 完整报告已写入: ${reportPath}`);
})().catch((e) => { console.error('[审核比对] 运行失败:', e.message); process.exit(1); });
