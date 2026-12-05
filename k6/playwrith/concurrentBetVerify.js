/**
 * concurrentBetVerify.js —— 一次性诊断脚本：验证"同一账号、余额只有100、两款游戏
 * 几乎同时各投注100"这个并发场景下，后端有没有并发扣款漏洞（两边都成功扣款导致
 * 余额透支变负数），而不只是看游戏客户端前端显示的Balance（前端可能各自独立做了
 * 乐观更新，不代表真实服务器余额）。
 *
 * 用法：浏览器里对账号2381109772做完"两个标签页几乎同时点击投注100"的操作后，
 * 跑本脚本查：
 *   1) /api/Users/GetPageList { account } 拿 userId（已验证写法，参考
 *      k6/tests/api/withdraw/walletUniquenessVerify.js:67-71）
 *   2) /api/Users/GetUserDetail 查真实当前余额（walletBalance+arGameAmount）
 *   3) /api/ThirdGame/GetBetRecordPageList（queryTimeType:'BetTime'，不限orderState，
 *      今天全部）查这个账号今天全部注单，看两局游戏各自的订单号/投注/派奖/状态
 *   4) /api/Financial/GetPageList 查账变流水，看扣款记录是几笔、各多少
 *
 * 只读 .env 取账号密码/密钥，不写不删任何文件；只调只读查询接口。
 *
 * 运行方式：
 *   TENANT=3004 ACCOUNT=2381109772 node k6/playwrith/concurrentBetVerify.js
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[并发核对] ❌ 找不到 ${envPath}`);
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
const ACCOUNT = process.env.ACCOUNT || '';
const COUNTRY_CODE = process.env.COUNTRY_CODE || ENV_FILE[`ENV_${TENANT}_COUNTRY_CODE`] || '91';
const GOOGLE_SECRET = process.env.GOOGLE_SECRET || ENV_FILE[`ENV_${TENANT}_GOOGLE_SECRET`] || '';

if (!ACCOUNT) {
  console.error('[并发核对] ❌ 请通过环境变量 ACCOUNT 指定要核对的会员账号(手机号,不带区号)');
  process.exit(1);
}
if (!ADMIN_URL || !ADMIN_USER) {
  console.error(`[并发核对] ❌ 租户 ${TENANT} 的后台地址/管理员账号配置不完整，请检查 .env`);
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
  return { status: resp.status, code, data: j ? j.data : null, msg: j ? j.msg : null, text };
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
      console.log(`[并发核对] 🔐 vCode=${payload.vCode}${off ? ` (窗口${off > 0 ? '+' : ''}${off})` : ''}`);
    }
    login = await postAdmin('/api/Login/Login', payload);
    if ((login.code === 0 && login.data && login.data.token) || !(login.code === 1119 || login.code === 11 || /vcode/i.test(login.msg || ''))) break;
    if (off !== null) console.log(`[并发核对]   窗口${off} 被拒: ${login.msg}`);
  }
  return login;
}

// 已验证写法：k6/tests/api/withdraw/walletUniquenessVerify.js:67-71；
// ⚠️ 2026-11-17实测确认：account参数必须带国家区号前缀(如"91"+手机号)，
// 不带区号查询会返回totalCount=0——跟前台登录memberLogin()的
// userName=COUNTRY_CODE+MEMBER_ACCOUNT是同一套拼接规则，GetPageList存的
// account字段本身就是带区号的完整值。
async function getUserIdByAccount(token, account) {
  const fullAccount = COUNTRY_CODE + account;
  const r = await postAdmin('/api/Users/GetPageList', { account: fullAccount, pageNo: 1, pageSize: 10 }, token);
  const list = (r.data && r.data.list) || [];
  if (list.length === 0) return null;
  return { userId: list[0].userId, raw: list[0] };
}

function extractBalance(data) {
  if (!data) return null;
  if (data.accountFundsRsp && typeof data.accountFundsRsp.walletBalance === 'number') {
    const wallet = data.accountFundsRsp.walletBalance;
    const gameWallet = typeof data.accountFundsRsp.arGameAmount === 'number' ? data.accountFundsRsp.arGameAmount : 0;
    return { wallet, gameWallet, total: wallet + gameWallet };
  }
  return null;
}

async function fetchAllOrdersToday(token, userId, maxPages = 20) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const seen = new Set();
  const orders = [];
  let pageNo = 1;
  while (pageNo <= maxPages) {
    const payload = {
      queryTimeType: 'BetTime',
      userId: String(userId),
      beginTimeUnix: startOfDay.getTime(),
      endTimeUnix: now.getTime(),
      pageNo,
      pageSize: 200,
      orderBy: 'Desc',
      sortField: 'BetTime',
    };
    const r = await postAdmin('/api/ThirdGame/GetBetRecordPageList', payload, token);
    if (!r || r.code !== 0 || !r.data) {
      if (r && r.code !== 0) console.log(`[并发核对] ⚠️ 查询注单第${pageNo}页失败: ${r.msg || r.code}`);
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
    await sleep(150);
  }
  // 按投注时间升序排列，方便看清楚两笔下注的先后/间隔
  orders.sort((a, b) => Number(a.betTime || 0) - Number(b.betTime || 0));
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
      orderBy: 'Desc',
    };
    const r = await postAdmin('/api/Financial/GetPageList', payload, token);
    if (!r || r.code !== 0 || !r.data) {
      if (r && r.code !== 0) console.log(`[并发核对] ⚠️ 查询账变第${pageNo}页失败: ${r.msg || r.code}`);
      break;
    }
    const list = r.data.list || [];
    for (const rec of list) {
      if (!rec.id || seen.has(rec.id)) continue;
      seen.add(rec.id);
      records.push(rec);
    }
    const totalPage = Number(r.data.totalPage) || 1;
    if (pageNo >= totalPage || list.length === 0) break;
    pageNo++;
    await sleep(150);
  }
  // orderBy参数不可信(此前已实测确认)，客户端自己按createTime升序重排
  records.sort((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));
  return records;
}

async function main() {
  console.log(`[并发核对] 登录租户${TENANT}后台 ${ADMIN_URL} ...`);
  const login = await adminLogin();
  if (!login || login.code !== 0 || !login.data || !login.data.token) {
    console.error(`[并发核对] ❌ 后台登录失败: ${JSON.stringify(login)}`);
    process.exit(1);
  }
  const token = login.data.token;
  console.log('[并发核对] ✅ 登录成功\n');

  console.log(`[并发核对] 按账号${ACCOUNT}查userId...`);
  const found = await getUserIdByAccount(token, ACCOUNT);
  if (!found) {
    console.error(`[并发核对] ❌ 查不到账号${ACCOUNT}对应的userId`);
    process.exit(1);
  }
  const userId = found.userId;
  console.log(`[并发核对] ✅ userId=${userId}\n`);

  const detailResp = await postAdmin('/api/Users/GetUserDetail', { userId: String(userId) }, token);
  const balance = extractBalance(detailResp.data);
  console.log('========== 真实后台余额(GetUserDetail) ==========');
  if (balance) {
    console.log(`主钱包walletBalance=${balance.wallet}  游戏钱包arGameAmount=${balance.gameWallet}  合计=${balance.total}`);
    if (balance.total < 0) {
      console.log('🚨 余额为负数——账户被透支了！两边并发投注的后端扣款没有互斥，存在并发安全漏洞。');
    } else if (balance.total === 0) {
      console.log('ℹ️ 余额为0，跟两个游戏客户端各自显示的0.00/0.000一致，但仍需看下面的注单明细确认：');
      console.log('   是两笔都真的各扣了100(但巧合没有变负，比如其中一笔中奖抵消了)，还是只有一笔真正成功、另一笔被后端拒绝？');
    } else {
      console.log(`ℹ️ 余额=${balance.total}，跟游戏客户端显示的0不一致，需要结合下面的注单明细判断原因。`);
    }
  } else {
    console.log('⚠️ 未能解析余额字段，原始JSON：', JSON.stringify(detailResp.data, null, 2));
  }

  console.log('\n========== 今天全部注单(含未结算，按投注时间升序) ==========');
  const orders = await fetchAllOrdersToday(token, userId);
  console.log(`共${orders.length}笔：`);
  for (const o of orders) {
    const betTime = o.betTime ? new Date(Number(o.betTime)).toLocaleString('zh-CN', { hour12: false, fractionalSecondDigits: 3 }) : '未知';
    console.log(`  订单号=${o.orderNo}  游戏=${o.gameName || o.gameCode}  厂商=${o.vendorCode}  投注时间=${betTime}  orderState=${o.orderState}  betAmount=${o.betAmount}  winAmount=${o.winAmount}  validAmount=${o.validAmount}`);
  }
  if (orders.length >= 2) {
    const betTimes = orders.map((o) => Number(o.betTime || 0)).filter((t) => t > 0);
    if (betTimes.length >= 2) {
      const gapMs = Math.max(...betTimes) - Math.min(...betTimes);
      console.log(`\n两笔投注时间间隔(全部注单跨度)：${gapMs}ms`);
    }
  }
  const totalBet = orders.reduce((s, o) => s + parseFloat(o.betAmount || 0), 0);
  const totalWin = orders.reduce((s, o) => s + parseFloat(o.winAmount || 0), 0);
  console.log(`\n今天累计：投注${totalBet.toFixed(2)}  派奖${totalWin.toFixed(2)}  净盈亏${(totalWin - totalBet).toFixed(2)}`);
  const settledCount = orders.filter((o) => Number(o.orderState) === 1).length;
  console.log(`其中已结算${settledCount}笔，非已结算${orders.length - settledCount}笔`);

  console.log('\n========== 今天全部账变流水(按createTime升序) ==========');
  const financial = await fetchAllFinancialToday(token, userId);
  console.log(`共${financial.length}笔：`);
  for (const rec of financial) {
    const ts = rec.createTime ? new Date(Number(rec.createTime)).toLocaleString('zh-CN', { hour12: false, fractionalSecondDigits: 3 }) : '未知';
    console.log(`  ${ts}  type=${rec.type}  amount=${rec.amount}  账变前=${rec.beforeAmount}→账变后=${rec.backAmount}  orderNo=${rec.orderNo || ''}`);
  }
  const betRecords = financial.filter((r) => /bet/i.test(r.type || ''));
  if (betRecords.length >= 2) {
    const ts = betRecords.map((r) => Number(r.createTime || 0));
    console.log(`\n账变流水里"投注类(含Bet关键字)"记录共${betRecords.length}笔，时间跨度${Math.max(...ts) - Math.min(...ts)}ms`);
  }

  console.log('\n========== 结论 ==========');
  console.log(`两个游戏客户端投注前账户真实余额=100，本次应各投注100。`);
  console.log(`今天实际查到${orders.length}笔游戏注单(投注合计${totalBet.toFixed(2)})，账变流水${financial.length}笔。`);
  if (orders.length === 2 && Math.abs(totalBet - 200) < 0.01) {
    console.log('🚨 两笔投注都成功了，累计投注200 > 账户余额100——后端在并发场景下没有正确互斥扣款，存在"透支"类并发安全漏洞（即使最终余额因为派奖等原因没有变成负数，扣款本身已经超过了当时的真实余额上限）。');
  } else if (orders.length === 1 || (orders.length === 2 && Math.abs(totalBet - 100) < 0.01)) {
    console.log('✅ 实际只有1笔真正下注成功(或虽然查到2笔但只有1笔计入了真实投注额)，说明后端正确拒绝了超出余额的第二笔并发投注——没有发现并发安全漏洞。游戏客户端显示的"两边都扣成0"只是前端各自乐观更新UI，不代表后端真的都扣款成功，请人工到浏览器里看一下那个"失败"的游戏客户端有没有弹错误提示(比如余额不足)。');
  } else {
    console.log('⚠️ 查到的注单/投注合计跟预期(1笔或2笔100/200)都对不上，请人工逐条核对上面的明细。');
  }
}

main().catch((e) => { console.error('[并发核对] 异常:', e); process.exit(1); });
