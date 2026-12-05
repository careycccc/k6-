/**
 * 三方游戏真实投注+后台订单核对端到端验证（"路线B"第二层通用模板）
 *
 * 由 limboEndToEndVerify.js 泛化而来，支持任意厂商/大厅第几张卡片/自定义点击
 * 坐标，这样每摸清一款新游戏的UI，不需要新建文件，只要换参数重跑即可。
 *
 * 三种模式：
 *   DRY_RUN=true  —— 只登录+进游戏+等加载+截图，不点任何按钮，用来摸清新游戏的
 *                     UI坐标(新手引导跳过按钮在哪、下注/发射按钮在哪)。
 *   AUTO_CLASSIFY=true —— 加载完成后先截图，跟gameTypes/library.json里已知样本做
 *                     CLIP相似度检索(命中直接套用坐标规则走正式验证；未命中自动
 *                     降级为DRY_RUN截图，提示改用人工摸坐标)。详见gameTypeClassifier.js。
 *   都不传/false —— 手动模式：处理新手引导→点手填的BET_X/BET_Y→等结算→后台核对。
 *   WRITE_BACK=true 可以跟手动模式或AUTO_CLASSIFY命中后的流程叠加：正式验证确认
 *                     后台已结算后，把这次"加载完成"截图+最终坐标写回类型库。
 *
 * 已验证的技术要点(详见 limboEndToEndVerify.js 的注释，不重复)：
 *   - viewport用430x932(iPhone Pro Max比例)
 *   - userId从GetGameUrl响应URL的p参数(base64 JSON)里解析，不用额外调接口
 *   - 后台核对复用checkBetRecord.js验证过的纯Node管理员登录+MD5签名
 *   - GetBetRecordPageList的时间窗口参数不严格生效，必须客户端按betTime二次过滤
 *
 * 用法：
 *   # 第一步：摸坐标(只截图不下注)
 *   $env:ACCOUNT="xxx"; $env:VENDOR="ICG"; $env:GAME_INDEX="2"; $env:DRY_RUN="true"; node gameEndToEndVerify.js
 *   # 第二步：确认坐标后正式验证，顺便写回类型库供以后自动分类复用
 *   $env:ACCOUNT="xxx"; $env:VENDOR="ICG"; $env:GAME_INDEX="2"; $env:BET_X="215"; $env:BET_Y="833";
 *   $env:WRITE_BACK="true"; $env:TYPE_ID="icg_xxx"; $env:TYPE_LABEL="slots-single-click"; node gameEndToEndVerify.js
 *   # 之后遇到新游戏，优先试一次自动分类
 *   $env:ACCOUNT="xxx"; $env:VENDOR="ICG"; $env:GAME_INDEX="5"; $env:AUTO_CLASSIFY="true"; node gameEndToEndVerify.js
 *
 * 参数(环境变量)：
 *   TENANT/ACCOUNT/PASSWORD  同其它脚本
 *   VENDOR        厂商vendorCode(默认ICG)
 *   GAME_INDEX    大厅第几张卡片，从0开始(默认0)
 *   DRY_RUN       true=只截图不下注(默认false)
 *   AUTO_CLASSIFY true=加载完成后先自动分类，命中则自动套用坐标(默认false)
 *   SKIP_TEXT     新手引导跳过按钮的文本(默认'SKIP'，传空字符串表示不处理这一步；AUTO_CLASSIFY命中时会被库里的值覆盖)
 *   SKIP_X/SKIP_Y 新手引导跳过按钮的坐标兜底(DOM文本定位失败时用，不传则跳过兜底)
 *   BET_X/BET_Y   下注/发射按钮坐标(手动模式必填；AUTO_CLASSIFY命中时会被自动算出的坐标覆盖)
 *   EXTRA_CLICKS  点完BET后还要依次点的坐标，格式"x1,y1;x2,y2;..."(排雷类游戏每列选一格用这个)
 *   GRID_COLS/GRID_ROW_Y  排雷类游戏的另一种写法：N列、统一点第几行(配合EXTRA_CLICKS二选一，写WRITE_BACK记录时用这个描述更紧凑)
 *   EXTRA_CLICK_GAP_MS 附加点击之间的间隔(默认800ms)
 *   LOAD_WAIT_MS  游戏加载等待(默认25000ms)
 *   SETTLE_WAIT_SEC 下注后等待结算秒数(默认20)
 *   WRITE_BACK    true=后台核对确认已结算后，把这次坐标写回gameTypes/library.json(默认false)
 *   TYPE_ID       配合WRITE_BACK：写入库的记录id，必须唯一(如"icg_newslot1")
 *   TYPE_LABEL    配合WRITE_BACK：玩法类型标签，如"slots-single-click"
 *   GAME_NAME     配合WRITE_BACK：游戏显示名，默认用VENDOR代替
 */
const { chromium } = require('playwright');
const crypto = require('crypto');
const https = require('https');
const path = require('path');
const fs = require('fs');
const { classify, appendToLibrary } = require('./gameTypeClassifier');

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
const VENDOR = process.env.VENDOR || 'ICG';
const GAME_INDEX = parseInt(process.env.GAME_INDEX || '0', 10);
const DRY_RUN = process.env.DRY_RUN === 'true';
const AUTO_CLASSIFY = process.env.AUTO_CLASSIFY === 'true';
const WRITE_BACK = process.env.WRITE_BACK === 'true';
const TYPE_ID = process.env.TYPE_ID || '';
const TYPE_LABEL = process.env.TYPE_LABEL || 'unknown';
const GAME_NAME = process.env.GAME_NAME || '';
// 下面几个在AUTO_CLASSIFY命中已知类型时会被动态覆盖，所以用let
let SKIP_TEXT = process.env.SKIP_TEXT !== undefined ? process.env.SKIP_TEXT : 'SKIP';
const SKIP_X = process.env.SKIP_X ? parseInt(process.env.SKIP_X, 10) : null;
const SKIP_Y = process.env.SKIP_Y ? parseInt(process.env.SKIP_Y, 10) : null;
let BET_X = process.env.BET_X ? parseInt(process.env.BET_X, 10) : null;
let BET_Y = process.env.BET_Y ? parseInt(process.env.BET_Y, 10) : null;
// 点完BET后，有些游戏(如Mines/排雷类)需要再多步交互才会真正结算，
// 格式: "x1,y1;x2,y2;..."，点BET之后依次点击，每次点击间隔EXTRA_CLICK_GAP_MS
let EXTRA_CLICKS = (process.env.EXTRA_CLICKS || '')
  .split(';').map((s) => s.trim()).filter(Boolean)
  .map((pair) => pair.split(',').map((n) => parseInt(n.trim(), 10)));
const EXTRA_CLICK_GAP_MS = parseInt(process.env.EXTRA_CLICK_GAP_MS || '800', 10);
const GRID_COLS = process.env.GRID_COLS ? parseInt(process.env.GRID_COLS, 10) : null;
const GRID_ROW_Y = process.env.GRID_ROW_Y ? parseInt(process.env.GRID_ROW_Y, 10) : null;
const CATEGORY_CODE = 'C202505280607593192';
const LOAD_WAIT_MS = parseInt(process.env.LOAD_WAIT_MS || '25000', 10);
const SETTLE_WAIT_SEC = parseInt(process.env.SETTLE_WAIT_SEC || '20', 10);
const OUT_DIR = path.join(__dirname, 'vendor-explore-reports');
const PROFILE_DIR = path.join(OUT_DIR, 'profile-limbo-probe');
const TAG = `${VENDOR}#${GAME_INDEX}`;
const VIEWPORT = { width: 430, height: 932 };

/** 把库里的坐标规则(百分比)按当前viewport换算成EXTRA_CLICKS数组(排雷类用) */
function buildExtraClicksFromRule(rule) {
  if (rule.extraClicksPct && rule.extraClicksPct.length) {
    return rule.extraClicksPct.map((p) => [Math.round(p.x * VIEWPORT.width), Math.round(p.y * VIEWPORT.height)]);
  }
  if (rule.gridCols) {
    const colWidth = VIEWPORT.width / rule.gridCols;
    const y = Math.round(rule.gridRowPct * VIEWPORT.height);
    const clicks = [];
    for (let i = 0; i < rule.gridCols; i++) clicks.push([Math.round(colWidth * (i + 0.5)), y]);
    return clicks;
  }
  return [];
}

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

/**
 * 从GetGameUrl响应URL里解析出真实userId，不用额外调接口。
 * 不同厂商URL结构不同，已知两种：
 *   ICG等: ?p=<base64 JSON>，JSON里account字段形如"AR2Game_300400000171255"
 *   9G(Spribe): ?user=30040000171255&token=...，user参数本身就是"租户ID+补零+真实userId"
 * 两种都是去掉租户ID前缀再去前导0剩下的部分。
 */
function extractUserIdFromGameUrl(gameUrl) {
  const stripTenantPrefix = (raw) => {
    if (!raw || !raw.startsWith(TENANT)) return null;
    return raw.slice(TENANT.length).replace(/^0+/, '') || null;
  };
  try {
    const u = new URL(gameUrl);
    const p = u.searchParams.get('p');
    if (p) {
      const decoded = JSON.parse(Buffer.from(p, 'base64').toString('utf8'));
      const m = decoded.account && decoded.account.match(/_(\d+)$/);
      if (m) return stripTenantPrefix(m[1]);
    }
    const userParam = u.searchParams.get('user');
    if (userParam) return stripTenantPrefix(userParam);
    return null;
  } catch (e) { return null; }
}

async function main() {
  if (!ACCOUNT) { console.error('必须设置 ACCOUNT 环境变量'); process.exit(1); }
  if (!DRY_RUN && !AUTO_CLASSIFY && (BET_X === null || BET_Y === null)) {
    console.error('手动模式必须设置 BET_X/BET_Y(下注按钮坐标)；先用 DRY_RUN=true 摸坐标，或用 AUTO_CLASSIFY=true 自动分类');
    process.exit(1);
  }
  if (WRITE_BACK && !TYPE_ID) {
    console.error('WRITE_BACK=true 必须同时设置 TYPE_ID(写入库的唯一记录id)');
    process.exit(1);
  }
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  const modeLabel = AUTO_CLASSIFY ? 'AUTO_CLASSIFY(自动分类)' : (DRY_RUN ? 'DRY_RUN(只截图)' : '手动模式');
  console.log(`[${TAG}] 租户=${TENANT} 账号=${ACCOUNT} 模式=${modeLabel}${WRITE_BACK ? ' +WRITE_BACK' : ''}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: false,
    viewport: VIEWPORT,
    args: ['--window-size=450,1000'],
    permissions: ['notifications'],
  });
  try {
  const page = context.pages()[0] || (await context.newPage());

  console.log(`[${TAG}] 登录中...`);
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('[data-testid="form-input-userName"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="form-input-userName"]').fill(ACCOUNT);
  await page.locator('[data-testid="form-input-password"]').fill(PASSWORD);
  await page.locator('[data-testid="login-submit-btn"]').click({ force: true, timeout: 10000 });
  await page.waitForFunction(() => !location.pathname.includes('/login'), null, { timeout: 20000 });
  console.log(`[${TAG}] ✅ 登录成功`);
  await sleep(3000);

  const lobbyUrl = `${BASE_URL}/game/allGames?categoryCode=${CATEGORY_CODE}&vendorCode=${VENDOR}&categoryType=1`;
  await page.goto(lobbyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2000);

  const card = page.locator('.game-card').nth(GAME_INDEX);
  const [gameUrlResp, newPage] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('GetGameUrl'), { timeout: 15000 }).catch(() => null),
    context.waitForEvent('page', { timeout: 15000 }).catch(() => null),
    card.click({ force: true }),
  ]);
  if (!gameUrlResp || !newPage) {
    throw new Error('没能拿到GetGameUrl响应或新页面，终止');
  }
  const gameUrlBody = JSON.parse(await gameUrlResp.text());
  const gameUrl = gameUrlBody.data && gameUrlBody.data.url;
  const userId = extractUserIdFromGameUrl(gameUrl);
  console.log(`[${TAG}] 游戏URL: ${gameUrl}`);
  console.log(`[${TAG}] 解析出 userId=${userId}`);

  await newPage.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
  await sleep(LOAD_WAIT_MS);
  console.log(`[${TAG}] 游戏应已加载完成`);

  // 不管走哪种模式，都先留一张"加载完成、未操作"的截图——这是分类检索的比对对象，
  // 也是WRITE_BACK写回类型库时存进去的参考图。
  const loadedShotPath = path.join(OUT_DIR, `loaded_${VENDOR}_${GAME_INDEX}.png`);
  await newPage.screenshot({ path: loadedShotPath });

  let shouldDryRun = DRY_RUN;
  if (AUTO_CLASSIFY) {
    const result = await classify(loadedShotPath);
    if (result.matched) {
      const rule = result.record.coordRulePct;
      SKIP_TEXT = rule.skipText !== undefined ? rule.skipText : SKIP_TEXT;
      BET_X = Math.round(rule.betCoordPct.x * VIEWPORT.width);
      BET_Y = Math.round(rule.betCoordPct.y * VIEWPORT.height);
      EXTRA_CLICKS = buildExtraClicksFromRule(rule);
      console.log(`[${TAG}] 🎯 自动分类命中: id=${result.record.id}(${result.record.typeLabel}) via=${result.source}${result.score !== null ? ` score=${result.score.toFixed(4)}` : ''}`);
      console.log(`[${TAG}] 套用坐标: BET(${BET_X},${BET_Y}) SKIP_TEXT="${SKIP_TEXT}" EXTRA_CLICKS=${JSON.stringify(EXTRA_CLICKS)}`);
    } else {
      const candidates = (result.topCandidates || []).map((c) => `${c.record.id}:${c.score.toFixed(3)}`).join(', ') || '(库为空)';
      console.log(`[${TAG}] ⚠️ 自动分类未命中已知类型(最接近的候选: ${candidates})，降级为只截图模式，请人工摸坐标后用WRITE_BACK补充记录`);
      shouldDryRun = true;
    }
  }

  if (shouldDryRun) {
    console.log(`[${TAG}] 截图: ${loadedShotPath}`);
    console.log(`[${TAG}] 完成，浏览器保持打开15秒供观察...`);
    await sleep(15000);
    return;
  }

  if (!userId) {
    throw new Error('无法从游戏URL解析userId，终止');
  }

  // 跳过新手引导：先尝试DOM文本定位(任意frame)，找不到再退回坐标兜底(若配置了)
  if (SKIP_TEXT) {
    let skipped = false;
    for (const frame of newPage.frames()) {
      try {
        const skipLoc = frame.getByText(SKIP_TEXT, { exact: false });
        if (await skipLoc.count() > 0) {
          await skipLoc.first().click({ timeout: 3000 });
          skipped = true;
          console.log(`[${TAG}] ✅ 通过DOM文本定位点击了"${SKIP_TEXT}"`);
          break;
        }
      } catch (e) { /* 这个frame里没有，继续试下一个 */ }
    }
    if (!skipped && SKIP_X !== null && SKIP_Y !== null) {
      await newPage.mouse.click(SKIP_X, SKIP_Y).catch(() => {});
      console.log(`[${TAG}] ⚠️ DOM文本定位未找到"${SKIP_TEXT}"，已用坐标兜底点击(${SKIP_X},${SKIP_Y})`);
    } else if (!skipped) {
      console.log(`[${TAG}] ⚠️ DOM文本定位未找到"${SKIP_TEXT}"，且未配置坐标兜底，跳过这一步`);
    }
    await sleep(1500);
  }

  const betAt = Date.now();
  await newPage.mouse.click(BET_X, BET_Y);
  console.log(`[${TAG}] 已点击下注坐标(${BET_X},${BET_Y})，betAt=${new Date(betAt).toISOString()}`);

  // 排雷类/多步交互类游戏：BET后还要依次点几个坐标(如每列选一个格子)才会真正进入可结算状态
  for (const [ex, ey] of EXTRA_CLICKS) {
    await sleep(EXTRA_CLICK_GAP_MS);
    await newPage.mouse.click(ex, ey);
    console.log(`[${TAG}] 已点击附加坐标(${ex},${ey})`);
  }

  console.log(`[${TAG}] 等待${SETTLE_WAIT_SEC}秒结算...`);
  await sleep(SETTLE_WAIT_SEC * 1000);

  const afterShot = path.join(OUT_DIR, `${VENDOR}_${GAME_INDEX}_after_bet.png`);
  await newPage.screenshot({ path: afterShot });
  console.log(`[${TAG}] 投注后截图: ${afterShot}`);

  await newPage.close().catch(() => {});
  await context.close();

  console.log(`\n[${TAG}] ===== 后台核对 =====`);
  const login = await adminLogin();
  if (!login.json || login.json.code !== 0 || !login.json.data || !login.json.data.token) {
    throw new Error(`后台管理员登录失败: ${JSON.stringify(login.json)}`);
  }
  const adminToken = login.json.data.token;
  console.log(`[${TAG}] ✅ 后台管理员登录成功`);

  const windowBegin = betAt - 10000;
  const br = await adminPost('/api/ThirdGame/GetBetRecordPageList', {
    userId: parseInt(userId, 10), beginTimeUnix: windowBegin, endTimeUnix: Date.now(),
    pageNo: 1, pageSize: 50, orderBy: 'Desc',
  }, adminToken);
  const rawList = (br.json && br.json.data && br.json.data.list) || [];
  // 接口beginTimeUnix/endTimeUnix不严格生效(见limboEndToEndVerify.js的实测记录)，
  // 必须客户端按betTime字段自己再筛一遍。
  const list = rawList.filter((o) => Number(o.betTime) >= windowBegin);
  console.log(`[${TAG}] 接口原始返回 ${rawList.length} 笔，客户端按betTime筛后剩 ${list.length} 笔：`);
  list.forEach((o) => {
    console.log(`  单号${o.orderNo} 厂商${o.vendorCode} 游戏${o.gameCode}/${o.gameName} 投${o.betAmount} 派${o.winAmount} orderState=${o.orderState} betTime=${new Date(Number(o.betTime)).toISOString()}`);
  });

  let settledOk = false;
  if (list.length === 0) {
    console.log(`\n[${TAG}] ❌ 后台回查窗口内完全查不到任何注单(存在性核验失败)`);
  } else {
    const settled = list.filter((o) => Number(o.orderState) === 1);
    const unsettledWithWin = list.filter((o) => Number(o.orderState) !== 1 && parseFloat(o.winAmount || 0) > 0);
    if (unsettledWithWin.length > 0) console.log(`\n[${TAG}] 🔴 发现未结算但已派奖的异常订单！`);
    else if (settled.length > 0) { console.log(`\n[${TAG}] ✅ 存在已结算订单，投注+后台核对链路验证通过`); settledOk = true; }
    else console.log(`\n[${TAG}] ⚠️ 存在订单但均未结算(可能需要更长等待时间)`);
  }

  fs.writeFileSync(path.join(OUT_DIR, `${VENDOR}_${GAME_INDEX}_e2e_result.json`), JSON.stringify({ userId, betAt, list }, null, 2));

  if (WRITE_BACK) {
    if (!settledOk) {
      console.log(`[${TAG}] ⚠️ WRITE_BACK=true但本次没有确认已结算订单，跳过写回(避免把未验证成功的坐标污染类型库)`);
    } else {
      const coordRulePct = {
        skipText: SKIP_TEXT,
        betCoordPct: { x: BET_X / VIEWPORT.width, y: BET_Y / VIEWPORT.height },
      };
      if (GRID_COLS) {
        coordRulePct.gridCols = GRID_COLS;
        coordRulePct.gridRowPct = (GRID_ROW_Y !== null ? GRID_ROW_Y : (EXTRA_CLICKS[0] ? EXTRA_CLICKS[0][1] : BET_Y)) / VIEWPORT.height;
      } else if (EXTRA_CLICKS.length) {
        coordRulePct.extraClicksPct = EXTRA_CLICKS.map(([x, y]) => ({ x: x / VIEWPORT.width, y: y / VIEWPORT.height }));
      }
      try {
        await appendToLibrary({
          id: TYPE_ID, vendor: VENDOR, gameName: GAME_NAME || VENDOR, typeLabel: TYPE_LABEL,
          viewport: VIEWPORT, coordRulePct, verifiedAt: new Date().toISOString(),
        }, loadedShotPath);
        console.log(`[${TAG}] ✅ 已写回类型库: id=${TYPE_ID}`);
      } catch (e) {
        console.error(`[${TAG}] ❌ 写回类型库失败: ${e.message}`);
      }
    }
  }
  } finally {
    // 无论上面哪个分支throw/return，都确保浏览器被关闭，避免进程残留卡死
    await context.close().catch(() => {});
  }
}

main().catch((e) => { console.error(`[${TAG}] 异常:`, e && e.stack ? e.stack : e); process.exitCode = 1; });
