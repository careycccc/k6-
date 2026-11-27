/**
 * Limbo(ICG厂商)真实投注+后台订单核对端到端验证（"路线B"第二层的首个样本）
 *
 * 目的：证明"Playwright真实点击投注→等待结算→后台GetBetRecordPageList核对"这条
 * 完整链路是可行的——这是目前唯一一款摸清UI坐标的游戏，作为后续扩展到其它游戏
 * 的模板。viewport用430x932(iPhone Pro Max比例，已验证能看到完整投注区域)。
 *
 * 关键UI细节(均已真实截图确认，非推测)：
 *   - 首次进入会弹出"Choose a multiplier..."新手引导条，带"SKIP>"链接——不处理
 *     这个会挡住后续操作，必须先跳过(用户已指出这是硬性要求)。
 *   - 中间圆形按钮(约x=215,y=833，对应430x932 viewport)是"发射/下注"按钮，按当前
 *     显示的Bet金额和Multiplier下注。
 *   - 游戏本身是canvas(innerText为空)，所以下面的"是否存在引导"判断走DOM文本
 *     定位(getByText)优先，坐标点击兜底。
 *   - userId可以直接从GetGameUrl响应URL里的p参数(base64解码后JSON)的account字段
 *     解析出来，形如"AR2Game_300400000171255"——去掉"AR2Game_"前缀、去掉租户ID
 *     "3004"前缀、去掉前导0，剩下的就是真实userId，不需要额外调接口查。
 *
 * 后台核对复用 checkBetRecord.js 验证过的纯Node后台管理员登录+MD5签名算法(前台
 * 会员接口纯裸调签名目前跑不通，但后台管理员接口这套已验证可用，直接复用)。
 *
 * 用法：
 *   $env:ACCOUNT="2968026824"; $env:PASSWORD="qwer1234"; node limboEndToEndVerify.js
 */
const { chromium } = require('playwright');
const crypto = require('crypto');
const https = require('https');
const path = require('path');
const fs = require('fs');

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '.env');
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
const TENANT = process.env.TENANT || '3004';
const BASE_URL = ENV_FILE[`ENV_${TENANT}_BASE_DESK_URL`];
const ADMIN_URL = ENV_FILE[`ENV_${TENANT}_BASE_ADMIN_URL`];
const ADMIN_USER = ENV_FILE[`ENV_${TENANT}_ADMIN_USERNAME`];
const ADMIN_PWD = ENV_FILE[`ENV_${TENANT}_ADMIN_PASSWORD`];
const GOOGLE_SECRET = ENV_FILE[`ENV_${TENANT}_GOOGLE_SECRET`] || '';
const ACCOUNT = process.env.ACCOUNT;
const PASSWORD = process.env.PASSWORD || 'qwer1234';
const CATEGORY_CODE = 'C202505280607593192';
const SETTLE_WAIT_SEC = parseInt(process.env.SETTLE_WAIT_SEC || '20', 10);
const OUT_DIR = path.join(__dirname, 'vendor-explore-reports');
const PROFILE_DIR = path.join(OUT_DIR, 'profile-limbo-probe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== 纯Node后台管理员登录+签名(复用checkBetRecord.js验证过的实现) =====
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
  const base = { ...payload, random, language: payload.language || 'en' };
  const signature = sign(base);
  return { ...base, timestamp: Math.floor(Date.now() / 1000), signature };
}
function adminPost(api, payload, token) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(withSign(payload));
    const headers = {
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
      'Domainurl': ADMIN_URL, 'Referrer': ADMIN_URL, 'Referer': ADMIN_URL,
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const req = https.request(ADMIN_URL + api, { method: 'POST', headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => { let j = null; try { j = JSON.parse(data); } catch (e) { /* 非JSON */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}
async function adminLogin() {
  let login;
  const baseSec = Math.floor(Date.now() / 1000);
  for (const off of (GOOGLE_SECRET ? [0, -1, 1] : [null])) {
    const payload = { userName: ADMIN_USER, pwd: ADMIN_PWD };
    if (off !== null) payload.vCode = totp(GOOGLE_SECRET, off, baseSec);
    login = await adminPost('/api/Login/Login', payload);
    if ((login.json && login.json.code === 0 && login.json.data && login.json.data.token) ||
        !(login.json && (login.json.code === 1119 || login.json.code === 11 || /vcode/i.test(login.json.msg || '')))) break;
  }
  return login;
}

/** 从GetGameUrl响应URL的p参数(base64 JSON)里解析出真实userId，不用额外调接口 */
function extractUserIdFromGameUrl(gameUrl) {
  try {
    const u = new URL(gameUrl);
    const p = u.searchParams.get('p');
    const decoded = JSON.parse(Buffer.from(p, 'base64').toString('utf8'));
    // account形如 "AR2Game_300400000171255"：去掉前缀、去掉租户ID"3004"、去掉前导0
    const m = decoded.account && decoded.account.match(/_(\d+)$/);
    if (!m) return null;
    const raw = m[1]; // 如 "300400000171255"
    if (!raw.startsWith(TENANT)) return null;
    const rest = raw.slice(TENANT.length).replace(/^0+/, '');
    return rest || null;
  } catch (e) { return null; }
}

async function main() {
  if (!ACCOUNT) { console.error('必须设置 ACCOUNT 环境变量'); process.exit(1); }
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[LimboE2E] 租户=${TENANT} 账号=${ACCOUNT}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: false,
    viewport: { width: 430, height: 932 },
    args: ['--window-size=450,1000'],
    permissions: ['notifications'],
  });
  const page = context.pages()[0] || (await context.newPage());

  console.log('[LimboE2E] 登录中...');
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('[data-testid="form-input-userName"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="form-input-userName"]').fill(ACCOUNT);
  await page.locator('[data-testid="form-input-password"]').fill(PASSWORD);
  await page.locator('[data-testid="login-submit-btn"]').click({ force: true, timeout: 10000 });
  await page.waitForFunction(() => !location.pathname.includes('/login'), null, { timeout: 20000 });
  console.log('[LimboE2E] ✅ 登录成功');
  await sleep(3000);

  const lobbyUrl = `${BASE_URL}/game/allGames?categoryCode=${CATEGORY_CODE}&vendorCode=ICG&categoryType=1`;
  await page.goto(lobbyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2000);

  const firstCard = page.locator('.game-card').first();
  const [gameUrlResp, newPage] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('GetGameUrl'), { timeout: 15000 }).catch(() => null),
    context.waitForEvent('page', { timeout: 15000 }).catch(() => null),
    firstCard.click({ force: true }),
  ]);
  if (!gameUrlResp || !newPage) {
    console.error('[LimboE2E] ❌ 没能拿到GetGameUrl响应或新页面，终止');
    await context.close();
    process.exit(1);
  }
  const gameUrlBody = JSON.parse(await gameUrlResp.text());
  const gameUrl = gameUrlBody.data && gameUrlBody.data.url;
  const userId = extractUserIdFromGameUrl(gameUrl);
  console.log(`[LimboE2E] 游戏URL解析出 userId=${userId}`);
  if (!userId) {
    console.error('[LimboE2E] ❌ 无法从游戏URL解析userId，终止');
    await context.close();
    process.exit(1);
  }

  await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
  await sleep(25000); // Limbo资源加载慢，之前实测需要这个量级的等待
  console.log('[LimboE2E] 游戏应已加载完成');

  // 跳过新手引导(SKIP)：先尝试DOM文本定位(任意frame)，找不到再退回固定坐标兜底
  let skipped = false;
  for (const frame of newPage.frames()) {
    try {
      const skipLoc = frame.getByText('SKIP', { exact: false });
      if (await skipLoc.count() > 0) {
        await skipLoc.first().click({ timeout: 3000 });
        skipped = true;
        console.log('[LimboE2E] ✅ 通过DOM文本定位点击了SKIP');
        break;
      }
    } catch (e) { /* 这个frame里没有，继续试下一个 */ }
  }
  if (!skipped) {
    // 430x932截图里"SKIP>"大致在(397,551)，作为坐标兜底
    await newPage.mouse.click(397, 551).catch(() => {});
    console.log('[LimboE2E] ⚠️ DOM文本定位未找到SKIP，已用坐标兜底点击(397,551)');
  }
  await sleep(1500);

  const betAt = Date.now();
  // 中间圆形发射按钮，430x932截图确认坐标约(215,833)
  await newPage.mouse.click(215, 833);
  console.log(`[LimboE2E] 已点击发射按钮，betAt=${new Date(betAt).toISOString()}`);

  console.log(`[LimboE2E] 等待${SETTLE_WAIT_SEC}秒结算...`);
  await sleep(SETTLE_WAIT_SEC * 1000);

  const afterShot = path.join(OUT_DIR, 'limbo_after_bet.png');
  await newPage.screenshot({ path: afterShot });
  console.log(`[LimboE2E] 投注后截图: ${afterShot}`);

  await newPage.close().catch(() => {});
  await context.close();

  console.log('\n[LimboE2E] ===== 后台核对 =====');
  const login = await adminLogin();
  if (!login.json || login.json.code !== 0 || !login.json.data || !login.json.data.token) {
    console.error(`[LimboE2E] ❌ 后台管理员登录失败: ${JSON.stringify(login.json)}`);
    process.exit(1);
  }
  const adminToken = login.json.data.token;
  console.log('[LimboE2E] ✅ 后台管理员登录成功');

  const windowBegin = betAt - 10000;
  const br = await adminPost('/api/ThirdGame/GetBetRecordPageList', {
    userId: parseInt(userId, 10), beginTimeUnix: windowBegin, endTimeUnix: Date.now(),
    pageNo: 1, pageSize: 50, orderBy: 'Desc',
  }, adminToken);
  const rawList = (br.json && br.json.data && br.json.data.list) || [];
  // 实测确认：接口的beginTimeUnix/endTimeUnix不严格生效(会把更早的历史订单也
  // 一起返回)，必须客户端按betTime字段自己再筛一遍，不能直接信任接口已经按
  // 窗口过滤好了——这是本次验证暴露出的一个真实教训，不是防御性过度设计。
  const list = rawList.filter((o) => Number(o.betTime) >= windowBegin);
  console.log(`[LimboE2E] 接口原始返回 ${rawList.length} 笔(含更早历史订单，时间窗口未必生效)，`
    + `客户端按betTime>=窗口起点筛后剩 ${list.length} 笔：`);
  list.forEach((o) => {
    console.log(`  单号${o.orderNo} 厂商${o.vendorCode} 游戏${o.gameCode}/${o.gameName} 投${o.betAmount} 派${o.winAmount} orderState=${o.orderState} betTime=${new Date(Number(o.betTime)).toISOString()}`);
  });

  if (list.length === 0) {
    console.log('\n[LimboE2E] ❌ 后台回查窗口内完全查不到任何注单(存在性核验失败)');
  } else {
    const settled = list.filter((o) => Number(o.orderState) === 1);
    const unsettledWithWin = list.filter((o) => Number(o.orderState) !== 1 && parseFloat(o.winAmount || 0) > 0);
    if (unsettledWithWin.length > 0) console.log('\n[LimboE2E] 🔴 发现未结算但已派奖的异常订单！');
    else if (settled.length > 0) console.log('\n[LimboE2E] ✅ 存在已结算订单，投注+后台核对链路验证通过');
    else console.log('\n[LimboE2E] ⚠️ 存在订单但均未结算(可能需要更长等待时间)');
  }

  fs.writeFileSync(path.join(OUT_DIR, 'limbo_e2e_result.json'), JSON.stringify({ userId, betAt, list }, null, 2));
}

main().catch((e) => { console.error('[LimboE2E] 异常:', e && e.stack ? e.stack : e); process.exitCode = 1; });
