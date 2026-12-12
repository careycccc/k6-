/**
 * checkAbnormalOrders.js —— 一次性诊断脚本：复现验证"订单状态未同步更新"bug
 * 是否已经修复。
 *
 * 用法：在浏览器里对某个会员账号做"单笔订单多次结算"场景（连锁消除/免费旋转/
 * Bonus特性），跑完后执行本脚本，直接查：
 *   1) 后台 /api/ThirdGame/GetBetRecordPageList（queryTimeType:'BetTime'，不
 *      加 orderState 过滤，查今天全部下注），筛出 orderState!==1 的"未结算"
 *      订单——这是 betVerifyInteractive.js 里 fetchTodayAbnormalOrders 2026-
 *      11-16 实测修复后的同一套查询口径（之前误用 SettleTime 导致永远查不到）。
 *   2) 对每笔异常订单，用 /api/Financial/GetPageList 按 orderNo 精确查它的
 *      账变记录，确认是否存在对应的 GameEnd/GameBet 记录(钱已经到账)。
 *
 * 判定：如果修复已生效，异常订单列表应为空（或在等待SLA之后查到的订单都已
 * 正常同步为 orderState=1）；如果仍然查到"派奖已到账但状态非1"的订单，说明
 * 问题复现，修复未生效或未覆盖这个场景。
 *
 * 只读 .env 取账号密码/密钥，不写不删任何文件；只调只读查询接口。
 *
 * 运行方式：
 *   TENANT=3004 USER_ID=170166 node k6/playwrith/checkAbnormalOrders.js
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[诊断] ❌ 找不到 ${envPath}`);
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
const LANG = process.env.LANG_CODE || 'zh';
const USER_ID = process.env.USER_ID || '';
const GOOGLE_SECRET = process.env.GOOGLE_SECRET || ENV_FILE[`ENV_${TENANT}_GOOGLE_SECRET`] || '';

if (!USER_ID) {
  console.error('[诊断] ❌ 请通过环境变量 USER_ID 指定要核对的会员ID');
  process.exit(1);
}
if (!ADMIN_URL || !ADMIN_USER) {
  console.error(`[诊断] ❌ 租户 ${TENANT} 的后台地址/管理员账号配置不完整，请检查 .env`);
  process.exit(1);
}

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
  const base = { ...payload, random, language: payload.language || LANG };
  const signature = sign(base);
  return { ...base, timestamp: Math.floor(Date.now() / 1000), signature };
}

async function post(baseUrl, api, payload, token) {
  const headers = { 'Content-Type': 'application/json', 'Domainurl': baseUrl, 'Referrer': baseUrl };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const resp = await fetch(`${baseUrl}${api}`, { method: 'POST', headers, body: JSON.stringify(withSign(payload)) });
  const text = await resp.text();
  let j = null; try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  const code = j ? (j.msgCode !== undefined ? j.msgCode : j.code) : null;
  return { status: resp.status, code, data: j ? j.data : null, msg: j ? j.msg : null };
}
const postAdmin = (api, payload, token) => post(ADMIN_URL, api, payload, token);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function adminLogin() {
  let login;
  const baseSec = Math.floor(Date.now() / 1000);
  for (const off of (GOOGLE_SECRET ? [0, -1, 1] : [null])) {
    const payload = { userName: ADMIN_USER, pwd: ADMIN_PWD };
    if (off !== null) {
      payload.vCode = totp(GOOGLE_SECRET, off, baseSec);
      console.log(`[诊断] 🔐 vCode=${payload.vCode}${off ? ` (窗口${off > 0 ? '+' : ''}${off})` : ''}`);
    }
    login = await postAdmin('/api/Login/Login', payload);
    if ((login.code === 0 && login.data && login.data.token) || !(login.code === 1119 || login.code === 11 || /vcode/i.test(login.msg || ''))) break;
    if (off !== null) console.log(`[诊断]   窗口${off} 被拒: ${login.msg}`);
  }
  return login;
}

async function fetchAllOrdersToday(token, userId, maxPages = 30) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const beginTimeUnix = startOfDay.getTime();
  const endTimeUnix = now.getTime();
  const seen = new Set();
  const orders = [];
  let pageNo = 1;
  while (pageNo <= maxPages) {
    const payload = {
      queryTimeType: 'BetTime',
      userId: String(userId),
      beginTimeUnix,
      endTimeUnix,
      pageNo,
      pageSize: 200,
      orderBy: 'Desc',
      sortField: 'BetTime',
    };
    const r = await postAdmin('/api/ThirdGame/GetBetRecordPageList', payload, token);
    if (!r || r.code !== 0 || !r.data) {
      if (r && r.code !== 0) console.log(`[诊断] ⚠️ 查询第${pageNo}页失败: ${r.msg || r.code}`);
      break;
    }
    const list = r.data.list || [];
    for (const o of list) {
      if (!o.orderNo || seen.has(o.orderNo)) continue;
      seen.add(o.orderNo);
      orders.push(o);
    }
    const totalPage = Number(r.data.totalPage) || 1;
    if (pageNo >= totalPage || list.length === 0) break;
    pageNo++;
    await sleep(200);
  }
  return orders;
}

async function fetchFinancialByOrderNo(token, userId, orderNoPrefix) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const payload = {
    searchUserIdType: 1,
    userId: Number(userId),
    startTime: startOfDay.getTime(),
    endTime: now.getTime(),
    pageNo: 1,
    pageSize: 500,
    orderBy: 'Desc',
  };
  const r = await postAdmin('/api/Financial/GetPageList', payload, token);
  if (!r || r.code !== 0 || !r.data) return [];
  const list = r.data.list || [];
  return list.filter((rec) => (rec.orderNo || '').startsWith(orderNoPrefix));
}

async function main() {
  console.log(`[诊断] 登录租户${TENANT}后台 ${ADMIN_URL} ...`);
  const login = await adminLogin();
  if (!login || login.code !== 0 || !login.data || !login.data.token) {
    console.error(`[诊断] ❌ 后台登录失败: ${JSON.stringify(login)}`);
    process.exit(1);
  }
  const token = login.data.token;
  console.log('[诊断] ✅ 登录成功\n');

  console.log(`[诊断] 查询 userId=${USER_ID} 今天全部注单(BetTime窗口)...`);
  const orders = await fetchAllOrdersToday(token, USER_ID);
  console.log(`[诊断] 共查到 ${orders.length} 笔订单（去重后）\n`);

  const abnormal = orders.filter((o) => Number(o.orderState) !== 1);
  console.log(`[诊断] 其中 orderState!==1（未结算）的异常订单: ${abnormal.length} 笔`);

  if (abnormal.length === 0) {
    console.log('[诊断] ✅ 没有发现任何"未结算"状态的订单——修复生效（至少这次复现尝试没有触发）。');
    return;
  }

  for (const o of abnormal) {
    const betTime = o.betTime ? new Date(Number(o.betTime)).toLocaleString('zh-CN') : '未知';
    console.log(`\n  订单号=${o.orderNo}  游戏=${o.gameName || o.gameCode}  投注时间=${betTime}  orderState=${o.orderState}  betAmount=${o.betAmount}  winAmount=${o.winAmount}`);
    const fin = await fetchFinancialByOrderNo(token, USER_ID, o.orderNo);
    if (fin.length === 0) {
      console.log('    ⚠️ 账变流水里查不到这笔订单对应的记录——可能还在处理中，或者钱确实没到账');
    } else {
      const sum = fin.reduce((s, r) => s + Number(r.amount || 0), 0);
      console.log(`    账变记录(${fin.length}条, amount之和=${sum.toFixed(2)}):`);
      for (const rec of fin) {
        console.log(`      ${new Date(Number(rec.createTime)).toLocaleString('zh-CN')}  type=${rec.type}  amount=${rec.amount}  账变前${rec.beforeAmount}→账变后${rec.backAmount}`);
      }
      console.log(`    👉 结论: 派奖${fin.length > 0 ? '已经' : '未'}计入账户，但订单状态仍为 ${o.orderState}（非1=已结算）——bug复现`);
    }
  }
}

main().catch((e) => { console.error('[诊断] 异常:', e); process.exit(1); });
