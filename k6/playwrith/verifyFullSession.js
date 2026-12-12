/**
 * verifyFullSession.js —— 一次性诊断脚本：核对170166账号"场景A+场景B"两轮
 * 并发复现测试期间，整体资金数据是否正常（不只是查有没有"未结算"异常订单，
 * 而是完整核对：余额变化 vs 游戏盈亏(投注-派奖) vs 账变流水净额，三方会计
 * 恒等式是否吻合）。
 *
 * 逻辑对齐 betVerifyInteractive.js 的核对公式：
 *   预期余额变化 = 游戏盈亏(投注-派奖) + 充值 - 提现 + 活动奖励
 *   账变流水净额 应该严格等于 实际余额变化（不依赖对type字段语义的假设）
 *
 * 只读 .env 取账号密码/密钥，不写不删任何文件；只调只读查询接口。
 *
 * 运行方式：
 *   TENANT=3004 USER_ID=170166 node k6/playwrith/verifyFullSession.js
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
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function fmt(n) { return round2(n).toFixed(2); }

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

async function getUserDetail(token, userId) {
  const r = await postAdmin('/api/Users/GetUserDetail', { userId: Number(userId) }, token);
  return r;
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
      orderState: 1,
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

async function fetchAllFinancialToday(token, userId, maxPages = 10) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const seen = new Set();
  const records = [];
  let pageNo = 1;
  while (pageNo <= maxPages) {
    const payload = {
      searchUserIdType: 1,
      userId: Number(userId),
      startTime: startOfDay.getTime(),
      endTime: now.getTime(),
      pageNo,
      pageSize: 200,
      orderBy: 'Asc', // 正序，方便拿最早一条做"今天起点余额"
    };
    const r = await postAdmin('/api/Financial/GetPageList', payload, token);
    if (!r || r.code !== 0 || !r.data) break;
    const list = r.data.list || [];
    for (const rec of list) {
      const key = rec.id || `${rec.orderNo}_${rec.type}_${rec.amount}_${rec.createTime}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(rec);
    }
    const totalPage = Number(r.data.totalPage) || 1;
    if (pageNo >= totalPage || list.length === 0) break;
    pageNo++;
    await sleep(200);
  }
  return records;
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

  // 1. 当前余额
  const detail = await getUserDetail(token, USER_ID);
  if (detail.code !== 0 || !detail.data) {
    console.error(`[诊断] ❌ 查询会员详情失败: ${JSON.stringify(detail)}`);
    process.exit(1);
  }
  const fundsRsp = detail.data.accountFundsRsp || {};
  const walletBalance = parseFloat(fundsRsp.walletBalance || 0);
  const arGameAmount = parseFloat(fundsRsp.arGameAmount || 0);
  const currentBalance = round2(walletBalance + arGameAmount);
  const activeToday = detail.data.activeTodayRsp || {};
  const rechargeAmount = parseFloat(activeToday.rechargesAmount || 0);
  const withdrawAmount = parseFloat(activeToday.withdrawAmount || 0);
  const activityRewards = parseFloat(activeToday.activityRewards || 0);
  const officialBetAmount = parseFloat(activeToday.betAmount || 0);
  const officialPrizeAmount = parseFloat(activeToday.prizeAmount || 0);

  console.log(`[诊断] 当前余额: ${fmt(currentBalance)} (wallet=${fmt(walletBalance)} + arGame=${fmt(arGameAmount)})`);
  console.log(`[诊断] 今日官方统计: 累计投注=${fmt(officialBetAmount)}  累计派奖=${fmt(officialPrizeAmount)}  充值=${fmt(rechargeAmount)}  提现=${fmt(withdrawAmount)}  活动奖励=${fmt(activityRewards)}\n`);

  // 2. 今天全部已结算订单
  const orders = await fetchAllOrdersToday(token, USER_ID);
  let totalBet = 0, totalWin = 0;
  const byGame = {};
  for (const o of orders) {
    const bet = parseFloat(o.betAmount || 0);
    const win = parseFloat(o.winAmount || 0);
    totalBet += bet;
    totalWin += win;
    const key = `${o.gameName || o.gameCode || '未知'}（${o.vendorCode || ''}）`;
    if (!byGame[key]) byGame[key] = { count: 0, bet: 0, win: 0 };
    byGame[key].count++;
    byGame[key].bet += bet;
    byGame[key].win += win;
  }
  const gameProfit = round2(totalWin - totalBet);
  console.log(`[诊断] 今天已结算注单: ${orders.length}笔，按游戏分组：`);
  for (const k in byGame) {
    const g = byGame[k];
    console.log(`    ${k}: ${g.count}笔  投注${fmt(g.bet)}  派奖${fmt(g.win)}  盈亏${fmt(g.win - g.bet)}`);
  }
  console.log(`  合计: ${orders.length}笔  投注${fmt(totalBet)}  派奖${fmt(totalWin)}  游戏盈亏${fmt(gameProfit)}\n`);

  // 官方统计核对（三方独立数据源之一）
  const officialProfit = round2(officialPrizeAmount - officialBetAmount);
  const officialCheck = Math.abs(gameProfit - officialProfit) < 0.01
    ? '✅ 注单统计(投注-派奖)与后台官方今日统计一致'
    : `⚠️ 注单统计盈亏${fmt(gameProfit)} ≠ 官方统计盈亏${fmt(officialProfit)}（官方投注${fmt(officialBetAmount)}/官方派奖${fmt(officialPrizeAmount)}）`;
  console.log(`[诊断] ${officialCheck}\n`);

  // 3. 账变流水（会计恒等式核对）
  const financialRaw = await fetchAllFinancialToday(token, USER_ID);
  if (financialRaw.length === 0) {
    console.log('[诊断] ⚠️ 账变流水查询为空，无法做会计恒等式核对');
    return;
  }
  // 不依赖后端orderBy参数是否真的生效，客户端自己按createTime正序重排一次，
  // 确保financial[0]真的是"今天最早"的一条，而不是倒序返回的"最新"一条。
  const financial = [...financialRaw].sort((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));
  const now_ = new Date();
  const startOfDay_ = new Date(now_.getFullYear(), now_.getMonth(), now_.getDate(), 0, 0, 0, 0);
  console.log(`[诊断] 今天0点时间戳=${startOfDay_.getTime()}，查到的账变记录时间范围: ${new Date(Number(financial[0].createTime)).toLocaleString('zh-CN')} ~ ${new Date(Number(financial[financial.length - 1].createTime)).toLocaleString('zh-CN')}`);
  const outOfRange = financial.filter((r) => Number(r.createTime) < startOfDay_.getTime() || Number(r.createTime) > now_.getTime());
  if (outOfRange.length > 0) {
    console.log(`[诊断] ⚠️ 发现${outOfRange.length}笔记录的createTime超出"今天"范围（时间过滤可能未生效），明细：`);
    for (const r of outOfRange) {
      console.log(`    ${new Date(Number(r.createTime)).toLocaleString('zh-CN')}  type=${r.type}  amount=${r.amount}`);
    }
  }
  const finNetAmount = round2(financial.reduce((s, r) => s + Number(r.amount || 0), 0));
  const startBalance = round2(parseFloat(financial[0].beforeAmount || 0));
  const expectedBalanceFromFinancial = round2(startBalance + finNetAmount);

  const byType = {};
  for (const rec of financial) {
    const t = rec.type || '未知类型';
    if (!byType[t]) byType[t] = { count: 0, sum: 0 };
    byType[t].count++;
    byType[t].sum += Number(rec.amount || 0);
  }
  console.log(`[诊断] 今天账变流水: ${financial.length}笔，按类型分组：`);
  for (const t in byType) {
    console.log(`    ${t}: ${byType[t].count}笔  净额${fmt(byType[t].sum)}`);
  }
  console.log(`  账变净额合计: ${fmt(finNetAmount)}`);
  console.log(`  今天起点余额(最早一条记录的beforeAmount): ${fmt(startBalance)}`);
  console.log(`  起点余额 + 账变净额 = ${fmt(expectedBalanceFromFinancial)}  实际当前余额 = ${fmt(currentBalance)}`);

  const finCheck = Math.abs(expectedBalanceFromFinancial - currentBalance) < 0.01
    ? '✅ 账变流水净额与实际余额完全吻合（会计恒等式验证通过）'
    : `⚠️ 不一致，差额${fmt(currentBalance - expectedBalanceFromFinancial)}`;
  console.log(`  ${finCheck}\n`);

  // 4. 非游戏科目核对（充值/提现/活动奖励 + 游戏盈亏 应该 = 起点到现在的余额变化）
  const nonGameAdjustment = round2(rechargeAmount - withdrawAmount + activityRewards);
  const expectedDeltaFromOrders = round2(gameProfit + nonGameAdjustment);
  const actualDelta = round2(currentBalance - startBalance);
  console.log(`[诊断] 今天实际余额变化: ${fmt(actualDelta)}（${fmt(startBalance)} → ${fmt(currentBalance)}）`);
  console.log(`[诊断] 预期余额变化(注单口径) = 游戏盈亏${fmt(gameProfit)} + 充值${fmt(rechargeAmount)} - 提现${fmt(withdrawAmount)} + 活动奖励${fmt(activityRewards)} = ${fmt(expectedDeltaFromOrders)}`);
  const deltaCheck = Math.abs(actualDelta - expectedDeltaFromOrders) < 0.01
    ? '✅ 注单口径与实际余额变化完全吻合'
    : `⚠️ 不一致，差额${fmt(actualDelta - expectedDeltaFromOrders)}（可能存在未结算/漏算的订单，可用 checkAbnormalOrders.js 排查）`;
  console.log(`  ${deltaCheck}\n`);

  console.log('========== 总结 ==========');
  console.log(`今日累计: ${orders.length}笔注单（已结算） + ${financial.length}笔账变记录`);
  console.log(officialCheck);
  console.log(finCheck);
  console.log(deltaCheck);
}

main().catch((e) => { console.error('[诊断] 异常:', e); process.exit(1); });
