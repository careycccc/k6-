/**
 * 三方游戏厂商批量可达性探测（"路线B"第一层：全自动，覆盖该厂商全部游戏）
 *
 * 背景：NG/ICG/9G这类三方游戏引擎真实投注协议未知(可能是WebSocket，见
 * games.newgame.games的host=wss://...参数)，无法像ARLottery那样写纯HTTP接口
 * 投注脚本。用户反馈的三层问题(①投了后台找不到数据②存在但不结算③未结算却
 * 派奖)里，"①是否存在"这一层的前提是"游戏本身得先能正常打开、能真实点完一次
 * 投注动作"——而几千款游戏不可能逐个人工摸UI坐标，所以先做这一层：批量打开
 * 每个游戏，只判断"能不能正常进去"，不要求真的点完一次下注。
 *
 * 技术要点(均已通过真实Playwright验证，非推测)：
 *   - 真实Chrome + launchPersistentContext + permissions:['notifications']，
 *     避免"Get free spins"推送营销弹窗挡住登录按钮。
 *   - 直接 page.goto 大厅深层URL会显示"No Game"(SPA缺少前置store数据)，必须
 *     先停留在首页，等 GetHomeAllGameList 触发完，再导航到大厅。
 *   - 大厅"全部游戏"用的是真实DOM(.game-card + .game-image)，不是canvas，
 *     能用选择器遍历点击——但点进去之后"游戏本身"的UI(如ICG的Limbo)是canvas，
 *     本脚本不处理这部分，只负责"能不能打开"。
 *   - GetGameUrl响应可能走新tab(popup)也可能走当前页内iframe，两种都要处理。
 *   - 已证实NG厂商"Game interrupted: Developer tools..."报错，跟是否用
 *     Playwright/内置浏览器/插件浏览器无关(同一token下三者结果一致)，是
 *     NG厂商/当前环境本身的问题，不是自动化工具的问题——其它厂商(已验证ICG)
 *     能正常打开，脚本按游戏逐个记录结果，不对厂商做特殊豁免。
 *
 * 用法：
 *   $env:TENANT="3004"; $env:ACCOUNT="2099070472"; $env:PASSWORD="qwer1234";
 *   $env:VENDORS="NG,ICG,9G"; node vendorGameExplorer.js
 *
 * 参数(环境变量)：
 *   TENANT              租户(默认3004)
 *   ACCOUNT / PASSWORD   前台登录账号/密码(默认qwer1234)
 *   VENDORS              要探测的厂商vendorCode，逗号分隔(必传，如"NG,ICG,9G")
 *   CATEGORY_CODE        大厅分类code(默认Slots分类，已验证NG/ICG都在这个分类下)
 *   MAX_GAMES_PER_VENDOR 每个厂商最多探测几款游戏(默认999=基本不限，大厂商如
 *                        evo elect(853款)可用这个参数先抽样跑一部分)
 *   LOAD_WAIT_MS         每个游戏点开后等待多久再判定结果(默认15000ms)
 *   HEADLESS             是否无头运行(默认false，方便观察；批量跑几千款建议true)
 *
 * 输出：k6/playwrith/vendor-explore-reports/<TENANT>_<时间戳>.json + .md
 */
const { chromium } = require('playwright');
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
const BASE_URL = process.env.BASE_URL || ENV_FILE[`ENV_${TENANT}_BASE_DESK_URL`];
const ACCOUNT = process.env.ACCOUNT;
const PASSWORD = process.env.PASSWORD || 'qwer1234';
const VENDORS = (process.env.VENDORS || '').split(',').map((s) => s.trim()).filter(Boolean);
const CATEGORY_CODE = process.env.CATEGORY_CODE || 'C202505280607593192';
const MAX_GAMES_PER_VENDOR = parseInt(process.env.MAX_GAMES_PER_VENDOR || '999', 10);
const LOAD_WAIT_MS = parseInt(process.env.LOAD_WAIT_MS || '15000', 10);
const HEADLESS = process.env.HEADLESS === 'true';
const OUT_DIR = path.join(__dirname, 'vendor-explore-reports');
const PROFILE_DIR = path.join(OUT_DIR, 'profile');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 已知会出现的报错/异常文案关键词，用来判定"游戏能否正常打开"
const ERROR_HINTS = [
  'game interrupted',
  'developer tools',
  'network is abnormal',
  'network error',
  'failed to load',
  'please try again',
  'an error occurred',
  'connection lost',
];

function classifyText(text) {
  const lower = (text || '').toLowerCase();
  for (const hint of ERROR_HINTS) {
    if (lower.includes(hint)) return { ok: false, reason: `检测到错误文案: "${hint}"` };
  }
  return { ok: true, reason: null };
}

/** 遍历一个iframe/page下的所有frame，取第一个非空innerText的frame作为"游戏内容判定依据" */
async function diagnoseGamePage(gamePage) {
  const frames = gamePage.frames();
  for (const f of frames) {
    try {
      const info = await f.evaluate(() => ({
        innerText: document.body ? document.body.innerText : '',
        canvasCount: document.querySelectorAll('canvas').length,
      }));
      if (info.innerText && info.innerText.trim().length > 0) {
        return { innerText: info.innerText.trim(), canvasCount: info.canvasCount, frameUrl: f.url() };
      }
      if (info.canvasCount > 0) {
        return { innerText: '', canvasCount: info.canvasCount, frameUrl: f.url() };
      }
    } catch (e) { /* 跨域或未加载完，跳过这个frame */ }
  }
  return { innerText: '', canvasCount: 0, frameUrl: gamePage.url() };
}

const MAX_OPEN_TABS = 3; // 不含lobbyPage本身——安全网：不管什么原因导致某次newPage没关掉，
// 下一轮也会把超出上限的最早标签页强制关掉，不会无限堆积下去。

/** 检查当前context里除lobbyPage外的标签数，超过上限就按打开顺序关闭最早的几个 */
async function enforceTabLimit(context, lobbyPage) {
  const extraPages = context.pages().filter((p) => p !== lobbyPage && !p.isClosed());
  while (extraPages.length > MAX_OPEN_TABS) {
    const oldest = extraPages.shift();
    await oldest.close().catch(() => {});
  }
}

async function exploreVendor(context, lobbyPage, vendor) {
  const results = [];
  const lobbyUrl = `${BASE_URL}/game/allGames?categoryCode=${CATEGORY_CODE}&vendorCode=${vendor}&categoryType=1`;
  console.log(`\n[Explorer] ========== 厂商 ${vendor} ==========`);
  await lobbyPage.goto(lobbyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(2000);

  // 往下滚动容器，尽量把这个厂商的游戏卡片都加载出来(懒加载/虚拟滚动场景)，
  // 滚动到卡片数量连续2次不再增长就停止，避免大厂商(800+款)无限滚动耗时失控。
  let prevCount = -1;
  let stableRounds = 0;
  for (let i = 0; i < 40 && stableRounds < 2; i++) {
    const count = await lobbyPage.locator('.game-card').count();
    if (count === prevCount) stableRounds++; else stableRounds = 0;
    prevCount = count;
    if (count >= MAX_GAMES_PER_VENDOR) break;
    await lobbyPage.mouse.wheel(0, 1200);
    await sleep(400);
  }
  const totalCards = Math.min(await lobbyPage.locator('.game-card').count(), MAX_GAMES_PER_VENDOR);
  console.log(`[Explorer] ${vendor} 大厅共加载到 ${totalCards} 张游戏卡片(含可能的滚动懒加载)`);

  for (let idx = 0; idx < totalCards; idx++) {
    await enforceTabLimit(context, lobbyPage); // 安全网：进入下一款前先把多余的旧标签清掉
    const card = lobbyPage.locator('.game-card').nth(idx);
    const row = { vendor, index: idx, ok: false, reason: '', gameUrl: null, errorText: null };
    let newPage = null;
    try {
      await card.scrollIntoViewIfNeeded({ timeout: 5000 });
      let gameUrlResp;
      [gameUrlResp, newPage] = await Promise.all([
        lobbyPage.waitForResponse((r) => r.url().includes('GetGameUrl'), { timeout: 10000 }).catch(() => null),
        context.waitForEvent('page', { timeout: 10000 }).catch(() => null),
        card.click({ force: true, timeout: 5000 }),
      ]);

      if (!gameUrlResp) {
        row.reason = '点击后10秒内未捕获到GetGameUrl请求(可能该卡片不可投/维护中)';
      } else {
        let gameUrlBody = null;
        try { gameUrlBody = JSON.parse(await gameUrlResp.text()); } catch (e) { /* 忽略解析失败 */ }
        if (!gameUrlBody || gameUrlBody.msgCode !== 0) {
          row.reason = `GetGameUrl返回失败: ${gameUrlBody ? gameUrlBody.msg : '响应解析失败'}`;
        } else {
          row.gameUrl = gameUrlBody.data && gameUrlBody.data.url;
          // 没开新tab，可能是在当前lobbyPage内嵌iframe展示——直接用lobbyPage诊断
          const targetPage = newPage || lobbyPage;
          await sleep(LOAD_WAIT_MS);
          const diag = await diagnoseGamePage(targetPage);
          const verdict = classifyText(diag.innerText);
          row.ok = verdict.ok;
          row.reason = verdict.reason || '正常(未检测到已知错误文案)';
          row.errorText = verdict.ok ? null : diag.innerText.slice(0, 200);
          row.canvasCount = diag.canvasCount;
        }
      }
    } catch (e) {
      row.reason = `探测异常: ${e.message}`;
    } finally {
      // 2026-11-25修复：之前只在"成功"分支关闭newPage，"GetGameUrl未捕获/返回失败"
      // 这两个失败分支里newPage被静默遗留在context里没关，越跑越多会拖慢/弄乱大厅页，
      // 导致后面几款游戏scrollIntoViewIfNeeded超时——统一放finally里关，不漏任何分支。
      if (newPage && !newPage.isClosed()) await newPage.close().catch(() => {});
      await enforceTabLimit(context, lobbyPage);
    }
    console.log(`[Explorer] ${vendor}[${idx}] ${row.ok ? '✅' : '❌'} ${row.reason}`);
    results.push(row);
    // 每款游戏探测完都要回到大厅(新tab不影响lobbyPage，但当前页跳转过的情况要导航回去)
    if (lobbyPage.url() !== lobbyUrl) {
      await lobbyPage.goto(lobbyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await sleep(1500);
    }
  }
  return results;
}

async function main() {
  if (!ACCOUNT) { console.error('必须设置 ACCOUNT 环境变量'); process.exit(1); }
  if (!VENDORS.length) { console.error('必须设置 VENDORS 环境变量(逗号分隔，如 NG,ICG,9G)'); process.exit(1); }
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`[Explorer] 租户=${TENANT} 前台=${BASE_URL} 账号=${ACCOUNT} 厂商=${VENDORS.join(',')}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: HEADLESS,
    // iPhone Pro Max系列实际CSS视口尺寸(430x932，iPhone 15/16 Pro Max同款)——用真实
    // 手机比例而不是之前放大后的780x1688，避免游戏按比例留白过多导致投注区被挤出可视区
    viewport: { width: 430, height: 932 },
    args: ['--window-size=450,1000'],
    permissions: ['notifications'],
  });
  const page = context.pages()[0] || (await context.newPage());

  console.log('[Explorer] 登录中...');
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('[data-testid="form-input-userName"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="form-input-userName"]').fill(ACCOUNT);
  await page.locator('[data-testid="form-input-password"]').fill(PASSWORD);
  await page.locator('[data-testid="login-submit-btn"]').click({ force: true, timeout: 10000 });
  await page.waitForFunction(() => !location.pathname.includes('/login'), null, { timeout: 20000 });
  console.log('[Explorer] ✅ 登录成功');
  await sleep(3000); // 让首页的GetHomeAllGameList等前置请求跑完，store有数据后大厅才不会"No Game"

  const allResults = {};
  for (const vendor of VENDORS) {
    allResults[vendor] = await exploreVendor(context, page, vendor);
  }

  await context.close();

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonPath = path.join(OUT_DIR, `${TENANT}_${ts}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(allResults, null, 2));

  const lines = [`# 厂商游戏可达性探测报告 租户${TENANT} ${new Date().toISOString()}`, ''];
  for (const vendor of VENDORS) {
    const rows = allResults[vendor] || [];
    const okCount = rows.filter((r) => r.ok).length;
    lines.push(`## ${vendor}（共${rows.length}款，正常${okCount}款，异常${rows.length - okCount}款）`, '');
    lines.push('| # | 结果 | 说明 | 游戏URL |', '|---|---|---|---|');
    rows.forEach((r) => {
      lines.push(`| ${r.index} | ${r.ok ? '✅' : '❌'} | ${r.reason} | ${r.gameUrl ? '`' + r.gameUrl.slice(0, 60) + '...`' : '-'} |`);
    });
    lines.push('');
  }
  const mdPath = path.join(OUT_DIR, `${TENANT}_${ts}.md`);
  fs.writeFileSync(mdPath, lines.join('\n'));

  console.log(`\n[Explorer] ===== 全部完成 =====`);
  console.log(`[Explorer] JSON报告: ${jsonPath}`);
  console.log(`[Explorer] MD报告:   ${mdPath}`);
  VENDORS.forEach((vendor) => {
    const rows = allResults[vendor] || [];
    const okCount = rows.filter((r) => r.ok).length;
    console.log(`[Explorer] ${vendor}: 共${rows.length}款, 正常${okCount}款, 异常${rows.length - okCount}款`);
  });
}

main().catch((e) => {
  console.error('[Explorer] 异常退出:', e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
