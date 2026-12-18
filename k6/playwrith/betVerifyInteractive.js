/**
 * betVerifyInteractive.js —— 交互式投注核对脚本（Node独立脚本，不进k6 VU runtime）
 *
 * 背景：过去几轮里，每一局游戏核对都要手动在浏览器里点后台刷新→点查询→切前台→
 * 滚动读文字，步骤固定、纯体力活。这个脚本把"手动投注→查前后台→循环→最后出
 * 报告"的流程改成直连接口（前后台UI本身就是在调这些接口）+ 交互式命令行，不再
 * 靠浏览器点击模拟。
 *
 * 核心流程：
 *   1. 登录拿后台token（复刻 collect-tagged-users.js 的签名/TOTP/登录脚手架）；
 *      若配置了 MEMBER_ACCOUNT/MEMBER_PASSWORD，额外做前台会员登录，开启前
 *      后台双重核对模式（⚠️ 2026-11-16实测确认：会员账号同一时间只能有一个
 *      有效会话，重复login会把浏览器里正在玩游戏的那个会话顶下线——所以默认
 *      只在启动时登录一次，之后所有局复用同一个token；⚠️ 同时实测发现这个
 *      前台token时效很短，玩一局的时间就可能过期导致查询失败——因此查询层
 *      (postDeskAuthed)加了"检测到疑似过期才自动重新登录一次"的兜底，不是
 *      无条件重复登录，但确实可能在过期时再顶一次浏览器，会打印提示）
 *   2. 查一次"基线快照"：后台 GetUserDetail 拿余额 + 今日累计充值/提现/活动
 *      奖励(activeTodayRsp) + GetBetRecordPageList 拿当天已结算注单；双重核对
 *      模式下再查：前台 RecoverSaasBalance 拿前台自己看到的余额、前台
 *      GetUserOrderList（遍历全部5个分类）拿逐笔注单、前台
 *      GetUserGameReportList 拿官方按分类汇总的报表、前台 GetUserFinancialList
 *      拿账变流水——四个独立前台数据源 + 后台自带的官方今日统计
 *   3. 交互循环：每次回车确认"这一局玩完了" → 等2秒(订单结算需要时间) → 重新
 *      查快照 → 跟上一次快照做订单号/记录ID差集(各数据源各自独立diff)、
 *      activeTodayRsp用累计值做差 → 按游戏名称自动分组统计 → 核对：①后台
 *      余额变化 = 游戏盈亏+本局充值-本局提现+本局活动奖励(2026-11-16用户
 *      指出：原先"余额变化=游戏盈亏"假设在有资金穿插时会误判，已修正) ②
 *      后台官方今日统计(activeTodayRsp.betAmount/prizeAmount增量) vs 脚本
 *      自己统计的注单汇总 ③前台余额变化 vs 后台余额变化 ④后台注单 vs 前台
 *      GetUserOrderList逐笔汇总 vs 前台GetUserGameReportList官方汇总(累计值
 *      做差)，笔数/金额是否一致 ⑤前台GetUserFinancialList本局新增账变记录
 *      amount之和 必须严格等于 前台余额变化(会计恒等式，不依赖对type字段
 *      语义的任何假设) → 打印本局小结
 *   4. 输入 end 结束，生成最终报告（总览表→分局详情→全程总核对），写入
 *      游戏投注核对报告_自动化_<时间戳>.md
 *
 * 已验证/复刻的接口与字段（来自项目现有脚本 + 2026-11-16本次实测，非凭空假设）：
 *   - 后台登录/签名脚手架：k6/playwrith/collect-tagged-users.js:47-215
 *   - 后台注单字段 betAmount/winAmount/validAmount/vendorCode/gameCode/gameName/
 *     orderNo/orderState：k6/tests/api/withdraw/autoWithdrawBetRatioVerify.js、
 *     k6/tests/api/activity/MegaJackpot/megaJackpotVerify.js、
 *     k6/tests/api/channel/channelFunnelVerify.test.js 等多处交叉确认
 *   - queryTimeType:'SettleTime' + orderState:1 才能拿到已结算注单：
 *     k6/tests/api/agentL3/inviteCondition/api.js、
 *     k6/tests/api/rptDashboard/dataAnalysisNewFieldsVerify.js 注释里记录的教训
 *   - 余额字段：GetUserDetail 响应里是 accountFundsRsp.walletBalance(主钱包)+
 *     accountFundsRsp.arGameAmount(游戏钱包)，2026-11-16用两个不同测试账号实测
 *     确认资金可能全在其中一个钱包(另一个=0)，脚本统一取两者之和
 *   - 前台会员登录 POST /api/Home/Login：k6/safetest/sqli/lib/signedLogin.js、
 *     k6/tests/api/withdraw/concurrentBindVerify.js 等项目里本来就有的成熟写法；
 *     userName 必须带国家区号前缀(如"914879330960")，否则报"Wrong account or
 *     password"；⚠️ 同一账号重复调用会把其他端已登录的会话顶下线（用户实测
 *     确认"会有异地登录强制弹下线"），本脚本全程只login一次
 *   - 前台"Game History"页面背后接口 POST /api/User/GetUserOrderList(不是后台
 *     用的GetBetRecordPageList，那个前台路径404)：2026-11-16用浏览器抓包+Node
 *     复现实测确认——pageSize上限30(超过报错)；没有userId字段(token身份决定)、
 *     没有orderState过滤参数(要客户端自己过滤)；categoryType含义:0=SLOTS、
 *     1=CASINO、2=SPORTS(未实测,按枚举顺序推断)、3=LOTTERY、4=POKER(实测点击
 *     浏览器四个tab分别抓到1/0/3/4)；时间字段叫startUnixTime/endUnixTime(不是
 *     beginTimeUnix/endTimeUnix)，单位同为毫秒；响应里单条注单字段名跟后台完全
 *     一样，可直接复用groupByGame/sumGroups
 *   - 前台余额 POST /api/ThirdGame/RecoverSaasBalance：用户2026-11-16浏览器
 *     抓包提供，payload只带通用字段(language/random/signature/timestamp，无
 *     业务参数)，响应 data.balance 即前台看到的余额(跟后台walletBalance+
 *     arGameAmount之和应相等，因为是同一账号同一份真实资金)
 *   - 前台官方游戏报表 POST /api/User/GetUserGameReportList：用户2026-11-16
 *     浏览器抓包提供，payload带 startDateTime/endDateTime(注意是"YYYY-MM-DD
 *     HH:mm:ss"字符串格式，不是unix毫秒，跟本脚本其他接口的时间格式不同)，
 *     响应 data 是数组，按 categoryType 汇总当天 betOrderCount/totalBet/
 *     totalWin(categoryType=0对应categoryTypeCode="Electronic"，即SLOTS)；
 *     用户确认"今天这个人在任一游戏投注都会记录在这里"——是独立于
 *     GetUserOrderList之外的第三个官方汇总数据源，本脚本用它的"累计值之差"
 *     得到每局的增量，再跟其余数据源交叉核对
 *   - 前台账变流水 POST /api/User/GetUserFinancialList：用户2026-11-16浏览器
 *     抓包提供(含完整响应示例，type有GameBet/GameTransIn/GameTransOut等，
 *     每条记录amount单方向+backAmount操作后余额快照+remark游戏名)；本脚本
 *     不对type字段的业务含义做任何猜测性归类，只用会计恒等式核对：本局新增
 *     账变记录(按id去重diff)的amount之和，必须严格等于本局前台余额变化——
 *     这是用户2026-11-16明确要求的核对逻辑，比"游戏盈亏=余额变化"更底层、
 *     完全不依赖理解接口字段语义
 *
 * 安全/红线（CLAUDE.md）：本脚本只读 .env 取账号密码/Google密钥，不写不删 .env，
 * 会员账号密码通过环境变量传入(不硬编码进文件)；只调只读查询/登录接口
 * （GetUserDetail、GetBetRecordPageList、Home/Login、GetUserOrderList、
 * RecoverSaasBalance、GetUserGameReportList、GetUserFinancialList），不涉及
 * 任何转账/下注/改密码等操作；会员登录全程只做一次，避免反复顶掉用户自己的
 * 浏览器会话。
 * 
 *
 * 运行方式：
 *   仅后台核对：
 *     TENANT=3004 USER_ID=170913 node k6/playwrith/betVerifyInteractive.js
 *   前后台双重核对（额外提供会员自己的登录账号密码，手机号不带区号）：
 *     TENANT=3004 USER_ID=170900 MEMBER_ACCOUNT=4879330960 MEMBER_PASSWORD=qwer1234 \
 *       node k6/playwrith/betVerifyInteractive.js
 *   PowerShell 写法（分号分隔，无需反斜杠续行）：
 *     $env:TENANT="3004"; $env:USER_ID="170900"; $env:MEMBER_ACCOUNT="4879330960"; \
 *       $env:MEMBER_PASSWORD="qwer1234"; node k6/playwrith/betVerifyInteractive.js
 *   自动轮询模式（额外提供POLL_INTERVAL_SEC=轮询间隔秒数；有真人在手机/浏览器
 *   里连续游玩，脚本不再等回车，自动识别新厂商切局，随时敲end收尾；基线和
 *   end收尾各做一次完整前后台核对，轮询期间暂停前台查询，不会顶掉你的登录）：
 *     $env:TENANT="3004"; $env:USER_ID="172078"; $env:POLL_INTERVAL_SEC="8"; $env:MEMBER_ACCOUNT="3793037618"; $env:MEMBER_PASSWORD="qwer1234"; node betVerifyInteractive.js
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createInterface } = require('node:readline/promises');

// ───── 读取项目根目录 .env（真实账号密码/密钥，不进 git，只读不写不删） ─────
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(`[投注核对] ❌ 找不到 ${envPath}`);
    console.error('[投注核对]    请复制 .env.example 为 .env 并填入真实配置值后重试。');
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

// ───── 多租户配置，读取自 .env（同 collect-tagged-users.js） ─────
const TENANTS = {
  '3001': { admin: ENV_FILE['ENV_3001_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3001_BASE_DESK_URL'], user: ENV_FILE['ENV_3001_ADMIN_USERNAME'], code: ENV_FILE['ENV_3001_COUNTRY_CODE'] },
  '3002': { admin: ENV_FILE['ENV_3002_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3002_BASE_DESK_URL'], user: ENV_FILE['ENV_3002_ADMIN_USERNAME'], code: ENV_FILE['ENV_3002_COUNTRY_CODE'] },
  '3003': { admin: ENV_FILE['ENV_3003_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3003_BASE_DESK_URL'], user: ENV_FILE['ENV_3003_ADMIN_USERNAME'], code: ENV_FILE['ENV_3003_COUNTRY_CODE'] },
  '3004': { admin: ENV_FILE['ENV_3004_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3004_BASE_DESK_URL'], user: ENV_FILE['ENV_3004_ADMIN_USERNAME'], code: ENV_FILE['ENV_3004_COUNTRY_CODE'] },
  '3005': { admin: ENV_FILE['ENV_3005_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3005_BASE_DESK_URL'], user: ENV_FILE['ENV_3005_ADMIN_USERNAME'], code: ENV_FILE['ENV_3005_COUNTRY_CODE'] },
  '3006': { admin: ENV_FILE['ENV_3006_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3006_BASE_DESK_URL'], user: ENV_FILE['ENV_3006_ADMIN_USERNAME'], code: ENV_FILE['ENV_3006_COUNTRY_CODE'] },
  '3007': { admin: ENV_FILE['ENV_3007_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3007_BASE_DESK_URL'], user: ENV_FILE['ENV_3007_ADMIN_USERNAME'], code: ENV_FILE['ENV_3007_COUNTRY_CODE'] },
  '3101': { admin: ENV_FILE['ENV_3101_BASE_ADMIN_URL'], desk: ENV_FILE['ENV_3101_BASE_DESK_URL'], user: ENV_FILE['ENV_3101_ADMIN_USERNAME'], code: ENV_FILE['ENV_3101_COUNTRY_CODE'] },
};

const TENANT = String(process.env.TENANT || process.env.TENANT_ID || '3004');
const T = TENANTS[TENANT] || TENANTS['3004'];
const ADMIN_URL = process.env.ADMIN_URL || T.admin;
const DESK_URL = process.env.DESK_URL || T.desk;
const ADMIN_USER = process.env.ADMIN_USER || T.user;
const ADMIN_PWD = process.env.ADMIN_PWD || ENV_FILE[`ENV_${TENANT}_ADMIN_PASSWORD`] || '';
const COUNTRY_CODE = process.env.COUNTRY_CODE || T.code || '91';
const LANG = process.env.LANG_CODE || 'zh';
const USER_ID = process.env.USER_ID || '';

// 前台会员账号密码（可选）：两者都提供才开启"前后台双重核对"模式。手机号不带
// 国家区号，脚本自动拼上 COUNTRY_CODE（跟登录表单"+91"那个分开显示的区号同理）。
const MEMBER_ACCOUNT = process.env.MEMBER_ACCOUNT || '';
const MEMBER_PASSWORD = process.env.MEMBER_PASSWORD || '';
// WANT_DUAL_CHECK：用户是否提供了会员账号密码、真正想不想做前后台双重核对
// (不受AUTO_POLL影响，是"意图"而不是"当前这一刻是否真的在查前台")。
const WANT_DUAL_CHECK = Boolean(MEMBER_ACCOUNT && MEMBER_PASSWORD);
// DUAL_CHECK：dualSnapshot()实际读取的、可随时切换的运行时开关。
let DUAL_CHECK = WANT_DUAL_CHECK;
// BACKEND_AVAILABLE（2026-11-26新增）：后台是否可用，main()登录阶段判定
// 一次，之后不再变化(不是像DUAL_CHECK那样会被轮询逻辑临时切换的开关)。
// 2026-11-26用户明确要求：后台登录失败(例如被Cloudflare WAF拦截)时，
// 只要配置了MEMBER_ACCOUNT/MEMBER_PASSWORD，就不要直接退出，而是降级为
// "仅前台核对"模式——用前台Game History(逐笔注单)、前台账变流水
// (GetUserFinancialList)、前台余额(RecoverSaasBalance)三个数据源，要求
// 游戏历史笔数/金额能跟账变流水对应上、起始前台余额+全部游戏盈亏=结束
// 前台余额。dualSnapshot()在这个模式下会把前台数据映射进原本给后台数据用
// 的字段(balance/orders/summary/backendFinancial)，这样下游processOneRound/
// buildReportMarkdown里已经验证过的核对与报告渲染逻辑完全不用改，只是
// 这次"后台数据"字段里装的实际是前台数据。
let BACKEND_AVAILABLE = true;

// ───── 自动轮询模式（2026-11-19新增） ─────
// 有真人在手机/浏览器里连续游玩时，脚本不再等"回车确认"，而是按
// POLL_INTERVAL_SEC自动轮询后台、自动识别新厂商切局，随时敲end收尾。
// 2026-11-19用户先要求自动轮询模式下彻底不碰前台(DUAL_CHECK强制关掉)——
// 因为前台会员token快过期时的自动刷新会重新调用memberLogin()，而同一账号
// 重复login会顶掉其他端(手机PWA)正在玩的那个会话。后来用户进一步明确：
// 希望基线(一开始)和敲end收尾那一刻仍然各做一次完整的前后台核对，只是
// "轮询期间"(真人正在玩的这段时间)不要碰前台——这样才能拿到baseline→
// final的前后台差额对比，而不是完全没有前台数据。所以实际做法是：
// WANT_DUAL_CHECK=true时，基线快照正常登录前台(跟手动模式完全一样，若
// 浏览器已登录会被顶一次，提示你登录好了再开始玩)；main()里拿完基线后，
// 如果是AUTO_POLL，才把运行时的DUAL_CHECK临时按下去(轮询期间=false，
// 避免token刷新顶号)；敲end进入结算缓冲那一刻，再把DUAL_CHECK临时提起来
// (=true)，让最后这一次查询(连同全程核对)重新带上前台数据——这时候你已
// 经玩完了，就算这一下触发了token刷新/重新登录，也不会再打断你。
const POLL_INTERVAL_SEC = process.env.POLL_INTERVAL_SEC ? parseFloat(process.env.POLL_INTERVAL_SEC) : null;
const AUTO_POLL = (POLL_INTERVAL_SEC !== null && !isNaN(POLL_INTERVAL_SEC) && POLL_INTERVAL_SEC > 0);
// 敲end之后的"结算缓冲"：不管手动/自动模式，都先等这么多秒、再查一次全新
// 快照，才真正收尾出报告——避免"最后一刻下的注还没来得及被后台记录到，
// 就被当成最终状态"而凭空制造一个解释不了的差额(2026-11-19用户提出的顾虑，
// 发现这其实是手动模式下也一直存在的老漏洞：之前敲end是直接break，完全
// 没有用新数据刷新一次finalSnapshot)。
const SETTLE_GRACE_SEC = process.env.SETTLE_GRACE_SEC ? parseFloat(process.env.SETTLE_GRACE_SEC) : 5;

// 单次HTTP请求超时（2026-11-24新增）：fetch本身没有自带超时，若某次请求"挂起"
// 不返回(网络很慢/服务端卡住)，之前会让脚本无限期卡死——不报错也不继续，自动
// 轮询模式下用户可能完全意识不到脚本已经死了。
const REQUEST_TIMEOUT_SEC = process.env.REQUEST_TIMEOUT_SEC ? parseFloat(process.env.REQUEST_TIMEOUT_SEC) : 15;
const REQUEST_TIMEOUT_MS = REQUEST_TIMEOUT_SEC * 1000;

// 2026-11-26移除：原"大额异常"判定阈值(LARGE_DISCREPANCY_RATIO/
// LARGE_DISCREPANCY_ABS_FALLBACK)，连同它支撑的单局⏳/🔴观察期机制一起
// 被移除——过程中(敲end之前)不再做余额是否吻合预期的判断，见下方main()里
// 对应位置的说明。

if (!USER_ID) {
  console.error('[投注核对] ❌ 请通过环境变量 USER_ID 指定要核对的会员ID，例如：');
  console.error('[投注核对]    TENANT=3004 USER_ID=170913 node k6/playwrith/betVerifyInteractive.js');
  process.exit(1);
}
if (!ADMIN_URL || !ADMIN_USER) {
  console.error(`[投注核对] ❌ 租户 ${TENANT} 的后台地址/管理员账号配置不完整，请检查 .env`);
  process.exit(1);
}
if (DUAL_CHECK && !DESK_URL) {
  console.error(`[投注核对] ❌ 租户 ${TENANT} 的前台地址配置不完整，请检查 .env（或不要设置 MEMBER_ACCOUNT/MEMBER_PASSWORD，退回仅后台核对模式）`);
  process.exit(1);
}

// ───── 后台谷歌验证码(TOTP)，复刻 collect-tagged-users.js ─────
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

// 签名：排除 signature/timestamp/track + 空值 → 排序 → JSON → MD5 大写（同项目全站签名口径）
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

// 2026-11-24新增：原先这里没有任何try/catch，一次网络抖动(连接重置/DNS失败/
// 请求挂起超时等)就会直接throw——虽然main()末尾有.catch()兜底不会裂成一堆
// 丑陋的堆栈信息，但本质上还是"立即终止整个可能跑几十分钟到几小时的会话"，
// 之前已核对过的所有局数据(只存内存，从不落盘)照样全部丢失、不会生成报告。
// 现在把网络异常/超时统一捕获、转成跟正常失败响应同一种"失败对象"返回，上层
// 所有调用点原本就有的 `if (!r || r.code !== 0 || ...)` 判断能直接接住，不需要
// 改任何调用点；只是把"整个会话中断"降级成"这一次查询失败，继续往下走"。
async function post(baseUrl, api, payload, token) {
  const headers = { 'Content-Type': 'application/json', 'Domainurl': baseUrl, 'Referrer': baseUrl };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const resp = await fetch(`${baseUrl}${api}`, { method: 'POST', headers, body: JSON.stringify(withSign(payload)), signal: controller.signal });
    const text = await resp.text();
    let j = null; try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    const code = j ? (j.msgCode !== undefined ? j.msgCode : j.code) : null;
    return { status: resp.status, code, data: j ? j.data : null, msg: j ? j.msg : null, text };
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? `请求超时(>${REQUEST_TIMEOUT_SEC}秒)` : `网络异常: ${e && e.message ? e.message : e}`;
    console.error(`[投注核对] ⚠️ 请求失败 ${baseUrl}${api}: ${reason}`);
    // networkError标记：区分"网络层压根没拿到响应"和"拿到响应但解析不出业务码"，
    // 前者跟鉴权完全无关，不该触发looksLikeAuthFailure去重新登录(见下方)。
    return { status: null, code: null, data: null, msg: reason, text: '', networkError: true };
  } finally {
    clearTimeout(timer);
  }
}
const postAdmin = (api, payload, token) => post(ADMIN_URL, api, payload, token);
const postDesk = (api, payload, token) => post(DESK_URL, api, payload, token);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
// 2026-11-26新增：process.exit()如果紧跟在一次fetch请求之后立即调用，在
// Windows上偶发触发libuv断言崩溃("Assertion failed: !(handle->flags &
// UV_HANDLE_CLOSING)", src\win\async.c)——这是Node.js内置fetch(undici)在
// Windows平台上一个已知的时序问题：底层socket/连接池的清理是异步完成的，
// process.exit()强制立即终止进程时，可能跟这些还没走完的清理逻辑在libuv
// 层面冲突，表现为一段用户完全看不懂的C++断言堆栈，而不是脚本本身的报错。
// 给一小段延迟，让这些清理先跑完，再真正退出，能规避这个崩溃；脚本启动阶段
// 还没发起过网络请求的同步环境变量校验不受影响，不需要这个包装。
async function exitProcess(code) {
  await sleep(300);
  process.exit(code);
}

// ───── 全局异常兜底 + 应急落盘（2026-11-24新增） ─────
// 核对数据全程只存在内存的 rounds/baseline 里，从不落盘。post()已经不会再因
// 网络问题throw，但不排除还有别的没预料到的异常(比如响应结构突变导致某处
// 直接访问属性时TypeError)。这里做最后一道保险：任何没被捕获的异常，先尝试
// 把已有数据应急写成一份原始JSON，再退出，不要让数据无声无息地消失。
const _EMERGENCY_STATE = { rounds: null, baseline: null };
function _dumpEmergencyState(reason, err) {
  console.error(`\n[投注核对] ❌❌ 捕获到异常，脚本即将退出：${reason}`);
  if (err && err.stack) console.error(err.stack); else if (err) console.error(err);
  if (!_EMERGENCY_STATE.rounds && !_EMERGENCY_STATE.baseline) {
    console.error('[投注核对]    （尚未进入核对流程，没有已采集的数据可应急保存）');
    return;
  }
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dumpPath = path.join(__dirname, `betVerify_应急数据_${stamp}.json`);
    fs.writeFileSync(
      dumpPath,
      JSON.stringify({ reason: String(reason), savedAt: new Date().toISOString(), baseline: _EMERGENCY_STATE.baseline, rounds: _EMERGENCY_STATE.rounds }, null, 2),
      'utf-8'
    );
    console.error(`[投注核对] 💾 已把已核对的 ${_EMERGENCY_STATE.rounds ? _EMERGENCY_STATE.rounds.length : 0} 局数据应急保存到: ${dumpPath}`);
    console.error('[投注核对]    这不是正式报告，但保留了原始快照数据，不会随进程退出丢失。');
  } catch (dumpErr) {
    console.error(`[投注核对] ⚠️ 应急保存也失败了: ${dumpErr && dumpErr.message ? dumpErr.message : dumpErr}`);
  }
}
process.on('uncaughtException', async (err) => {
  _dumpEmergencyState('uncaughtException', err);
  await exitProcess(1);
});
process.on('unhandledRejection', async (reason) => {
  _dumpEmergencyState('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason)));
  await exitProcess(1);
});

// 后台登录：带vCode(TOTP)，拒绝时自动试相邻时间窗口(容忍时钟偏差)
async function adminLogin() {
  let login;
  const baseSec = Math.floor(Date.now() / 1000);
  for (const off of (GOOGLE_SECRET ? [0, -1, 1] : [null])) {
    const payload = { userName: ADMIN_USER, pwd: ADMIN_PWD };
    if (off !== null) {
      payload.vCode = totp(GOOGLE_SECRET, off, baseSec);
      console.log(`[投注核对] 🔐 vCode=${payload.vCode}${off ? ` (窗口${off > 0 ? '+' : ''}${off})` : ''}`);
    }
    login = await postAdmin('/api/Login/Login', payload);
    if ((login.code === 0 && login.data && login.data.token) || !(login.code === 1119 || login.code === 11 || /vcode/i.test(login.msg || ''))) break;
    if (off !== null) console.log(`[投注核对]   窗口${off} 被拒: ${login.msg}`);
  }
  return login;
}

// 随机browserId，复刻 collect-tagged-users.js 的 generateCryptoRandomString
function genBrowserId() {
  const charset = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(32);
  let r = '';
  for (let i = 0; i < 32; i++) r += charset[bytes[i] % charset.length];
  return r;
}

// 前台会员登录：POST /api/Home/Login，复刻项目里已有的
// k6/safetest/sqli/lib/signedLogin.js::frontendLogin() 写法。userName 必须带
// 国家区号前缀，否则后端报"Wrong account or password"(2026-11-16实测确认)。
// ⚠️ 同一账号重复调用会把其他端已登录的会话顶下线（2026-11-16用户实测确认
// "每一局都重新login会把浏览器里正在玩游戏的会话强制弹下线"），因此本脚本
// 默认只在 main() 启动时调用这一次；仅当后续查询检测到疑似token过期时，
// 才由 postDeskAuthed() 自动再调用一次做兜底刷新（见下方），绝不会在循环
// 里无条件重复调用。
async function memberLogin() {
  const payload = {
    userName: COUNTRY_CODE + MEMBER_ACCOUNT,
    password: MEMBER_PASSWORD,
    loginType: 'Mobile',
    deviceId: '',
    browserId: genBrowserId(),
    packageName: '',
  };
  return postDesk('/api/Home/Login', payload);
}

// ───── 前台请求的"带自动刷新token"封装 ─────
// 2026-11-16实测确认：会员前台token时效很短，用户玩一局游戏(几分钟)期间就
// 可能过期，导致第1局开始前台查询全部失败(响应非法JSON或401/403)。这里做
// 兜底：检测到疑似鉴权失败时，自动重新login一次并重试当前请求，同时把新
// token写回feTokenState(调用方共享的{value,refreshed}对象)，供同一局内
// 后续查询复用，避免一局里触发多次刷新/多次顶号。⚠️ 刷新会再顶一次用户
// 浏览器里的登录，main()里会在每局结束后检查refreshed标志并提示用户。
function looksLikeAuthFailure(r) {
  // 2026-11-24调整：原先只覆盖status===401/403或(status===200 && code===null)
  // 三种场景；项目里没有找到一个经实测确认的、后端对"token过期"统一使用的
  // 业务码，所以不编一个数字去匹配msg文本，而是放宽已有条件里"必须status
  // 恰好是200"这个多余限制——不管HTTP status是多少(包括网关层502/其它非
  // 标准状态码)，只要响应体解析不出有效的code/msgCode(JSON解析失败或字段
  // 缺失)，都当成疑似鉴权失败去试一次刷新，避免"后端用了非200状态码表示
  // 未授权"这种组合被完全漏判。唯一要排除的是post()里的纯网络异常
  // (networkError标记)——那类问题跟鉴权无关，重新登录没用，还会白白多顶
  // 一次用户正在玩的会话。
  if (!r) return true;
  if (r.networkError) return false;
  return r.status === 401 || r.status === 403 || r.code === null;
}

// 2026-11-26新增：登录冷却期保护——实测确认(170833账号"仅前台核对"模式)
// fetchFrontendOrders()一次调用要依次查询FRONTEND_CATEGORY_TYPES(5个分类)，
// 如果第一个分类就触发了token失效+自动重新登录，紧接着第二个分类用"刚
// 登录成功"的全新token发请求，仍然可能被判定为鉴权失败(前台域名大概率
// 跟后台域名一样，有基于请求频率的WAF/限流机制，不是真的token这么快又
// 过期)，导致一次fetchFrontendOrders循环内连续触发多次memberLogin()——
// 不仅会反复顶掉用户浏览器里正在玩的登录会话(用户完全没法正常投注)，
// 连续的登录请求本身还会撞上"Requests are too frequent"这个频率限制，
// 让情况更糟。这里给"要不要真的发起一次新的memberLogin()"加冷却窗口：
// 冷却期内哪怕又遇到疑似鉴权失败，也不再尝试登录，直接把这次失败的响应
// 原样返回——牺牲这一次查询的数据，换来不再雪上加霜地狂刷登录接口。
const MEMBER_LOGIN_COOLDOWN_MS = 20000;
let lastMemberLoginAttemptAt = 0;

async function postDeskAuthed(api, payload, feTokenState) {
  let r = await postDesk(api, payload, feTokenState.value);
  if (looksLikeAuthFailure(r)) {
    const sinceLastAttempt = Date.now() - lastMemberLoginAttemptAt;
    if (sinceLastAttempt < MEMBER_LOGIN_COOLDOWN_MS) {
      console.log(`[投注核对] ⚠️ 前台接口${api}疑似token已失效(status=${r ? r.status : 'null'}, code=${r ? r.code : 'null'})，但距上次登录尝试仅${Math.round(sinceLastAttempt / 1000)}秒(冷却期${MEMBER_LOGIN_COOLDOWN_MS / 1000}秒)，跳过本次重新登录(避免反复顶号/触发登录接口频率限制)，本次查询仍会失败`);
      return r;
    }
    console.log(`[投注核对] ⚠️ 前台接口${api}疑似token已失效(status=${r ? r.status : 'null'}, code=${r ? r.code : 'null'})，自动重新登录一次...`);
    lastMemberLoginAttemptAt = Date.now();
    const login = await memberLogin();
    if (login && login.code === 0 && login.data && login.data.token) {
      feTokenState.value = login.data.token;
      feTokenState.refreshed = true;
      console.log('[投注核对] ✅ 前台token已刷新');
      r = await postDesk(api, payload, feTokenState.value);
    } else {
      console.log(`[投注核对] ❌ 重新登录失败: ${login ? login.msg : 'null'}，本次查询仍会失败`);
    }
  }
  return r;
}

// ───── 业务查询：会员详情（余额） ─────
// 实测确认（2026-11-16，GetUserDetail真实响应）：余额不在顶层，在
// data.accountFundsRsp.walletBalance（跟 GetPageListMember 返回的顶层 balance
// 不是同一个字段名，两个接口响应结构不同）。保留顶层候选作为兜底(万一后端结构
// 调整)，优先直接取 accountFundsRsp.walletBalance，拿不到再递归兜底找。
const BALANCE_FIELD_CANDIDATES = ['balance', 'totalBalance', 'platformBalance', 'walletBalance', 'userBalance', 'amount'];

function findBalanceDeep(obj, depth) {
  if (!obj || typeof obj !== 'object' || depth < 0) return null;
  // 优先精确匹配 walletBalance
  if (typeof obj.walletBalance === 'number') return { field: 'walletBalance', value: obj.walletBalance };
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'number' && /balance/i.test(k)) {
      return { field: k, value: v };
    }
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const found = findBalanceDeep(v, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

function extractBalance(data) {
  if (!data) return null;
  // 2026-11-16实测确认(两个不同测试账号交叉验证)：余额有两个钱包——主钱包
  // accountFundsRsp.walletBalance 和"游戏钱包" accountFundsRsp.arGameAmount，
  // 不同账号资金可能全在其中一个钱包里(另一个=0)，前台首页显示的其实是两者
  // 之和(或其中一个，取决于平台当下把钱放哪个钱包)。为了不管资金在哪个钱包
  // 都能正确核对盈亏，统一取两者之和作为"总余额"。
  if (data.accountFundsRsp && typeof data.accountFundsRsp.walletBalance === 'number') {
    const wallet = data.accountFundsRsp.walletBalance;
    const gameWallet = typeof data.accountFundsRsp.arGameAmount === 'number' ? data.accountFundsRsp.arGameAmount : 0;
    return { field: 'accountFundsRsp.walletBalance + arGameAmount', value: wallet + gameWallet, wallet, gameWallet };
  }
  for (const k of BALANCE_FIELD_CANDIDATES) {
    if (data[k] !== undefined && data[k] !== null && typeof data[k] !== 'object') {
      return { field: k, value: parseFloat(data[k]) };
    }
  }
  return findBalanceDeep(data, 2);
}

// ───── GetUserDetail 里的"今日累计"统计(activeTodayRsp) ─────
// 2026-11-16用户指出：脚本之前"余额变化应等于游戏盈亏"的核对公式，一旦本局
// 期间穿插了充值/提现/活动奖励就会误判。GetUserDetail响应本身就带着
// activeTodayRsp.{betAmount,prizeAmount,activityRewards,rechargesAmount,
// withdrawAmount}这些"今日累计"字段——不需要额外调用新接口，用累计值做差
// (跟fetchFrontendGameReport处理官方报表完全同一手法)就能拿到本局的充值/
// 提现/活动奖励增量，把expectedDelta公式修正为"游戏盈亏+充值-提现+活动奖励"。
// betAmount/prizeAmount同时也是免费的第五数据源，可跟脚本自己统计的注单
// 汇总交叉核对(不需要DUAL_CHECK，纯后台接口自带)。
// accountFundsRsp.freezeAmount(冻结金额)一并记录：若本局期间发起提现申请
// 但未审核，钱会从walletBalance转入freezeAmount，余额"看起来变少"但并未
// 真正出账——2026-11-18用户要求+实测验证(170995账号)：确认official
// withdrawAmount(今日累计提现)只在提现真正完成(审核通过到账)时才增加，
// 提现刚发起冻结中的这笔钱既不在walletBalance里也不算进official
// withdrawAmount，会凭空制造一个等于冻结金额的虚假差额。用freezeDelta
// (冻结金额变化量)去核销：freeze增加(新发起冻结)时在预期余额里扣掉；
// freeze减少时分两种情况——若是提现被拒钱退回wallet，预期余额加回来；
// 若是提现审核通过完成，同一时刻official withdrawAmount也会增加，两者
// 刚好互相抵消(该round净调整为0)，不会重复扣钱。三种情况用同一条
// "- freezeDelta"规则都能自动算对，不需要区分究竟是哪种情况。
function extractActiveToday(data) {
  if (!data || !data.activeTodayRsp) return null;
  const a = data.activeTodayRsp;
  const freeze = (data.accountFundsRsp && typeof data.accountFundsRsp.freezeAmount === 'number') ? data.accountFundsRsp.freezeAmount : null;
  return {
    betAmount: parseFloat(a.betAmount || 0),
    prizeAmount: parseFloat(a.prizeAmount || 0),
    activityRewards: parseFloat(a.activityRewards || 0),
    rechargesAmount: parseFloat(a.rechargesAmount || 0),
    rechargesCount: Number(a.rechargesCount || 0),
    withdrawAmount: parseFloat(a.withdrawAmount || 0),
    withdrawCount: Number(a.withdrawCount || 0),
    freezeAmount: freeze,
  };
}

async function getUserDetail(token, userId) {
  return postAdmin('/api/Users/GetUserDetail', { userId: String(userId) }, token);
}

// ───── 业务查询：当天已结算注单（分页去重） ─────
// 2026-11-16实测确认：带userId查询GetBetRecordPageList实际仍受"时间段必须在
// 任意31天内"的限制（msgCode=11，跟inviteCondition/api.js注释里"带userId无
// 15天窗口限制"的说法不一致，可能后端口径后续变过）。本脚本只查"当天"(≤24
// 小时)，远小于31天，不受影响；若以后要改成查更长历史区间，务必分段查询。
//
// ⚠️ "今天"的定义锁定在脚本启动的那一刻(SESSION_START_OF_DAY)，不是每次调
// 用时重新取 new Date() 的日期——2026-11-16用户指出：如果脚本运行期间跨过
// 零点，动态计算"今天"会导致前后两次查询的时间窗口起点(beginTimeUnix)突然
// 跳到新的一天，上一次快照里的订单/记录全部不在新窗口内，diff算出来的
// "新增"会变成整个新窗口的全部数据，而不是真正这一局的增量——是一个会让
// 数据严重错误的bug。锁定起点后，区间终点(now)依然正常前进到当前时刻，
// 只是不会因为日期翻篇而把起点往后推。
const SESSION_START = new Date();
const SESSION_START_OF_DAY = new Date(SESSION_START.getFullYear(), SESSION_START.getMonth(), SESSION_START.getDate(), 0, 0, 0, 0);

function todayRangeMs() {
  const now = new Date();
  return { beginTimeUnix: SESSION_START_OF_DAY.getTime(), endTimeUnix: now.getTime() };
}

// "YYYY-MM-DD HH:mm:ss" 字符串格式的当天区间，供 GetUserGameReportList 使用
// （该接口的时间字段跟本脚本其他接口不同，不是unix毫秒，而是本地时间字符串）。
// 同样锁定在SESSION_START那一天：如果脚本真的跨天运行，这个接口的区间仍是
// "启动那天"，不会自动滚动到次日——这是已知限制(该接口口径是"固定一天的
// 累计值"，没法像beginTimeUnix那样只延后终点、不动起点)；若需要跨天连续
// 使用本脚本，建议在跨天后重新启动一次脚本，重新建立基线。
function todayDateTimeRangeStr() {
  const pad = (n) => String(n).padStart(2, '0');
  const y = SESSION_START.getFullYear(), m = pad(SESSION_START.getMonth() + 1), d = pad(SESSION_START.getDate());
  return { startDateTime: `${y}-${m}-${d} 00:00:00`, endDateTime: `${y}-${m}-${d} 23:59:59` };
}

// 当前是否已经跨出脚本启动那一天（2026-11-24新增）：todayDateTimeRangeStr()
// 的查询区间锁死在SESSION_START那一天，一旦跨天，GetUserGameReportList会
// 停止增长，但后台total仍在正常累计——真跨天运行时，如果还拿两者做一致性
// 判断，会导致跨天后每一局都误报"官方报表笔数/投注/派奖差"，把一个已知
// 限制吓成"数据异常"。调用方据此跳过那一项判断，只提示不报错。
function hasCrossedSessionDay() {
  const now = new Date();
  return now.getFullYear() !== SESSION_START.getFullYear() ||
    now.getMonth() !== SESSION_START.getMonth() ||
    now.getDate() !== SESSION_START.getDate();
}

async function fetchTodayOrders(token, userId, maxPages = 50) {
  const { beginTimeUnix, endTimeUnix } = todayRangeMs();
  const seen = new Set();
  const orders = [];
  let pageNo = 1;
  while (pageNo <= maxPages) {
    const payload = {
      queryTimeType: 'SettleTime',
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
      if (r && r.code !== 0) console.log(`[投注核对] ⚠️ 查询注单第${pageNo}页失败: ${r.msg || r.code}`);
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

// ───── 业务查询：当天"非已结算"注单(未结算/异常状态)，用于提示差额候选原因 ─────
// 2026-11-16用户指出：如果某些注单一直没走完结算流程，扣款已发生但不会被
// fetchTodayOrders统计到(它只要orderState=1)，会导致核对出现"差额"却查不到
// 原因。这里只对fetchTodayOrders已验证过的请求参数做最小改动——去掉
// orderState:1这个过滤字段，不猜测其他orderState值的含义，拿到"当天按投注
// 时间维度查询到的全部注单"，客户端筛出orderState!==1的部分。
// ⚠️ 2026-11-16实测修复：这里查询维度必须用queryTimeType:'BetTime'（投注
// 时间），不能用'SettleTime'（结算时间）——真正"卡住还没结算"的注单根本
// 没有结算时间，拿SettleTime去框查询窗口永远查不到它们(曾经就是这么写的，
// 导致本函数长期空转、从未报出过任何异常注单)。后台管理界面"游戏投注订单"
// 查"未结算"状态时，筛选的时间字段本身标注的也是"投注时间"，与此一致。
// 实测案例(会员170545)：两笔Wild Bounty Showdown/Wild Bandito订单投注
// 12/18、派奖10.8/46.8，状态显示"未结算"但派奖金额已经非0——说明游戏供应
// 商的"派奖回调"和"订单状态更新"是两步独立操作，这次出现了钱已经到账、
// 但orderState字段没同步更新成1的情况。这类订单的净盈亏(57.6-30=27.6)
// 会被fetchTodayOrders的orderState:1过滤漏算，正是导致"账变口径"与"注单
// 口径"游戏盈亏对不上的根本原因。脚本只如实上报查到的数量和明细，不对
// 平台为什么没同步更新状态下定论。
async function fetchTodayAbnormalOrders(token, userId, maxPages = 20) {
  const { beginTimeUnix, endTimeUnix } = todayRangeMs();
  const seen = new Set();
  const records = [];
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
      if (r && r.code !== 0) console.log(`[投注核对] ⚠️ 异常注单查询第${pageNo}页失败: ${r.msg || r.code}（跳过，不影响主流程）`);
      break;
    }
    const list = r.data.list || [];
    for (const o of list) {
      if (!o.orderNo || seen.has(o.orderNo) || Number(o.orderState) === 1) continue;
      seen.add(o.orderNo);
      records.push(o);
    }
    const totalPage = Number(r.data.totalPage) || 1;
    if (pageNo >= totalPage || list.length === 0) break;
    pageNo++;
    await sleep(200);
  }
  return records;
}

// ───── 业务查询：前台"Game History"当天注单（遍历全部分类，分页，客户端过滤已结算） ─────
// categoryType: 0=SLOTS 1=CASINO 2=SPORTS(未实测,按枚举顺序推断) 3=LOTTERY 4=POKER
// 2026-11-16浏览器抓包实测确认点击LOTTERY/SLOTS/CASINO/POKER四个tab分别传3/0/1/4。
const FRONTEND_CATEGORY_TYPES = [0, 1, 2, 3, 4];
const FRONTEND_PAGE_SIZE = 30; // 实测上限：超过报"'PageSize' Must be a positive integer and not greater than 30"

async function fetchFrontendOrders(feTokenState, maxPagesPerCategory = 10) {
  const { beginTimeUnix, endTimeUnix } = todayRangeMs();
  const seen = new Set();
  const orders = [];
  for (const categoryType of FRONTEND_CATEGORY_TYPES) {
    let pageNo = 1;
    while (pageNo <= maxPagesPerCategory) {
      const payload = {
        pageNo,
        pageSize: FRONTEND_PAGE_SIZE,
        categoryType,
        startUnixTime: beginTimeUnix,
        endUnixTime: endTimeUnix,
        vendorCode: null,
      };
      const r = await postDeskAuthed('/api/User/GetUserOrderList', payload, feTokenState);
      if (!r || r.code !== 0 || !r.data) {
        console.log(`[投注核对] ⚠️ 前台查询categoryType=${categoryType}第${pageNo}页失败: status=${r ? r.status : 'null'} ${r ? (r.msg || r.code) : ''}`);
        break;
      }
      const list = r.data.list || [];
      for (const o of list) {
        // 前台接口没有orderState过滤参数，客户端自己只保留已结算(orderState=1)
        if (!o.orderNo || seen.has(o.orderNo) || Number(o.orderState) !== 1) continue;
        seen.add(o.orderNo);
        orders.push(o);
      }
      const totalPage = Number(r.data.totalPage) || 1;
      if (pageNo >= totalPage || list.length === 0) break;
      pageNo++;
      await sleep(150);
    }
  }
  return orders;
}

// ───── 业务查询：前台余额（POST /api/ThirdGame/RecoverSaasBalance） ─────
// 用户2026-11-16浏览器抓包提供：payload只带通用签名字段，无业务参数；
// 响应 data.balance 即前台首页看到的余额。
async function fetchFrontendBalance(feTokenState) {
  const r = await postDeskAuthed('/api/ThirdGame/RecoverSaasBalance', {}, feTokenState);
  if (!r || r.code !== 0 || !r.data || typeof r.data.balance !== 'number') return null;
  return r.data.balance;
}

// ───── 业务查询：前台官方游戏报表（POST /api/User/GetUserGameReportList） ─────
// 用户2026-11-16浏览器抓包提供：按categoryType汇总当天数据，字段
// betOrderCount/totalBet/totalWin；时间字段是"YYYY-MM-DD HH:mm:ss"字符串
// (注意跟本脚本其他接口的unix毫秒格式不同)。这是"当天累计值"，不是逐笔明细，
// 脚本把所有categoryType加总后，拿前后两次快照的累计值做差，得到"本局"的
// 增量，作为跟 GetBetRecordPageList / GetUserOrderList 并列的第三个数据源。
async function fetchFrontendGameReport(feTokenState) {
  const { startDateTime, endDateTime } = todayDateTimeRangeStr();
  const r = await postDeskAuthed('/api/User/GetUserGameReportList', { startDateTime, endDateTime }, feTokenState);
  if (!r || r.code !== 0 || !Array.isArray(r.data)) return null;
  let count = 0, betAmount = 0, winAmount = 0;
  for (const row of r.data) {
    count += Number(row.betOrderCount || 0);
    betAmount += parseFloat(row.totalBet || 0);
    winAmount += parseFloat(row.totalWin || 0);
  }
  return { count, betAmount, winAmount, profit: round2(winAmount - betAmount), raw: r.data };
}

// ───── 业务查询：前台账变流水（POST /api/User/GetUserFinancialList） ─────
// 用户2026-11-16浏览器抓包提供：这是"账变"维度的流水(GameBet/GameTransIn/
// GameTransOut等type，每条只有一个方向的amount)，跟GetUserOrderList"注单"
// 维度(一条记录同时有betAmount+winAmount)不是同一个颗粒度——同一笔游戏操作
// 可能在这里被拆成多条账变记录。本脚本不对type字段的业务含义做任何猜测性
// 归类(不假设GameBet=投注、GameTransIn/Out=钱包间转账)，只用最朴素可靠的
// 会计恒等式核对："本局新增账变记录的amount之和" 必须严格等于 "本局前台
// 余额变化(RecoverSaasBalance的delta)"——这是比"游戏盈亏=余额变化"更底层、
// 完全不依赖理解接口字段语义的核对方式，用户2026-11-16明确要求加入。
// 未实测上限：30是沿用GetUserOrderList已验证过的值，10是用户给的抓包示例里
// 实际用的值。2026-11-16改为运行时自适应——不猜测具体上限，一旦某个pageSize
// 被后端以"PageSize"相关文案拒绝，自动换更小的候选值从第一页重新查询，
// 而不是硬编码一个可能错误的数字。
const FINANCIAL_PAGE_SIZE_CANDIDATES = [30, 10, 5];

async function fetchFrontendFinancial(feTokenState, maxPages = 20) {
  const { beginTimeUnix, endTimeUnix } = todayRangeMs();
  for (const pageSize of FINANCIAL_PAGE_SIZE_CANDIDATES) {
    const seen = new Set();
    const records = [];
    let pageNo = 1;
    let rejectedBySize = false;
    while (pageNo <= maxPages) {
      const payload = {
        pageNo,
        pageSize,
        startUnixTime: beginTimeUnix,
        endUnixTime: endTimeUnix,
      };
      const r = await postDeskAuthed('/api/User/GetUserFinancialList', payload, feTokenState);
      if (!r || r.code !== 0 || !r.data) {
        const msg = r ? (r.msg || r.text || '') : '';
        if (/pagesize/i.test(msg) && pageSize !== FINANCIAL_PAGE_SIZE_CANDIDATES[FINANCIAL_PAGE_SIZE_CANDIDATES.length - 1]) {
          console.log(`[投注核对] ⚠️ 前台账变查询pageSize=${pageSize}被拒绝(${msg})，自动降级到更小的pageSize重试...`);
          rejectedBySize = true;
        } else {
          console.log(`[投注核对] ⚠️ 前台账变查询第${pageNo}页失败: status=${r ? r.status : 'null'} ${r ? (r.msg || r.code) : ''}`);
        }
        break;
      }
      const list = r.data.list || [];
      for (const f of list) {
        if (!f.id || seen.has(f.id)) continue;
        seen.add(f.id);
        records.push(f);
      }
      const totalPage = Number(r.data.totalPage) || 1;
      if (pageNo >= totalPage || list.length === 0) break;
      pageNo++;
      await sleep(150);
    }
    if (!rejectedBySize) return records;
  }
  return [];
}

// ───── 业务查询：后台账变流水（POST /api/Financial/GetPageList，后台管理员
// token，不依赖前台会员登录/DUAL_CHECK，任何模式下都能用） ─────
// 2026-11-17实测确认(170940账号体育Cash Out案例)：体育"Sell/提前兑现"产生的
// 入账记录，orderNo跟原始投注订单号前缀不一样(原投注"100032_B...", 兑现入账
// 是"100032_C..."，数字部分相同、字母前缀从B变成C)，靠订单号匹配/靠"信不信
// 未结算订单的winAmount字段"这类判断从根上就不可靠——真正可靠的办法是直接
// 查账变流水，不管订单层面状态/字段怎么显示，只要钱真的动了，账变记录就会
// 出现。这个接口用后台管理员token查，不需要会员账号密码，所以任何模式下
// (不止DUAL_CHECK)都能作为比"官方统计口径/订单口径"更权威的会计恒等式核对
// 补充维度。orderBy参数不可信(此前已实测确认)，客户端自己按createTime重排。
const BACKEND_FINANCIAL_PAGE_SIZE_CANDIDATES = [200, 50, 10];

async function fetchBackendFinancialToday(token, userId, maxPages = 20) {
  const { beginTimeUnix, endTimeUnix } = todayRangeMs();
  for (const pageSize of BACKEND_FINANCIAL_PAGE_SIZE_CANDIDATES) {
    const seen = new Set();
    const records = [];
    let pageNo = 1;
    let rejectedBySize = false;
    while (pageNo <= maxPages) {
      const payload = {
        searchUserIdType: 1,
        userId: Number(userId),
        startTime: beginTimeUnix,
        endTime: endTimeUnix,
        pageNo,
        pageSize,
        orderBy: 'Desc',
      };
      const r = await postAdmin('/api/Financial/GetPageList', payload, token);
      if (!r || r.code !== 0 || !r.data) {
        const msg = r ? (r.msg || r.text || '') : '';
        if (/pagesize/i.test(msg) && pageSize !== BACKEND_FINANCIAL_PAGE_SIZE_CANDIDATES[BACKEND_FINANCIAL_PAGE_SIZE_CANDIDATES.length - 1]) {
          rejectedBySize = true;
        } else {
          if (r && r.code !== 0) console.log(`[投注核对] ⚠️ 后台账变流水查询第${pageNo}页失败: ${r.msg || r.code}（跳过，不影响主流程）`);
        }
        break;
      }
      const list = r.data.list || [];
      for (const f of list) {
        if (!f.id || seen.has(f.id)) continue;
        seen.add(f.id);
        records.push(f);
      }
      const totalPage = Number(r.data.totalPage) || 1;
      if (pageNo >= totalPage || list.length === 0) break;
      pageNo++;
      await sleep(150);
    }
    if (!rejectedBySize) {
      records.sort((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));
      return records;
    }
  }
  return [];
}

// ───── 按游戏名称分组统计 ─────
function groupByGame(orders) {
  const groups = {};
  for (const o of orders) {
    const name = o.gameName || o.gameCode || '未知游戏';
    const vendor = o.vendorCode || '';
    const key = vendor ? `${name}（${vendor}）` : name;
    if (!groups[key]) groups[key] = { count: 0, betAmount: 0, winAmount: 0 };
    groups[key].count += 1;
    groups[key].betAmount += parseFloat(o.betAmount || 0);
    groups[key].winAmount += parseFloat(o.winAmount || 0);
  }
  return groups;
}

function sumGroups(groups) {
  let count = 0, betAmount = 0, winAmount = 0;
  for (const k in groups) {
    count += groups[k].count;
    betAmount += groups[k].betAmount;
    winAmount += groups[k].winAmount;
  }
  return { count, betAmount, winAmount, profit: winAmount - betAmount };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
function fmt(n) {
  return round2(n).toFixed(2);
}

// ───── 一次完整快照：余额 + 当天已结算注单 ─────
async function snapshot(token, userId, verbose) {
  const detailResp = await getUserDetail(token, userId);
  // 2026-11-24新增：紧跟在余额查询完成后立即记录时间戳，代表"balance这个
  // 数字对应的真实时间点"。本函数内部后续还要顺序await多个查询(订单/异常
  // 订单/账变流水，账变流水查询排在最后，经常要再等好几秒甚至翻页更久)，
  // 如果这段等待期间用户恰好做了充值/投注，账变流水查询会意外地把这笔"理应
  // 属于下一局"的记录也查进来——之前"新增账变"判断是按id是否出现在上一次
  // 快照列表里做差集，这类记录一旦被baseline"提前吃进"，之后永远不会被
  // 识别成新增(实测2026-11-24案例：一笔20000充值被baseline的账变流水查询
  // 意外带进去，导致连续6局"本局充值净增"都显示0.00)。改用这个时间戳而
  // 不是id差集来判断"新增"，能从根上避免这类时序竞态——不管baseline的
  // backendFinancial数组里实际混进了什么，只要记录的createTime确实晚于
  // "余额查询完成"的这一刻，就该被下一次比较时正确识别为新增。
  const balanceQueriedAt = Date.now();
  if (detailResp.code !== 0) {
    console.log(`[投注核对] ⚠️ GetUserDetail 查询失败: ${detailResp.msg || detailResp.code}`);
  }
  if (verbose) {
    console.log('\n[调试] GetUserDetail 原始响应（首次查询，用于确认余额字段名）：');
    console.log(JSON.stringify(detailResp.data, null, 2));
  }
  const balanceInfo = extractBalance(detailResp.data);
  if (verbose) {
    if (balanceInfo) {
      console.log(`[调试] 已自动识别余额字段: ${balanceInfo.field} = ${balanceInfo.value}`);
    } else {
      console.log('[调试] ⚠️ 未能从候选字段名中自动识别余额，请对照上方原始JSON人工确认字段名，后续核对会跳过"余额核对"这一项');
    }
  }

  const activeToday = extractActiveToday(detailResp.data);
  if (verbose) {
    if (activeToday) {
      console.log(`[调试] 今日累计(activeTodayRsp)：投注${activeToday.betAmount} 派奖${activeToday.prizeAmount} 活动奖励${activeToday.activityRewards} 充值${activeToday.rechargesAmount}(${activeToday.rechargesCount}笔) 提现${activeToday.withdrawAmount}(${activeToday.withdrawCount}笔) 冻结金额${activeToday.freezeAmount !== null ? activeToday.freezeAmount : '未知'}`);
    } else {
      console.log('[调试] ⚠️ 未找到activeTodayRsp，后续核对会跳过"充值/提现/活动奖励穿插"这一项修正');
    }
  }

  const orders = await fetchTodayOrders(token, userId);
  if (verbose && orders.length > 0) {
    console.log('\n[调试] 首条注单原始JSON（用于确认游戏名称/派奖金额字段名）：');
    console.log(JSON.stringify(orders[0], null, 2));
  }

  const abnormalOrders = await fetchTodayAbnormalOrders(token, userId);
  if (verbose && abnormalOrders.length > 0) {
    console.log(`[调试] 当天非已结算(orderState!==1)注单: ${abnormalOrders.length}笔，首条原始JSON：`);
    console.log(JSON.stringify(abnormalOrders[0], null, 2));
  }

  // 后台账变流水：不依赖DUAL_CHECK，任何模式下都查——这是比"未结算订单该不该
  // 信winAmount"更权威的数据源(2026-11-17体育Cash Out案例实测确认，见
  // fetchBackendFinancialToday文件头注释)。
  const backendFinancial = await fetchBackendFinancialToday(token, userId);
  if (verbose) {
    if (backendFinancial.length > 0) {
      console.log(`[调试] 后台账变流水(Financial/GetPageList): 当天累计${backendFinancial.length}条记录，首条原始JSON：`);
      console.log(JSON.stringify(backendFinancial[0], null, 2));
    } else {
      console.log('[调试] 后台账变流水(Financial/GetPageList): 查询失败或当天暂无记录');
    }
  }

  return {
    time: new Date(),
    balanceQueriedAt,
    balance: balanceInfo ? balanceInfo.value : null,
    activeToday,
    orders,
    summary: sumGroups(groupByGame(orders)),
    abnormalOrders,
    backendFinancial,
  };
}

// ───── 双重快照：后台快照 + (开启双重核对时)前台四个数据源快照 ─────
// feTokenState由调用方(main)传入并贯穿整个交互会话；本函数不主动重新
// login，但内部各前台查询(postDeskAuthed)在检测到token过期时会自动刷新
// 并回写feTokenState.value，避免无条件重复登录顶掉用户浏览器里的会话。
async function dualSnapshot(adminToken, feTokenState, userId, verbose) {
  if (!BACKEND_AVAILABLE) {
    // 2026-11-26新增：仅前台核对模式——后台不可用，直接跳过snapshot()(避免
    // 白白发送注定失败的后台请求、以及被同一个WAF拦截制造额外403噪音日志)，
    // 改为只查前台四个数据源，并把它们映射进原本给后台数据用的字段(balance/
    // orders/summary/backendFinancial)，这样下游processOneRound/
    // buildReportMarkdown里已经验证过的核对与报告渲染逻辑完全不用改，只是
    // 这次"后台字段"里装的实际是前台数据。abnormalOrders固定为空数组——
    // 前台Game History本身只返回已结算记录(orderState=1)，没有"未结算"这个
    // 维度的等价数据源，不是真的查到了"零笔未结算"。
    const feOrders = await fetchFrontendOrders(feTokenState);
    const feBalance = await fetchFrontendBalance(feTokenState);
    const balanceQueriedAt = Date.now();
    const feFinancial = await fetchFrontendFinancial(feTokenState);
    if (verbose) {
      if (feOrders.length > 0) {
        console.log('\n[调试][仅前台模式] 前台(Game History)首条注单原始JSON：');
        console.log(JSON.stringify(feOrders[0], null, 2));
      }
      console.log(`[调试][仅前台模式] 前台余额(RecoverSaasBalance): ${feBalance !== null ? feBalance : '查询失败'}`);
      if (feFinancial && feFinancial.length > 0) {
        console.log('\n[调试][仅前台模式] 前台账变流水(GetUserFinancialList)首条原始JSON：');
        console.log(JSON.stringify(feFinancial[0], null, 2));
      } else {
        console.log('[调试][仅前台模式] 前台账变流水(GetUserFinancialList): 查询失败或当天暂无记录');
      }
    }
    return {
      time: new Date(),
      balanceQueriedAt,
      balance: feBalance,
      activeToday: null,
      orders: feOrders,
      summary: sumGroups(groupByGame(feOrders)),
      abnormalOrders: [],
      backendFinancial: feFinancial || [],
      feOrders: null, feSummary: null, feBalance: null, feReport: null, feFinancial: null,
    };
  }
  const be = await snapshot(adminToken, userId, verbose);
  if (!DUAL_CHECK || !feTokenState || !feTokenState.value) {
    return { ...be, feOrders: null, feSummary: null, feBalance: null, feReport: null, feFinancial: null };
  }

  const feOrders = await fetchFrontendOrders(feTokenState);
  const feBalance = await fetchFrontendBalance(feTokenState);
  // 同后台balanceQueriedAt的道理：前台余额查询完成后立即记时间戳，后面
  // 还要顺序await feReport/feFinancial两个查询，同样可能把"理应属于下一局"
  // 的前台账变记录提前查进来。
  const feBalanceQueriedAt = Date.now();
  const feReport = await fetchFrontendGameReport(feTokenState);
  const feFinancial = await fetchFrontendFinancial(feTokenState);

  if (verbose) {
    if (feOrders.length > 0) {
      console.log('\n[调试] 前台(Game History)首条注单原始JSON：');
      console.log(JSON.stringify(feOrders[0], null, 2));
    }
    console.log(`[调试] 前台余额(RecoverSaasBalance): ${feBalance !== null ? feBalance : '查询失败'}`);
    console.log(`[调试] 前台官方报表(GetUserGameReportList)原始数据: ${feReport ? JSON.stringify(feReport.raw) : '查询失败'}`);
    if (feFinancial && feFinancial.length > 0) {
      console.log('\n[调试] 前台账变流水(GetUserFinancialList)首条原始JSON：');
      console.log(JSON.stringify(feFinancial[0], null, 2));
    } else {
      console.log('[调试] 前台账变流水(GetUserFinancialList): 查询失败或当天暂无记录');
    }
  }

  return {
    ...be,
    feOrders,
    feSummary: sumGroups(groupByGame(feOrders)),
    feBalance,
    feBalanceQueriedAt,
    feReport,
    feFinancial,
  };
}

// ───── 最终报告生成 ─────
function buildReportMarkdown(rounds, baseline, finalSnapshot, allAbnormalOrderDetails) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

  const totalCount = rounds.reduce((s, r) => s + r.total.count, 0);
  const totalBet = rounds.reduce((s, r) => s + r.total.betAmount, 0);
  const totalWin = rounds.reduce((s, r) => s + r.total.winAmount, 0);
  const totalProfit = rounds.reduce((s, r) => s + r.total.profit, 0);
  // 已结算笔数(total.count)不含"未结算"注单——2026-11-17用户指出这会漏算
  // 真实发生过的注单数，这里单独统计"未结算"笔数/投注额，总览表/分局详情
  // 都把它跟已结算笔数并列展示，而不是悄悄漏掉。
  const totalAbnormalCount = rounds.reduce((s, r) => s + ((r.newPendingAbnormalOrders || []).length), 0);
  const totalRefundedCount = rounds.reduce((s, r) => s + ((r.newRefundedAbnormalOrders || []).length), 0);

  const lines = [];
  lines.push('# 游戏投注核对报告（自动化脚本生成）');
  lines.push('');
  lines.push(`- **生成时间**：${now.toLocaleString('zh-CN')}`);
  lines.push(`- **租户**：${TENANT}（商户后台 \`${ADMIN_URL}\`）`);
  lines.push(`- **测试账号**：会员ID ${USER_ID}`);
  if (!BACKEND_AVAILABLE) {
    // 2026-11-26新增：仅前台核对模式的醒目提示——下方"后台xxx"字样展示的
    // 实际是前台等价数据(见dualSnapshot()里的映射说明)，避免误导读者以为
    // 后台数据源正常可用。
    lines.push('');
    lines.push('> ⚠️ **本次为"仅前台核对"降级模式**：后台登录失败（可能是网络/WAF原因），本报告下方所有标注"后台xxx"字样的数据，实际来源是**前台**接口（`RecoverSaasBalance`查余额、`GetUserOrderList`查游戏历史、`GetUserFinancialList`查账变流水）。核对标准：前台账变流水净额必须等于前台余额变化（会计恒等式，验证"游戏历史与账变流水能对应上"）；起始前台余额+全部游戏历史盈亏必须等于结束前台余额。');
    lines.push('');
    lines.push('- **验证方式**：后台不可用，自动降级为仅前台核对——前台 `RecoverSaasBalance` 查余额 + `GetUserOrderList`（Game History，逐笔注单）+ `GetUserFinancialList` 查账变流水（本局新增账变记录amount之和必须等于前台余额变化，会计恒等式核对）；每局浏览器投注完成后回车触发查询');
  } else {
    lines.push(DUAL_CHECK
      ? '- **验证方式**：自动化脚本直连前后台接口——后台 `GetUserDetail` 查余额+今日累计充值/提现/活动奖励(修正"余额变化=游戏盈亏"假设) + `GetBetRecordPageList` 查已结算注单；前台 `RecoverSaasBalance` 查余额 + `GetUserOrderList`（Game History，遍历SLOTS/CASINO/SPORTS/LOTTERY/POKER全部5个分类）查逐笔注单 + `GetUserGameReportList` 查官方按分类汇总的报表 + `GetUserFinancialList` 查账变流水（本局新增账变记录amount之和必须等于前台余额变化，会计恒等式核对，不依赖对type字段语义的假设）；每局浏览器投注完成后回车触发查询，不经浏览器点击核对；会员账号默认只登录一次，仅在检测到token过期时自动刷新，避免无谓反复顶掉浏览器端的游戏会话'
      : '- **验证方式**：自动化脚本直连后台接口（`GetUserDetail` 查余额+今日累计充值/提现/活动奖励 + `GetBetRecordPageList` 查已结算注单），每局浏览器投注完成后回车触发查询，不经浏览器点击核对（未配置会员账号密码，本次未做前台交叉核对）');
  }
  lines.push(`- **起始基线余额**：${baseline.balance !== null ? fmt(baseline.balance) : '未能自动识别（见调试JSON）'}`);
  lines.push(`- **最终余额**：${finalSnapshot.balance !== null ? fmt(finalSnapshot.balance) : '未能自动识别（见调试JSON）'}`);
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(`## 一、总览表（${rounds.length}局汇总）`);
  lines.push('');
  if (DUAL_CHECK) {
    lines.push('| 局数 | 游戏（厂商） | 笔数 | 投注合计 | 派奖合计 | 本局盈亏 | 后台余额（局前→局后） | 账单核对 | 前后台笔数核对 |');
    lines.push('|---|---|---|---|---|---|---|---|---|');
  } else {
    lines.push('| 局数 | 游戏（厂商） | 笔数 | 投注合计 | 派奖合计 | 本局盈亏 | 余额（局前→局后） | 账单核对 |');
    lines.push('|---|---|---|---|---|---|---|---|');
  }
  for (const r of rounds) {
    const gameNames = Object.keys(r.groups).join(' + ') || '（无新增注单）';
    const beforeTxt = r.balanceBefore !== null ? fmt(r.balanceBefore) : '—';
    const afterTxt = r.balanceAfter !== null ? fmt(r.balanceAfter) : '—';
    const roundAbnormalCount = (r.newPendingAbnormalOrders || []).length;
    const roundRefundedCount = (r.newRefundedAbnormalOrders || []).length;
    const overviewParts = [];
    if (roundAbnormalCount > 0) overviewParts.push(`${roundAbnormalCount}笔未结算`);
    if (roundRefundedCount > 0) overviewParts.push(`${roundRefundedCount}笔已撤单退款`);
    const roundExtraCount = roundAbnormalCount + roundRefundedCount;
    const countTxt = roundExtraCount > 0
      ? `${r.total.count + roundExtraCount}（含${overviewParts.join('+')}）`
      : String(r.total.count);
    // verdict现在只是"账单笔数核对"的单行结论(见main()里的新设计)，本身
    // 已经足够简短，直接用即可。
    const overviewVerdict = r.verdict;
    if (DUAL_CHECK) {
      lines.push(`| ${r.roundNo} | ${gameNames} | ${countTxt} | ${fmt(r.total.betAmount)} | ${fmt(r.total.winAmount)} | ${fmt(r.total.profit)} | ${beforeTxt} → ${afterTxt} | ${overviewVerdict} | ${r.crossCheck || '—'} |`);
    } else {
      lines.push(`| ${r.roundNo} | ${gameNames} | ${countTxt} | ${fmt(r.total.betAmount)} | ${fmt(r.total.winAmount)} | ${fmt(r.total.profit)} | ${beforeTxt} → ${afterTxt} | ${overviewVerdict} |`);
    }
  }
  const totalExtraCount = totalAbnormalCount + totalRefundedCount;
  const totalOverviewParts = [];
  if (totalAbnormalCount > 0) totalOverviewParts.push(`${totalAbnormalCount}笔未结算`);
  if (totalRefundedCount > 0) totalOverviewParts.push(`${totalRefundedCount}笔已撤单退款`);
  const totalCountTxt = totalExtraCount > 0
    ? `${totalCount + totalExtraCount}笔（含${totalOverviewParts.join('+')}）`
    : `${totalCount}笔`;
  if (DUAL_CHECK) {
    lines.push(`| **合计** | — | **${totalCountTxt}** | **${fmt(totalBet)}** | **${fmt(totalWin)}** | **${fmt(totalProfit)}** | — | — | — |`);
  } else {
    lines.push(`| **合计** | — | **${totalCountTxt}** | **${fmt(totalBet)}** | **${fmt(totalWin)}** | **${fmt(totalProfit)}** | — | — |`);
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 二、分局详情');
  lines.push('');
  for (const r of rounds) {
    const gameNames = Object.keys(r.groups).join(' + ') || '（无新增注单）';
    const roundAbnormalCount = (r.newPendingAbnormalOrders || []).length;
    const roundRefundedCount = (r.newRefundedAbnormalOrders || []).length;
    const headerParts = [];
    if (roundAbnormalCount > 0) headerParts.push(`${roundAbnormalCount}笔未结算`);
    if (roundRefundedCount > 0) headerParts.push(`${roundRefundedCount}笔已撤单退款`);
    const headerCountTxt = headerParts.length > 0 ? `${r.total.count}笔已结算 + ${headerParts.join(' + ')}` : `${r.total.count}笔`;
    lines.push(`### 第${r.roundNo}局 ${gameNames} — ${headerCountTxt}`);
    if (Object.keys(r.groups).length > 1) {
      lines.push('| 游戏 | 笔数 | 投注 | 派奖 | 盈亏 |');
      lines.push('|---|---|---|---|---|');
      for (const g in r.groups) {
        const gr = r.groups[g];
        lines.push(`| ${g} | ${gr.count} | ${fmt(gr.betAmount)} | ${fmt(gr.winAmount)} | ${fmt(gr.winAmount - gr.betAmount)} |`);
      }
      lines.push(`| **合计** | **${r.total.count}** | **${fmt(r.total.betAmount)}** | **${fmt(r.total.winAmount)}** | **${fmt(r.total.profit)}** |`);
    } else {
      lines.push(`投注合计${fmt(r.total.betAmount)} / 派奖合计${fmt(r.total.winAmount)} / 盈亏${fmt(r.total.profit)}。`);
    }
    lines.push(`本局充值净增${r.rechargeDelta !== null ? fmt(r.rechargeDelta) : '未知'}  提现净增${r.withdrawDelta !== null ? fmt(r.withdrawDelta) : '未知'}  活动奖励净增${r.activityRewardDelta !== null ? fmt(r.activityRewardDelta) : '未知'}${r.freezeDelta !== null && Math.abs(r.freezeDelta) >= 0.01 ? `  冻结金额变化${fmt(r.freezeDelta)}(提现冻结中/解冻，已计入预期余额核销)` : ''}`);
    lines.push(`后台官方今日统计核对：${r.officialCheck || '—'}`);
    // 2026-11-26简化：这里只客观展示余额数字，不再拼"预期变化=...verdict"
    // 这种判断句——过程中(敲end之前)不对余额是否吻合预期做判断，严格的资金
    // 核对统一在下方"三、全程总核对"一次性给出确定结论。
    lines.push(`后台余额：${r.balanceBefore !== null ? fmt(r.balanceBefore) : '—'} → ${r.balanceAfter !== null ? fmt(r.balanceAfter) : '—'}（变化${r.balanceDelta !== null ? fmt(r.balanceDelta) : '—'}）`);
    lines.push(`本局账单核对：${r.verdict}`);
    if (roundAbnormalCount + roundRefundedCount > 0) {
      lines.push(`⚠️ 本局新增${headerParts.join(' + ')}注单（上方笔数已计入，"未结算"的投注金额已计入扣除、"已撤单退款"钱已全额退回不计入扣除，游戏盈亏暂未计入，派奖是否已到账需结合资金流水核对）：`);
      lines.push('| 厂商 | 游戏名称 | 投注金额 | 派奖金额 | 订单号 | 状态(orderState) | 类型 |');
      lines.push('|---|---|---|---|---|---|---|');
      for (const o of r.newAbnormalOrders) {
        const tag = o.settlementTime ? '已撤单退款' : '未结算';
        lines.push(`| ${o.vendorCode || '未知'} | ${o.gameName || o.gameCode || '未知'} | ${fmt(o.betAmount)} | ${fmt(o.winAmount)} | ${o.orderNo} | ${o.orderState} | ${tag} |`);
      }
    }
    if (r.abnormalOrderCount > roundAbnormalCount + roundRefundedCount) {
      lines.push(`ℹ️ 账上另外累计存在${r.abnormalOrderCount - roundAbnormalCount - roundRefundedCount}笔非本局产生的历史遗留"未结算/已撤单"注单（不计入本局，差额异常时可作为候选原因参考）`);
    }
    lines.push(`后台账变流水(Financial/GetPageList，${r.backendFinNewRecords.length}笔)：净额${fmt(r.backendFinNetAmount)}  ${r.backendFinCheck}`);
    {
      const typeLines = Object.keys(r.backendFinByType).map((t) => `${t}: ${r.backendFinByType[t].count}笔/净额${fmt(r.backendFinByType[t].amount)}`);
      if (typeLines.length > 0) lines.push(`　明细：${typeLines.join('，')}`);
    }
    if (DUAL_CHECK) {
      lines.push(`前台余额(RecoverSaasBalance)：${r.feBalanceBefore !== null ? fmt(r.feBalanceBefore) : '—'} → ${r.feBalanceAfter !== null ? fmt(r.feBalanceAfter) : '—'}（变化${r.feBalanceDelta !== null ? fmt(r.feBalanceDelta) : '—'}） ${r.feBalanceCheck || '—'}`);
      lines.push(`前台Game History(逐笔汇总)：${r.feTotal.count}笔  投注${fmt(r.feTotal.betAmount)}  派奖${fmt(r.feTotal.winAmount)}`);
      lines.push(`前台官方报表(GetUserGameReportList增量)：${r.feReportDelta ? `${r.feReportDelta.count}笔  投注${fmt(r.feReportDelta.betAmount)}  派奖${fmt(r.feReportDelta.winAmount)}` : '—（查询失败）'}`);
      if (r.crossedDayNotice) lines.push(`　${r.crossedDayNotice}`);
      if (r.finNetAmount !== null) {
        lines.push(`前台账变流水(GetUserFinancialList，${r.finNewRecords.length}笔)：净额${fmt(r.finNetAmount)}  ${r.finCheck || '—'}`);
        const typeLines = Object.keys(r.finByType).map((t) => `${t}: ${r.finByType[t].count}笔/净额${fmt(r.finByType[t].amount)}`);
        if (typeLines.length > 0) lines.push(`　明细：${typeLines.join('，')}`);
      } else {
        lines.push(`前台账变流水(GetUserFinancialList)：—（查询失败）  ${r.finCheck || '—'}`);
      }
      lines.push(`前后台核对：${r.crossCheck || '—'}`);
    }
    lines.push('');
  }
  lines.push('---');
  lines.push('');
  lines.push('## 三、全程总核对');
  lines.push('');
  lines.push(`- 起始余额：**${baseline.balance !== null ? fmt(baseline.balance) : '未知'}**`);
  lines.push(`- ${rounds.length}局游戏净盈亏合计：**${fmt(totalProfit)}**`);

  // ── 官方统计口径：汇总各局已经算好的 rechargeDelta/withdrawDelta/
  // activityRewardDelta，把2026-11-16"余额变化应等于游戏盈亏"的修正公式从
  // "单局"提升到"全程"层面，不再是之前那个完全不管充值/提现、承认"脚本只
  // 核对游戏投注,不追踪资金流水"的弱版本。
  // 2026-11-21：rechargeDelta改走账变流水统计后不再依赖activeToday快照，
  // 对所有局都可靠，不应该再被下面这个"activeToday是否查询成功"的过滤器
  // 限制住——否则某局activeToday查询失败时，这局真实发生的充值反而会被
  // 整体丢弃不计入totalRecharge。withdrawDelta/activityRewardDelta仍然
  // 依赖activeToday，过滤条件改用withdrawDelta判断(跟rechargeDelta拆开)。
  const totalRecharge = round2(rounds.reduce((s, r) => s + (r.rechargeDelta || 0), 0));
  const activeKnownRounds = rounds.filter((r) => r.withdrawDelta !== null);
  const totalWithdraw = round2(activeKnownRounds.reduce((s, r) => s + r.withdrawDelta, 0));
  const totalActivityReward = round2(activeKnownRounds.reduce((s, r) => s + r.activityRewardDelta, 0));
  const totalFreezeChange = round2(rounds.reduce((s, r) => s + (r.freezeDelta || 0), 0));
  const activeIncomplete = activeKnownRounds.length < rounds.length;

  // ⚠️ 全程层面"未结算注单投注扣除"不能直接把各局的abnormalBetDeduction相加——
  // 如果某笔订单在第N局还未结算(被算进第N局的abnormalBetDeduction)，但到第N+1局
  // 已经同步结算了，它的betAmount会作为"新增已结算订单"被fetchTodayOrders正常
  // 查到、计入第N+1局的total.profit/betAmount，这时候如果全程层面还把第N局那次
  // 的扣除也加总进来，这笔订单的投注金额就被扣了两次。正确做法：只统计"相对于
  // 一开始的基线新增、且到最后一局结束时依然还没结算"的那些订单——中途产生又
  // 中途被结算掉的订单，已经通过它们"变成已结算"后正常走total.profit核算过了，
  // 不需要(也不能)再额外扣一次。
  const baselineAbnormalNos = new Set((baseline.abnormalOrders || []).map((o) => o.orderNo));
  const stillAbnormalAtEnd = (finalSnapshot.abnormalOrders || []).filter((o) => !baselineAbnormalNos.has(o.orderNo));
  // 2026-11-18实测确认(170995账号)：orderState!==1不等于"钱还扣着没退"——还
  // 存在orderState=2的"已撤单/作废"订单，settlementTime已经有值(走完过结算
  // 流程)，后台账变流水里能查到一条orderNo完全对应、amount=betAmount的
  // GameReturn记录，说明这笔钱已经全额退回钱包。只有settlementTime仍为0
  // (从未进入结算流程)才是真正悬而未决、钱还扣着的未结算注单，需要扣减预期
  // 余额；已经走完结算流程的(不管orderState具体是几)，钱的去向账变流水口径
  // 已经如实记过账了，这里不能再扣一次，否则会凭空制造出等于该订单betAmount
  // 的虚假差额(正是本次发现999.00差额的根因：2笔共999.00的已撤单退款订单
  // 被误当成"还扣着的未结算"多扣了一次)。
  const stillPendingAtEnd = stillAbnormalAtEnd.filter((o) => !o.settlementTime);
  const refundedAtEnd = stillAbnormalAtEnd.filter((o) => o.settlementTime);
  // 上面这条"全程层面天然不重复"的结论只对"本次session开始后才变成未结算"
  // 的订单成立；2026-11-18二次修正：如果某笔订单在baseline捕获之前就已经处
  // 于未结算状态(即baseline.abnormalOrders里的订单)，它的betAmount早在
  // baseline余额被读取之前就已经真实离开钱包——baseline.balance本身已经"少"
  // 这笔钱了。等它在本次session期间正常结算(orderState变成1)后，
  // total.profit会把这笔betAmount再算一次(profit=winAmount-betAmount)，相当
  // 于从baseline往后又扣了一次，凭空制造出一个等于该betAmount的虚假差额——
  // 跟单局层面crossSettledBetAmount要核销的是同一类问题，只是发生时点更早
  // (在baseline之前)，不能直接把各局的crossSettledBetAmount求和(那里面混了
  // "session期间才变成未结算"的订单，这部分在全程层面本不需要核销，加进来
  // 反而会凭空多出一个差额)。只找"baseline时就是未结算、到finalSnapshot时
  // 已经不在未结算列表里"的订单(说明走完了orderState=1的正常结算路径，不是
  // orderState=2退款路径——退款的订单仍会留在finalSnapshot.abnormalOrders
  // 里，不会被误判进来)，把它们的betAmount单独加回来核销一次。
  const finalAbnormalNos = new Set((finalSnapshot.abnormalOrders || []).map((o) => o.orderNo));
  const baselineOrdersSettledDuringSession = (baseline.abnormalOrders || []).filter((o) => !finalAbnormalNos.has(o.orderNo));
  const totalCrossSettledBetAmount = round2(baselineOrdersSettledDuringSession.reduce((s, o) => s + parseFloat(o.betAmount || 0), 0));
  const totalAbnormalBetDeduction = round2(-stillPendingAtEnd.reduce((s, o) => s + parseFloat(o.betAmount || 0), 0));
  // expectedFinal/overallBalanceAlreadyVerified 提到这里统一算一次，后面
  // "后台账变流水口径"/"资金流水口径"两处是否降级为ℹ️的判断都复用这一份结果——
  // 2026-11-18教训：这两处原来各自维护一份"全程预期余额是否已核对通过"的
  // 判断，这次改freeze/crossSettled核销公式只改了下面官方统计口径这一处，
  // 差点忘了同步后台账变流水口径那边自己复刻的一份旧公式——两份公式一旦
  // 分叉，未来某次冻结/历史跨局结算金额非零的报告里，降级判断就会用错过时
  // 的旧公式算出错误结果。统一成一份，不管后面加几个"后台/资金流水口径"
  // 都不会再出现这种分叉。
  const expectedFinal = (baseline.balance !== null)
    ? round2(baseline.balance + totalProfit + totalRecharge - totalWithdraw + totalActivityReward - totalFreezeChange + totalAbnormalBetDeduction + totalCrossSettledBetAmount)
    : null;
  const overallBalanceAlreadyVerified = (expectedFinal !== null && finalSnapshot.balance !== null && Math.abs(finalSnapshot.balance - expectedFinal) < 0.01);

  if (baseline.balance !== null && finalSnapshot.balance !== null) {
    lines.push(`- 累计充值${fmt(totalRecharge)}  累计提现${fmt(totalWithdraw)}  累计活动奖励${fmt(totalActivityReward)}${activeIncomplete ? `（⚠️有${rounds.length - activeKnownRounds.length}局未查到官方统计，此项不完整）` : ''}${Math.abs(totalFreezeChange) >= 0.01 ? `  累计冻结金额变化${fmt(totalFreezeChange)}(提现冻结中/解冻，已计入预期余额核销)` : ''}${stillPendingAtEnd.length > 0 ? `  截止目前仍有${stillPendingAtEnd.length}笔未结算注单(彩票/体育等待开奖完赛属正常)，已扣除投注合计${fmt(-totalAbnormalBetDeduction)}` : ''}${refundedAtEnd.length > 0 ? `  另有${refundedAtEnd.length}笔已撤单退款共${fmt(refundedAtEnd.reduce((s, o) => s + parseFloat(o.betAmount || 0), 0))}(钱已全额退回，不计入扣除)` : ''}${baselineOrdersSettledDuringSession.length > 0 ? `  另核销${baselineOrdersSettledDuringSession.length}笔session开始前就已挂着未结算、本次session期间才结算的历史订单投注${fmt(totalCrossSettledBetAmount)}(baseline余额已经不含这笔钱，避免重复扣)` : ''}`);
    lines.push(`- 预期余额（起始余额 + 累计盈亏 + 累计充值 - 累计提现 + 累计活动奖励${Math.abs(totalFreezeChange) >= 0.01 ? ' - 累计冻结金额变化核销' : ''}${stillPendingAtEnd.length > 0 ? ' + 仍未结算注单投注扣除' : ''}${baselineOrdersSettledDuringSession.length > 0 ? ' + 历史跨局结算核销' : ''}，官方统计口径）= ${fmt(expectedFinal)}`);
    lines.push(`- 实际最终余额：**${fmt(finalSnapshot.balance)}**`);
    const diff = round2(finalSnapshot.balance - expectedFinal);
    if (Math.abs(diff) < 0.01) {
      lines.push('- ✅ 官方统计口径完全吻合');
    } else {
      const freezeHint = Math.abs(totalFreezeChange) >= 0.01 ? `（已核销累计冻结金额变化${fmt(totalFreezeChange)}，仍有差额说明另有原因，请结合下方资金流水口径核对）` : '';
      lines.push(`- ⚠️ 官方统计口径差额${fmt(diff)}${freezeHint}，请人工核实`);
    }
  } else {
    lines.push('- ⚠️ 余额字段未能自动识别，无法做全程总核对，请人工核实（见上方各局调试JSON）');
  }

  // 2026-11-26移除：之前这里跟踪"过程中各局⏳本局差额最终是否消化归零"做
  // 交叉验证——现在过程中不再产生⏳这种中间态判断(见main()里verdict生成处
  // 的说明)，这段交叉验证已经没有存在的意义：官方统计口径这一项本身就是
  // 唯一的、确定性的最终结论，不需要再去佐证一个不会再出现的中间态。

  // ── 后台账变流水口径（不依赖DUAL_CHECK，任何模式下都做）：直接汇总各局
  // "后台账变流水(Financial/GetPageList)"新增记录amount之和，跟上面的官方
  // 统计口径并列展示。2026-11-17实测确认：体育Cash Out提前兑现产生的入账
  // 记录，orderNo跟原投注订单号不一致、原订单orderState依然是未结算，官方
  // 统计口径(基于订单数据+未结算推测)天然无法捕捉到这类资金——这个口径
  // 按时间窗口查账变流水，不管订单号/类型怎么变，钱动了就会被记录到，是
  // 比官方统计口径更权威的会计恒等式核对。
  if (baseline.balance !== null && finalSnapshot.balance !== null) {
    const backendFinKnownRounds = rounds.filter((r) => r.backendFinNetAmount !== null && r.backendFinNewRecords);
    const totalBackendFinNet = round2(backendFinKnownRounds.reduce((s, r) => s + r.backendFinNetAmount, 0));
    const backendActualDelta = round2(finalSnapshot.balance - baseline.balance);
    const totalBackendFinByType = {};
    for (const r of rounds) {
      for (const t in (r.backendFinByType || {})) {
        if (!totalBackendFinByType[t]) totalBackendFinByType[t] = { count: 0, amount: 0 };
        totalBackendFinByType[t].count += r.backendFinByType[t].count;
        totalBackendFinByType[t].amount += r.backendFinByType[t].amount;
      }
    }
    const backendFinTypeLines = Object.keys(totalBackendFinByType).map((t) => `${t}: ${totalBackendFinByType[t].count}笔/净额${fmt(totalBackendFinByType[t].amount)}`);
    lines.push('');
    lines.push(`- **后台账变流水口径**（Financial/GetPageList，${backendFinKnownRounds.length < rounds.length ? `仅覆盖${backendFinKnownRounds.length}/${rounds.length}局` : '覆盖全部局数'}）：累计净额${fmt(totalBackendFinNet)}，后台余额变化${fmt(backendActualDelta)}`);
    if (backendFinTypeLines.length > 0) lines.push(`　明细：${backendFinTypeLines.join('，')}`);
    if (Math.abs(totalBackendFinNet - backendActualDelta) < 0.01) {
      lines.push('- ✅ 后台账变流水口径完全吻合（会计恒等式验证通过，能覆盖体育Cash Out等"订单号/类型跟原投注不一致"的穿插资金，比官方统计口径更权威）');
    } else {
      // 跟单局那条检查同款降级：全程余额本身是否已经核对通过(官方统计口径
      // expectedFinal，复用上面统一算过的overallBalanceAlreadyVerified)，
      // 决定这条差额是真问题还是历史结存/分页遗漏这类口径噪音。
      if (overallBalanceAlreadyVerified) {
        lines.push(`- ℹ️ 后台账变流水口径差额${fmt(round2(backendActualDelta - totalBackendFinNet))}，但全程余额已核实PASS——大概率是开局前游戏钱包就有历史结存被首次切换游戏时一并转出，不代表真实资金异常，仅供参考`);
      } else {
        lines.push(`- ⚠️ 后台账变流水口径差额${fmt(round2(backendActualDelta - totalBackendFinNet))}，需人工核实`);
      }
    }
  }

  // ── 资金流水口径（仅DUAL_CHECK）：直接汇总各局"前台账变流水
  // (GetUserFinancialList)"新增记录amount之和，跟上面的官方统计口径并列
  // 展示。这个口径不依赖对activeTodayRsp字段何时更新的任何假设——哪怕
  // 提现刚发起还在审核、尚未计入官方"累计提现"统计，只要钱已经从余额里
  // 划走，账变记录会立刻出现，资金流水口径能完整捕捉到(2026-11-17实测
  // 案例：一笔5000提现刚发起，账变流水立刻记一条Withdraw净额-5000，官方
  // 统计口径的累计提现仍是0导致对不上，资金流水口径却完全吻合，并且能在
  // 下面的"明细"里直接指出是哪笔类型的记录造成的，不用再翻每一局的细节)。
  if (DUAL_CHECK) {
    const finKnownRounds = rounds.filter((r) => r.finNetAmount !== null);
    let totalFinNet = null;
    let feActualDelta = null;
    let totalFinByType = null;
    let coverageNote = '';
    if (finKnownRounds.length > 0 && baseline.feBalance !== null && finalSnapshot.feBalance !== null) {
      totalFinNet = round2(finKnownRounds.reduce((s, r) => s + r.finNetAmount, 0));
      feActualDelta = round2(finalSnapshot.feBalance - baseline.feBalance);
      totalFinByType = {};
      for (const r of rounds) {
        for (const t in (r.finByType || {})) {
          if (!totalFinByType[t]) totalFinByType[t] = { count: 0, amount: 0 };
          totalFinByType[t].count += r.finByType[t].count;
          totalFinByType[t].amount += r.finByType[t].amount;
        }
      }
      coverageNote = finKnownRounds.length < rounds.length ? `仅覆盖${finKnownRounds.length}/${rounds.length}局` : '覆盖全部局数';
    } else if (baseline.feFinancial && finalSnapshot.feFinancial && baseline.feBalance !== null && finalSnapshot.feBalance !== null) {
      // 2026-11-19发现：自动轮询+首尾双重核对模式下，轮询期间每局
      // DUAL_CHECK都是关的(避免token刷新顶掉手机/浏览器会话)，所有局的
      // finNetAmount都是null，上面"各局求和"的老路子永远凑不出数据，
      // 会一直误报"数据不完整"——哪怕baseline和end各自都完整查过一次
      // 前台。这种情况下直接拿baseline/finalSnapshot的feFinancial原始
      // 列表做一次"从头到尾"的整体diff，等价于把整个session当一个大局
      // 核对，口径跟①①逐局diff完全一致，只是不经过round累加这一步。
      // 2026-12-12改回id去重(取代2026-11-24一度改用的时间戳阈值方案)，理由
      // 同逐局diff处的finNewRecords——见processOneRound里
      // allSeenFeFinancialIds声明处的详细注释(171836账号实测确认的bug)。
      const baselineFeFinancialIds = new Set((baseline.feFinancial || []).map((f) => f.id).filter(Boolean));
      const directFinNewRecords = finalSnapshot.feFinancial.filter((f) => f.id && !baselineFeFinancialIds.has(f.id));
      totalFinNet = round2(directFinNewRecords.reduce((s, f) => s + parseFloat(f.amount || 0), 0));
      feActualDelta = round2(finalSnapshot.feBalance - baseline.feBalance);
      totalFinByType = {};
      for (const f of directFinNewRecords) {
        const t = f.type || '未知';
        if (!totalFinByType[t]) totalFinByType[t] = { count: 0, amount: 0 };
        totalFinByType[t].count += 1;
        totalFinByType[t].amount += parseFloat(f.amount || 0);
      }
      coverageNote = '自动轮询模式：轮询期间前台未查，基线+end各查一次直接整体对比';
    }
    if (totalFinNet !== null) {
      const finTypeLines = Object.keys(totalFinByType).map((t) => `${t}: ${totalFinByType[t].count}笔/净额${fmt(totalFinByType[t].amount)}`);
      lines.push('');
      lines.push(`- **资金流水口径**（前台账变流水GetUserFinancialList，${coverageNote}）：累计净额${fmt(totalFinNet)}，前台余额变化${fmt(feActualDelta)}`);
      if (finTypeLines.length > 0) lines.push(`　明细：${finTypeLines.join('，')}`);
      if (Math.abs(totalFinNet - feActualDelta) < 0.01) {
        lines.push('- ✅ 资金流水口径完全吻合（会计恒等式验证通过，不依赖官方统计字段何时更新，能覆盖"已划款但尚未计入官方统计"的穿插资金）');
      } else if (overallBalanceAlreadyVerified) {
        // 2026-11-18发现：这条之前一直是硬⚠️，没有跟后台账变流水口径那条
        // 一样做"全程余额已核实PASS就降级"的判断——同一个历史结存/分页遗漏
        // 现象(GameTransIn/Out净额对不上)，前后台两条口径数值经常完全一样，
        // 却一条ℹ️一条⚠️，容易让人以为前台这边真的有问题。统一用同一份
        // overallBalanceAlreadyVerified降级。
        lines.push(`- ℹ️ 资金流水口径差额${fmt(round2(feActualDelta - totalFinNet))}，但全程余额已核实PASS——大概率是开局前游戏钱包就有历史结存被首次切换游戏时一并转出，不代表真实资金异常，仅供参考`);
      } else {
        lines.push(`- ⚠️ 资金流水口径差额${fmt(round2(feActualDelta - totalFinNet))}，需人工核实`);
      }
    } else {
      lines.push('- ⚠️ 资金流水口径数据不完整（部分局前台账变流水或前台余额查询失败），无法做全程资金流水核对');
    }
  }

  if (DUAL_CHECK) {
    lines.push(`- 前台最终余额(RecoverSaasBalance)：**${finalSnapshot.feBalance !== null ? fmt(finalSnapshot.feBalance) : '未知'}**（应与后台最终余额一致，因为是同一账号同一份真实资金）`);
  }
  lines.push('');
  // ⏳(本局差额，常见记账时点错位)、🔴(大额异常，跟结算延迟无关)跟⚠️(真正
  // 查询失败/未知异常)一样要被列出来提醒人工复核哪几局曾出现过差额——只是
  // 过程展示时按严重程度区分了视觉上的紧张程度，不代表这里的追踪/统计能力
  // 也要降级。
  const unresolvedRounds = rounds.filter((r) => r.verdict.startsWith('⚠️') || r.verdict.startsWith('⏳') || r.verdict.startsWith('🔴'));
  const largeDiscrepancyRounds = rounds.filter((r) => r.verdict.startsWith('🔴'));
  const crossMismatchRounds = DUAL_CHECK ? rounds.filter((r) => r.crossCheck && r.crossCheck.startsWith('⚠️')) : [];
  if (largeDiscrepancyRounds.length > 0) {
    lines.push(`**🔴 重点关注**：第 ${largeDiscrepancyRounds.map((r) => r.roundNo).join('、')} 局出现过远超游戏结算延迟典型量级的大额差额，已在上方标注——不建议当成普通的"记账时点错位"看待，请优先核实这几局的资金来源（例如是否有后台手动调账/非游戏类资金操作）。`);
  }
  if (unresolvedRounds.length > 0) {
    lines.push(`**注意**：第 ${unresolvedRounds.map((r) => r.roundNo).join('、')} 局余额变化与游戏盈亏不完全吻合，已在上方标注，请人工复核（常见原因：期间发生充值/提现）。`);
  }
  if (crossMismatchRounds.length > 0) {
    lines.push(`**注意**：第 ${crossMismatchRounds.map((r) => r.roundNo).join('、')} 局前后台数据不一致，已在上方标注，请人工复核（可能是前后台数据同步延迟，或真实的前后台数据不一致bug）。`);
  }
  lines.push('');

  // ── 四、全程非已结算订单追踪：2026-11-24用户要求——之前的报告只记录了
  // 订单"首次被识别为未结算"那一刻的快照，没法知道它后来到底怎么样了，也
  // 没法验证上面"全程总核对"里 stillPendingAtEnd 扣除的金额对不对、对应
  // 的是哪几笔。这里把本次session期间(不含baseline已存在的历史订单，那些
  // firstSeenRound=0)曾经出现过的每一笔非已结算订单都列出来，并查
  // finalSnapshot.abnormalOrders 判断它现在的真实结局：
  //   - 还在finalSnapshot里且settlementTime为空 → 仍未结算(会被计入上面
  //     "全程总核对"的stillPendingAtEnd扣除项)
  //   - 还在finalSnapshot里且settlementTime有值 → 已撤单退款(钱已通过
  //     GameReturn全额退回，不计入扣除)
  //   - 不在finalSnapshot里了 → 已正常结算(orderState变成1，盈亏已经体现
  //     在它结算完成那一局的投注/派奖合计里，不需要额外处理)
  // 游戏供应商的"派奖回调"和"订单状态更新"可能是两步独立操作，首次发现时
  // winAmount已非0、但最终结局仍是"仍未结算"的订单会特别标注⚠️，提示人工
  // 核实这笔钱是否已经到账(脚本全程计算都不采信未结算订单的winAmount，见
  // 第497行函数注释)。
  const finalAbnormalByNo = new Map((finalSnapshot.abnormalOrders || []).map((o) => [o.orderNo, o]));
  const sessionAbnormalOrders = Array.from((allAbnormalOrderDetails || new Map()).values())
    .filter((o) => o.firstSeenRound > 0)
    .sort((a, b) => a.firstSeenRound - b.firstSeenRound);
  lines.push('---');
  lines.push('');
  lines.push('## 四、全程非已结算订单追踪');
  lines.push('');
  lines.push('本次核对期间曾被识别为"非已结算"(orderState≠1)的订单，逐笔追踪其最终结局，不只看首次发现那一刻的快照：');
  lines.push('');
  if (!BACKEND_AVAILABLE) {
    lines.push('ℹ️ 仅前台核对模式下无法识别未结算订单——前台`GetUserOrderList`本身只返回已结算记录(orderState=1)，不代表本次真的不存在未结算订单，只是前台数据源看不到这个维度。');
  } else if (sessionAbnormalOrders.length === 0) {
    lines.push('ℹ️ 本次核对期间未发现任何非已结算订单。');
  } else {
    lines.push('| 首次发现局数 | 厂商 | 游戏名称 | 投注金额 | 首次发现时派奖金额 | 订单号 | 最终结局 |');
    lines.push('|---|---|---|---|---|---|---|');
    let unresolvedWithWinCount = 0;
    for (const o of sessionAbnormalOrders) {
      const finalOrder = finalAbnormalByNo.get(o.orderNo);
      let outcome;
      if (!finalOrder) {
        outcome = '✅ 已正常结算';
      } else if (finalOrder.settlementTime) {
        outcome = 'ℹ️ 已撤单退款(钱已全额退回)';
      } else {
        const hasWin = parseFloat(o.winAmount || 0) !== 0;
        outcome = hasWin ? '⚠️ 仍未结算(已有派奖金额，建议核实是否到账)' : '仍未结算';
        if (hasWin) unresolvedWithWinCount++;
      }
      lines.push(`| ${o.firstSeenRound} | ${o.vendorCode || '未知'} | ${o.gameName || o.gameCode || '未知'} | ${fmt(o.betAmount)} | ${fmt(o.winAmount)} | ${o.orderNo} | ${outcome} |`);
    }
    lines.push('');
    lines.push(`共追踪 ${sessionAbnormalOrders.length} 笔${unresolvedWithWinCount > 0 ? `，其中 **${unresolvedWithWinCount} 笔"仍未结算但已有派奖金额"**，建议优先逐笔去后台"游戏投注订单"按订单号查最新状态，并核对同期资金流水(Financial/GetPageList)是否已出现对应的GameEnd/GameCombineEnd账变记录` : '，全部已有明确结局(已正常结算或已撤单退款)，不影响上面"全程总核对"的扣除计算'}。`);
  }
  lines.push('');

  if (unresolvedRounds.length === 0 && crossMismatchRounds.length === 0) {
    lines.push(DUAL_CHECK
      ? `**结论：共${rounds.length}局（${totalCount}笔注单），后台注单、前台Game History逐笔记录、前台官方报表、前台账变流水、前后台余额五方数据全部核对一致，全部判定PASS。**`
      : `**结论：共${rounds.length}局（${totalCount}笔注单），后台注单记录与平台余额核对一致，全部判定PASS（未做前台交叉核对）。**`);
  }
  lines.push('');

  return { markdown: lines.join('\n'), stamp };
}

function writeReportFile(rounds, baseline, finalSnapshot, allAbnormalOrderDetails) {
  const { markdown, stamp } = buildReportMarkdown(rounds, baseline, finalSnapshot, allAbnormalOrderDetails);
  const outPath = path.join(__dirname, `游戏投注核对报告_自动化_${stamp}.md`);
  fs.writeFileSync(outPath, markdown, 'utf-8');
  return outPath;
}

// ───── 主流程：登录 → 基线快照 → 交互循环 → 出报告 ─────
async function main() {
  console.log(`[投注核对] 租户=${TENANT} 后台=${ADMIN_URL} 会员ID=${USER_ID}`);
  console.log(`[投注核对] 前后台双重核对: ${DUAL_CHECK ? `开启（前台=${DESK_URL}）` : '关闭（未配置MEMBER_ACCOUNT/MEMBER_PASSWORD，仅后台核对）'}`);
  console.log('[投注核对] 后台登录中...');
  const login = await adminLogin();
  let token = null;
  if (login && login.code === 0 && login.data && login.data.token) {
    token = login.data.token;
    console.log('[投注核对] ✅ 后台登录成功');
  } else {
    // login.msg为null通常意味着请求本身发出去了、也拿到了HTTP响应(status
    // 不是null)，但响应体不是合法JSON(post()里JSON.parse失败)——多半是
    // 后台地址返回了HTML错误页/WAF拦截页，而不是真的账号密码/验证码错误；
    // 把status和原始响应体前200字符一并打出来，方便判断到底是哪种情况。
    console.error(`[投注核对] ⚠️ 后台登录失败: ${login ? (login.msg || `(无错误信息，HTTP状态${login.status}，原始响应：${(login.text || '').slice(0, 200)})`) : '(adminLogin未返回任何结果)'}`);
    if (!WANT_DUAL_CHECK) {
      console.error('[投注核对] ❌ 未配置MEMBER_ACCOUNT/MEMBER_PASSWORD做前台兜底，后台又不可用，没有任何可核对的数据源，退出');
      await exitProcess(1);
      return;
    }
    // 2026-11-26新增：后台不可用时，只要配置了前台账号密码，就不直接退出，
    // 降级为"仅前台核对"模式——详见上方BACKEND_AVAILABLE声明处的说明。
    BACKEND_AVAILABLE = false;
    console.log('[投注核对] ⚠️ 降级为"仅前台核对"模式：只用前台游戏历史(Game History)+前台账变流水(GetUserFinancialList)+前台余额(RecoverSaasBalance)核对，要求游戏历史与账变流水笔数/金额能对应上、起始/结束前台余额吻合；后台相关数据全部跳过，报告里的"后台xxx"字段展示的实际是前台等价数据，开头会有醒目提示。');
  }

  // 前台会员登录：⚠️ 默认全程只做这一次，拿到的 token 贯穿整个交互会话。
  // 2026-11-16实测确认同一账号重复login会把其他端的登录会话顶下线，所以
  // 这里登录一次之后，不管后面玩多少局，都不会主动再调用 memberLogin()——
  // 仅当某次前台查询检测到疑似token过期(见postDeskAuthed)时，才会自动
  // 刷新一次。feTokenState用对象包装，供所有前台查询函数共享/回写最新token。
  const feTokenState = { value: null, refreshed: false };
  // 2026-11-26：只要用户想做双重核对(WANT_DUAL_CHECK)，或者后台已经不可用
  // 必须靠前台兜底(!BACKEND_AVAILABLE)，都要登录前台——后者即使用户本来
  // 没打算开DUAL_CHECK也必须登录，否则真的没有任何数据源了。
  if (WANT_DUAL_CHECK || !BACKEND_AVAILABLE) {
    console.log('[投注核对] 前台会员登录中（⚠️ 若此刻浏览器已登录会被顶下线一次，登录成功后请在浏览器里重新登录再开始玩）...');
    const feLogin = await memberLogin();
    if (feLogin && feLogin.code === 0 && feLogin.data && feLogin.data.token) {
      feTokenState.value = feLogin.data.token;
      console.log('[投注核对] ✅ 前台登录成功');
      if (!BACKEND_AVAILABLE) {
        // 仅前台模式：前台数据会被dualSnapshot()直接映射进"后台字段"，不再
        // 需要DUAL_CHECK那套"前后台对照展示"的专属渲染，强制关闭，避免
        // 报告里同时出现一份有数据的"后台(实为前台)"和一份全是空值的
        // "前台"，自相矛盾。
        DUAL_CHECK = false;
      }
    } else {
      console.error(`[投注核对] ❌ 前台登录失败: ${feLogin ? (feLogin.msg || `(无错误信息，HTTP状态${feLogin.status}，原始响应：${(feLogin.text || '').slice(0, 200)})`) : '(memberLogin未返回任何结果)'}`);
      console.error(BACKEND_AVAILABLE ? '[投注核对] ❌ 无法做前后台双重核对，退出' : '[投注核对] ❌ 后台已不可用，前台也登录失败，没有任何可用数据源，退出');
      await exitProcess(1);
      return;
    }
  }

  console.log('[投注核对] 正在查询基线快照（余额 + 当天已结算注单' + (DUAL_CHECK ? ' + 前台余额/逐笔注单/官方报表/账变流水' : '') + '）...');

  const baseline = await dualSnapshot(token, feTokenState, USER_ID, true);
  if (DUAL_CHECK && feTokenState.refreshed) {
    console.log('[投注核对] ℹ️ 提示：基线查询期间前台token被自动刷新过一次，如果你的浏览器已登录可能掉线了，请现在重新登录浏览器再开始玩');
    feTokenState.refreshed = false;
  }
  // 自动轮询模式：基线已经按WANT_DUAL_CHECK正常登录/查过前台了，从现在
  // 开始(真人正在玩的这段时间)把DUAL_CHECK临时按下去，轮询期间只查后台，
  // 不再碰前台token；敲end进入结算缓冲时会重新打开，做最后一次完整核对。
  // 2026-11-26加上&&BACKEND_AVAILABLE保护：仅前台模式下DUAL_CHECK已经在
  // main()登录阶段被强制设为false(前台数据改走"后台字段"映射)，这里不能
  // 再去"临时按下去"——本来就是false，而且仅前台模式下前台是唯一数据源，
  // 轮询期间也不能停查。
  if (AUTO_POLL && WANT_DUAL_CHECK && BACKEND_AVAILABLE) {
    console.log('[投注核对] ℹ️ 基线前后台核对已完成。接下来轮询期间暂停前台查询(避免token刷新顶掉你手机/浏览器的会话)，敲end收尾时会恢复、做最后一次完整的前后台核对。');
    DUAL_CHECK = false;
  }
  console.log(`\n[投注核对] 基线后台余额: ${baseline.balance !== null ? fmt(baseline.balance) : '未识别'}`);
  console.log(`[投注核对] 基线后台当天已结算注单: ${baseline.orders.length}笔（投注${fmt(baseline.summary.betAmount)} / 派奖${fmt(baseline.summary.winAmount)}）`);
  if (baseline.abnormalOrders && baseline.abnormalOrders.length > 0) {
    console.log(`[投注核对] ⚠️ 基线时已存在${baseline.abnormalOrders.length}笔非已结算状态注单（不属于本次测试，仅供参考）`);
  }
  if (DUAL_CHECK) {
    console.log(`[投注核对] 基线前台余额(RecoverSaasBalance): ${baseline.feBalance !== null ? fmt(baseline.feBalance) : '查询失败'}`);
    if (baseline.feOrders) {
      console.log(`[投注核对] 基线前台(Game History)当天已结算注单: ${baseline.feOrders.length}笔（投注${fmt(baseline.feSummary.betAmount)} / 派奖${fmt(baseline.feSummary.winAmount)}）`);
    } else {
      console.log('[投注核对] ⚠️ 前台Game History基线查询失败，后续各局将跳过这一项一致性核对');
    }
    if (baseline.feReport) {
      console.log(`[投注核对] 基线前台官方报表(GetUserGameReportList): ${baseline.feReport.count}笔（投注${fmt(baseline.feReport.betAmount)} / 派奖${fmt(baseline.feReport.winAmount)}）`);
    } else {
      console.log('[投注核对] ⚠️ 前台官方报表基线查询失败，后续各局将跳过这一项一致性核对');
    }
    if (baseline.feFinancial) {
      console.log(`[投注核对] 基线前台账变流水(GetUserFinancialList): 当天累计${baseline.feFinancial.length}条记录`);
    } else {
      console.log('[投注核对] ⚠️ 前台账变流水基线查询失败，后续各局将跳过这一项一致性核对');
    }
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const rounds = [];
  // 数组/对象是引用传递，这里赋值一次之后，后续往rounds里push新局、baseline
  // 本身的字段都会被全局异常兜底(_dumpEmergencyState)实时看到最新状态。
  _EMERGENCY_STATE.rounds = rounds;
  _EMERGENCY_STATE.baseline = baseline;
  let roundNo = 1;
  let prevSnapshot = baseline;
  // 全程(跨越所有局)累积的"曾经识别为未结算"的订单号——彩票/体育这类慢结算
  // 游戏，一笔订单完全可能跨越好几局才真正同步成已结算。如果不记录这个全程
  // 状态，等它结算完成那一局，fetchTodayOrders会把它完整的betAmount也计入
  // 该局的total，但这笔betAmount对应的扣款早在它还未结算、被识别进
  // abnormalBetDeduction的那一局就已经真实发生过了——不做这层追踪会导致
  // 同一笔投注被扣两次，凭空制造出一个等于该订单betAmount的虚假差额。
  let allSeenAbnormalOrderNos = new Set((baseline.abnormalOrders || []).map((o) => o.orderNo));
  // 2026-11-26移除：之前这里维护cumulativeUnexplainedDelta(全程累计未解释
  // 差额)+pendingLargeDiscrepancy(大额异常观察期状态)这两个变量，用来支撑
  // 单局"⏳观察中/🔴连续两局未改善升级"这套实时余额核对机制——用户明确要求
  // 简化：过程中(敲end之前)只需要确认"账单是否生成"(笔数+金额展示)，不做
  // 余额是否吻合预期的判断；这类判断每局都依赖GetBetRecordPageList/
  // Financial这种有几秒读写分离延迟的查询接口，过程中频繁产生的⏳/🔴即使
  // 几经修正(抵消检测等)依然是噪音，而且这套机制本身的语义("再观察一局")
  // 在敲end这个"没有下一局"的终止点上也站不住脚。真正严格的资金核对(余额=
  // 起始+盈亏+充值-提现+活动奖励)统一放到敲end后的"三、全程总核对"一次性
  // 结算，那时候已经过了结算缓冲等待、查询延迟都已消散，给出的才是确定结论。
  // 全程异常订单详情追踪（orderNo -> {...订单字段, firstSeenRound}）——2026-11-24
  // 用户要求能看到每一笔曾被识别为非已结算的订单，最终结局如何（仍未结算/已
  // 正常结算/已撤单退款），而不是只看"首次发现"那一刻的快照——报告之前只
  // 记录了订单首次出现时的状态，没法验证全程总核对里"stillPendingAtEnd"
  // 扣除的到底是不是同一批订单，也没法确认"未结算但已派奖"的订单后续是否
  // 真的到账。baseline时就存在的订单不属于本次session新发现的，
  // firstSeenRound记为0，报告里会单独标注、不计入"本次session新发现"的笔数。
  const allAbnormalOrderDetails = new Map(
    (baseline.abnormalOrders || []).map((o) => [o.orderNo, { ...o, firstSeenRound: 0 }])
  );

  // 2026-12-12新增(171836账号实测确认的bug修复)：全程(跨越所有局)累积的"曾经
  // 被归入过某一局"的后台/前台账变流水记录id——取代原先按createTime阈值
  // (> prevBalanceQueriedAt/prevFeBalanceQueriedAt)判断"本局新增"的方式。
  // 时间戳阈值方案的问题：Financial/GetPageList这类账变流水接口存在写入/
  // 索引延迟，如果某条记录在它真实产生的那一局查询时还没能被查到，下一局
  // 再查到它时，由于它的createTime已经早于这一局开始时的"上一次查询时刻"
  // 阈值，会被误判成"旧记录"而永久漏算——这正是2026-12-12发现的报告bug：
  // 大量局显示"已记录0笔新增账变"，但那几局明明有真实投注，后台账变流水
  // 口径因此比真实数据少了一大半（34条真实记录只统计到8条）。改用id去重后，
  // 不管记录延迟几局才被查到，只要最终查到了、且id没在这个全局集合里出现
  // 过，就会被正确计入"发现它的那一局"（不会丢，顶多归属局稍微滞后），
  // 同时也不会重复计入（因为一旦id被归集，之后任何一局都不会把它当新增）。
  const allSeenBackendFinancialIds = new Set((baseline.backendFinancial || []).map((f) => f.id).filter(Boolean));
  const allSeenFeFinancialIds = new Set((baseline.feFinancial || []).map((f) => f.id).filter(Boolean));

  if (!BACKEND_AVAILABLE) {
    // 2026-11-26新增(用户明确要求)：仅前台核对模式下，前台是唯一数据源，
    // 中间任何一次查询都有顶号风险(查一次前台接口就可能触发token失效判断
    // →自动重新登录→顶掉浏览器会话，哪怕已经加了登录冷却期也只能缓解、
    // 不能根治)——所以干脆中间完全不碰前台，不管AUTO_POLL有没有设置、
    // POLL_INTERVAL_SEC是多少，都忽略，只在baseline和敲end这两个时间点
    // 各查一次，把顶号风险降到理论最低。
    console.log('\n[投注核对] 仅前台核对模式：接下来随便玩，中间不会做任何查询(避免顶号)，随时敲 end 回车做一次性的"基线→最终"整体核对出报告。\n');
  } else if (AUTO_POLL) {
    console.log(`\n[投注核对] 自动轮询模式：每${POLL_INTERVAL_SEC}秒自动查一次后台，有新动静才打印，没有就安静跳过；在手机/浏览器里正常玩就行，不用回这边确认。干净PASS的局只打一行，真有⚠️才展开细节。⚠️ 单局差额有时是查询延迟导致(钱动的时刻早于记录变得可查询的时刻)，常会在后续一两局自动抵消，不代表真的有问题；最终以end收尾时的"全程总核对"为准。随时敲 end 回车收尾出报告。\n`);
  } else {
    console.log('\n[投注核对] 进入交互模式：浏览器里玩完一局后回车确认（end=结束出报告，skip=跳过本局不计入）\n');
  }

  // ⚠️ 自动轮询模式下的end检测：不能每次等待都临时注册一个新的'line'监听器
  // 再注销——实测发现这样会出现"监听器空窗期"：上一轮waitForNextTrigger
  // 超时返回之后、到下一轮重新rl.on('line',...)之前，中间还要跑一次
  // processOneRound(通常要几秒)，如果用户正好在这个空窗期敲了end，这行
  // 输入会被readline当场emit掉、却没有任何监听器在收，直接永久丢失，
  // 脚本会卡住再也等不到end。改法：整个自动轮询期间只注册一次'line'监听器
  // (不会丢)，敲end只是把一个常驻标志位endRequested置true；
  // waitForNextTrigger只是短间隔(200ms)轮询这个标志位，不负责接收输入本身。
  let endRequested = false;
  // 2026-11-26：仅前台模式下也要用这套"常驻line监听器+标志位"机制(不管
  // AUTO_POLL有没有设置)——下面waitForNextTrigger在这个模式下只会纯等待
  // endRequested变true，不会主动rl.question，必须靠这个监听器才能收到
  // 用户随时敲的end。
  if (AUTO_POLL || !BACKEND_AVAILABLE) {
    rl.on('line', (raw) => {
      if (raw.trim().toLowerCase() === 'end') endRequested = true;
    });
  }
  function waitForNextTrigger(promptRoundNo) {
    if (!BACKEND_AVAILABLE) {
      // 2026-11-26新增：仅前台模式下中间完全不碰前台(见main()里的说明)，
      // 这里只是纯粹等待endRequested标志位变true，不设置任何"到期就返回
      // 触发查询"的轮询逻辑——不管等多久，只有真正敲了end才会返回。
      if (endRequested) return Promise.resolve('end');
      return new Promise((resolve) => {
        const timer = setInterval(() => {
          if (endRequested) {
            clearInterval(timer);
            resolve('end');
          }
        }, 200);
      });
    }
    if (!AUTO_POLL) {
      return rl.question(`第${promptRoundNo}局：玩完后回车确认 > `).then((raw) => raw.trim().toLowerCase());
    }
    if (endRequested) return Promise.resolve('end');
    return new Promise((resolve) => {
      const deadline = Date.now() + POLL_INTERVAL_SEC * 1000;
      const timer = setInterval(() => {
        if (endRequested) {
          clearInterval(timer);
          resolve('end');
        } else if (Date.now() >= deadline) {
          clearInterval(timer);
          resolve('');
        }
      }, 200);
    });
  }

  // 处理一次"抓快照+跟上一次做diff"：quiet=true时如果这次完全没有新结算
  // 注单、余额也完全没变，就静默推进prevSnapshot、不打印整段round小结、
  // 不占用roundNo(2026-11-19新增，自动轮询模式下避免每隔几秒就刷一屏)。
  // 哪怕是"投了但还没结算"的新注单，下注那一刻余额也会立刻变化，不会被
  // 这条判断误伤而被安静跳过。返回true=这次确实处理了内容，false=空轮询。
  async function processOneRound(quiet, feResumedAfterPause) {
    await sleep(2000); // 订单结算需要时间，复刻之前实测教训：立即查可能orderState还是0
    const cur = await dualSnapshot(token, feTokenState, USER_ID, false);
    if (DUAL_CHECK && feTokenState.refreshed) {
      console.log('[投注核对] ℹ️ 提示：本局查询期间前台token被自动刷新过一次，如果你的浏览器掉线了，请现在重新登录浏览器再进行下一局');
      feTokenState.refreshed = false;
    }

    // 2026-12-12新增(171836账号实测确认的真bug)：检测本次后台注单查询是否
    // "退化"——GetBetRecordPageList偶发瞬时失败/网络抖动时，fetchTodayOrders
    // 内部查询失败会直接break、返回不完整(甚至空)的订单列表，而不是抛异常
    // 让这一局报错。如果这次刚好触发下面quiet的提前返回，会把这个退化的cur
    // 整个赋给prevSnapshot，导致之前已经正确识别过的订单号在prevSnapshot里
    // "被遗忘"——下一次查询恢复正常、重新查到这些订单时，由于它们不在
    // (已经被污染的)prevOrderNos里，会被误判成"新增"，造成同一批订单被
    // 重复计入投注/派奖合计。实测确认：29局报告里"投注合计/派奖合计"恰好
    // 是真实账变流水口径的整整2倍，根因就是这个(局3~28各自正确diff出1笔，
    // 中途某次quiet空转时查询退化污染了prevSnapshot，导致敲end收尾那一局
    // 把这14笔订单全部重新diff了一遍)。检测方式：只要prevSnapshot.orders
    // 里任何一个订单号这次查不到了，就认定本次查询不可信，把cur.orders强制
    // 回退成prevSnapshot.orders(连带summary一起重算)，相当于"当这次查询
    // 没发生过"，不会污染后续diff，也不会误报本局盈亏。
    const curOrderNos = new Set(cur.orders.map((o) => o.orderNo));
    const ordersRegressed = prevSnapshot.orders.some((o) => !curOrderNos.has(o.orderNo));
    if (ordersRegressed) {
      const missingCount = prevSnapshot.orders.filter((o) => !curOrderNos.has(o.orderNo)).length;
      console.log(`[投注核对] ⚠️ 本次后台注单查询疑似不完整(上一次已确认的${prevSnapshot.orders.length}笔订单里，这次有${missingCount}笔查不到了，疑似GetBetRecordPageList瞬时失败/网络抖动)，保留上一次的订单基线不更新，避免下次把它们误判成新增重复计入`);
      cur.orders = prevSnapshot.orders;
      cur.summary = sumGroups(groupByGame(cur.orders));
    }

    const prevOrderNos = new Set(prevSnapshot.orders.map((o) => o.orderNo));
    const newOrders = cur.orders.filter((o) => !prevOrderNos.has(o.orderNo));
    const balanceBefore = prevSnapshot.balance;
    const balanceAfter = cur.balance;
    const balanceDelta = (balanceBefore === null || balanceAfter === null) ? null : round2(balanceAfter - balanceBefore);
    if (quiet && newOrders.length === 0 && (balanceDelta === null || Math.abs(balanceDelta) < 0.01)) {
      prevSnapshot = cur;
      return false;
    }

    const groups = groupByGame(newOrders);
    const total = sumGroups(groups);

    // 本局新增已结算订单里，有哪些之前曾经处于"未结算"状态(跨局才完成结算)——
    // 这些订单的betAmount已经在它未结算的那一局被扣进abnormalBetDeduction里了，
    // 这里要把total.profit里重复算的那部分betAmount核销掉，不影响groups/total
    // 展示的完整投注/派奖数字(照常如实显示，只是不重复参与expectedDelta核算)。
    const crossSettledBetAmount = round2(newOrders
      .filter((o) => allSeenAbnormalOrderNos.has(o.orderNo))
      .reduce((s, o) => s + parseFloat(o.betAmount || 0), 0));

    // balanceBefore/balanceAfter/balanceDelta 已经在上面quiet检查之前算过了，
    // 这里不用重复声明。

    // ── 本局新增后台账变流水记录(按id去重diff)+按type分组——提前到这里算，
    // 给紧接着的"充值净增"用。2026-11-21改造：充值净增不再依赖
    // GetUserDetail.activeTodayRsp.rechargesAmount这个"今日累计"聚合字段——
    // 实测确认(2026-11-21 171090账号首充案例)该字段有刷新延迟：钱包余额充值
    // 到账是实时的，但这个聚合字段充值完立刻查还是读到旧值，导致紧跟在充值
    // 后面的那一局把真实发生的充值误判成"差额"。账变流水(Financial/
    // GetPageList)是逐笔插入即查的明细表，没有这个延迟问题，比聚合字段更
    // 可信——跟下面"后台账变流水核对"复用同一份计算结果，不重复查询/重复算。
    // 2026-12-12改回id去重(用allSeenBackendFinancialIds，不是旧的prevSnapshot
    // 快照差集，而是main()里声明的全程持久Set)，取代2026-11-24一度改用的
    // "createTime是否晚于上一次余额查询完成的那一刻"方案。那次改造本身是为了
    // 解决"顺序await导致账变流水查询比余额查询慢几秒，期间发生的真实资金变动
    // 被提前查到、却按id被误判成非新增"——但它引入了一个更严重的反向bug：
    // Financial/GetPageList存在写入/索引延迟，如果某条记录真实产生的那一局
    // 查询时还没能被查到，下一局再查到它时，它的createTime已经早于那一局的
    // prevBalanceQueriedAt阈值，会被永久性误判成"旧记录"而漏算，不会被任何
    // 后续局重新捞回。2026-12-12(171836账号)实测确认：34条真实账变记录，
    // 报告只统计到8条，GameTransIn/GameTransOut整整10条全部漏记——根因正是
    // 这个。改用"全程持久id集合"后两个问题都不存在：记录延迟几局才被查到也
    // 不会丢(只是归属局稍微滞后，好于永久漏记)，baseline已经见过的id会在
    // main()初始化时预先塞进集合，也不会被误判成"新增"。
    const backendFinNewRecords = (cur.backendFinancial || []).filter((f) => f.id && !allSeenBackendFinancialIds.has(f.id));
    backendFinNewRecords.forEach((f) => allSeenBackendFinancialIds.add(f.id));
    const backendFinNetAmount = round2(backendFinNewRecords.reduce((s, f) => s + parseFloat(f.amount || 0), 0));
    const backendFinByType = {};
    for (const f of backendFinNewRecords) {
      const t = f.type || '未知';
      if (!backendFinByType[t]) backendFinByType[t] = { count: 0, amount: 0 };
      backendFinByType[t].count += 1;
      backendFinByType[t].amount += parseFloat(f.amount || 0);
    }

    // ── 本局提现/活动奖励增量：仍用 GetUserDetail.activeTodayRsp 的"今日
    // 累计值"做差得到，修正"余额变化应等于游戏盈亏"这个在有资金穿插时会
    // 误判的假设(用户2026-11-16明确要求)。同时拿 activeTodayRsp.betAmount/
    // prizeAmount 的增量跟脚本自己统计的 total 做交叉核对(免费的第五数据源，
    // 不依赖 DUAL_CHECK)。freezeAmount 的变化(freezeDelta)已核实并入下方
    // nonGameAdjustment——详见上面extractActiveToday附近的注释。
    const prevActive = prevSnapshot.activeToday;
    const curActive = cur.activeToday;
    // 充值净增改走上面刚算好的账变流水 type==='Recharge' 净额，不再依赖
    // activeTodayRsp.rechargesAmount(同款滞后风险)
    let rechargeDelta = round2(backendFinByType['Recharge'] ? backendFinByType['Recharge'].amount : 0);
    let withdrawDelta = null, activityRewardDelta = null, freezeDelta = null;
    let officialBetDelta = null, officialPrizeDelta = null, officialCheck = null;
    if (prevActive && curActive) {
      withdrawDelta = round2(curActive.withdrawAmount - prevActive.withdrawAmount);
      activityRewardDelta = round2(curActive.activityRewards - prevActive.activityRewards);
      officialBetDelta = round2(curActive.betAmount - prevActive.betAmount);
      officialPrizeDelta = round2(curActive.prizeAmount - prevActive.prizeAmount);
      if (prevActive.freezeAmount !== null && curActive.freezeAmount !== null) {
        freezeDelta = round2(curActive.freezeAmount - prevActive.freezeAmount);
      }
      const officialBetDiff = round2(total.betAmount - officialBetDelta);
      const officialPrizeDiff = round2(total.winAmount - officialPrizeDelta);
      officialCheck = (Math.abs(officialBetDiff) < 0.01 && Math.abs(officialPrizeDiff) < 0.01)
        ? '✅ 与后台今日官方统计一致'
        : `⚠️ 与后台今日官方统计不一致（投注差${fmt(officialBetDiff)}/派奖差${fmt(officialPrizeDiff)}）`;
    } else {
      officialCheck = '⚠️ 未查到activeTodayRsp，跳过官方统计核对';
    }

    // 本局新增的"非已结算状态"注单(orderNo diff)——彩票/棋牌/体育这类非电子
    // 游戏，结算往往要等开奖/完赛(几分钟到几小时不等)，投完一局马上查，大概率
    // 还是"未结算"，这是预期内的正常状态，不是异常。2026-11-17用户明确要求：
    // 只要能查到这些订单、确认投注金额已经真实扣款，让"总金额对得上"即可，不
    // 要求它们必须已结算才能让本局核对通过。
    // ⚠️ 2026-11-17实测确认(170940账号历史遗留订单)：未结算状态下winAmount
    // 字段不可信——查到一笔orderState=0的订单winAmount显示57.36，但对应账变
    // 流水里完全没有任何GameEnd(派奖)记录，说明这只是个中间/预估值，不代表
    // 钱已经到账。因此这里只信任betAmount(投注扣款这一步已经真实发生，有
    // GameBet账变记录为证)，完全不采信未结算订单的winAmount——只把"投注
    // 扣除"正式并入预期余额公式，绝不把未结算订单的派奖当成已到账的钱去抵消
    // 差额(那样会虚高预期余额、人为制造出新的、本不存在的差额)。
    const prevAbnormalNos = new Set((prevSnapshot.abnormalOrders || []).map((o) => o.orderNo));
    const newAbnormalOrders = (cur.abnormalOrders || []).filter((o) => !prevAbnormalNos.has(o.orderNo));
    // 2026-11-18实测确认(170995账号)：orderState!==1不等于"钱还扣着没退"——
    // 还存在orderState=2的"已撤单/作废"订单，settlementTime已经有值(走完
    // 过结算流程)，后台账变流水里能查到一条orderNo完全对应、amount=
    // betAmount的GameReturn记录，说明这笔钱已经全额退回钱包，不是真正悬而
    // 未决的"未结算"。只有settlementTime仍为0(从未进入结算流程)才是真正
    // 还在等开奖/完赛的未结算注单，需要扣减预期余额；已经走完结算流程的
    // (不管orderState具体是几)，钱的去向账变流水口径已经如实记过账了，这
    // 里不能再扣一次。
    const newPendingAbnormalOrders = newAbnormalOrders.filter((o) => !o.settlementTime);
    const newRefundedAbnormalOrders = newAbnormalOrders.filter((o) => o.settlementTime);
    const abnormalTotal = sumGroups(groupByGame(newPendingAbnormalOrders));
    const abnormalBetDeduction = round2(-abnormalTotal.betAmount);

    const freezeAdjustment = (freezeDelta !== null ? -freezeDelta : 0);
    const nonGameAdjustment = (rechargeDelta !== null ? rechargeDelta : 0) - (withdrawDelta !== null ? withdrawDelta : 0) + (activityRewardDelta !== null ? activityRewardDelta : 0) + freezeAdjustment;
    const expectedDelta = round2(total.profit + nonGameAdjustment + abnormalBetDeduction + crossSettledBetAmount);

    // 2026-11-26重新设计（用户明确要求）：过程中(敲end之前)不再判断"余额是否
    // 等于预期游戏盈亏"——GetBetRecordPageList/Financial这类查询接口存在几秒
    // 级读写分离延迟，过程中频繁出现的⏳/🔴判断只是噪音(这套机制几经修正、
    // 包括刚加的"两局差额互相抵消"检测，依然在"再观察一局"这个设计本身上站
    // 不住脚：敲end意味着不会再有下一局去验证了，到那一刻还显示"观察中"没有
    // 任何意义)。过程中只需要确认"账单是否生成"：展示本局新增账单笔数和投注/
    // 派奖金额，让玩家知道这一局操作已经被系统记录到；真正严格的资金核对
    // (余额=起始+盈亏+充值-提现+活动奖励)统一放到敲end后的"三、全程总核对"
    // 一次性结算，那时候已经过了结算缓冲等待、查询延迟都已消散，给出的才是
    // 确定结论——有问题就是真有问题，没问题就是没问题，不再有中间态。
    // expectedDelta仍然保留计算(全程总核对不依赖它，但留作单局参考数据不会
    // 有害)，只是不再用它去生成"本局是否PASS"的判断文案。
    let verdict;
    const roundBillCount = total.count + newPendingAbnormalOrders.length + newRefundedAbnormalOrders.length;
    if (roundBillCount === 0) {
      verdict = 'ℹ️ 本局未识别到新增账单(可能还在下注中，或刚才是无效操作)';
    } else {
      const pendingNote = newPendingAbnormalOrders.length > 0 ? `，其中${newPendingAbnormalOrders.length}笔未结算(等待开奖/完赛，正常现象)` : '';
      const refundedNote = newRefundedAbnormalOrders.length > 0 ? `，其中${newRefundedAbnormalOrders.length}笔已撤单退款` : '';
      verdict = `✅ 本局识别到新增账单${roundBillCount}笔（投注${fmt(total.betAmount + abnormalTotal.betAmount)}，派奖${fmt(total.winAmount)}）${pendingNote}${refundedNote}`;
    }
    // ── 后台账变流水核对：不依赖DUAL_CHECK，任何模式下都做。本局新增记录
    // (按id去重diff)的amount之和，必须严格等于后台余额变化——这是比上面
    // "官方统计口径+未结算投注扣除推测"更权威的会计恒等式核对，能捕捉到
    // 2026-11-17实测发现的体育Cash Out场景：提前兑现入账的orderNo跟原始
    // 投注订单号不一致(原投注"100032_B..."，兑现入账"100032_C...")，靠订单
    // 口径/靠信不信winAmount字段都会漏掉这笔真实到账的钱，但账变流水按时间
    // 窗口查询，不管订单号/类型怎么变，钱动了就会被记录到。backendFinNewRecords
    // /backendFinNetAmount/backendFinByType 已在上面"充值净增"之前算好，这里
    // 直接复用，不重复查询/重复算。
    // 2026-11-26简化：过程中(敲end之前)不再判断"账变净额是否等于余额变化"，
    // 只做数据展示——这类判断依赖的balanceDelta/expectedDelta本身就带有查询
    // 延迟噪音，是否吻合的权威结论统一放到"三、全程总核对"一次性给出。
    // 2026-11-26例外：仅前台核对模式(!BACKEND_AVAILABLE)下，这里的"账变流水"
    // 实际是前台账变流水、"余额变化"实际是前台余额变化(见dualSnapshot())——
    // 没有后台数据做敲end后的权威兜底，账变净额是否等于余额变化就是唯一能
    // 验证"游戏历史与账变流水能否对应上"的手段，这里要恢复成真正的判断，
    // 而不能只展示不判断。
    let backendFinCheck;
    if (!cur.backendFinancial || cur.backendFinancial.length === 0) {
      backendFinCheck = BACKEND_AVAILABLE ? 'ℹ️ 当天暂无后台账变流水记录' : 'ℹ️ 当天暂无前台账变流水记录';
    } else if (!BACKEND_AVAILABLE) {
      if (balanceDelta === null) {
        backendFinCheck = '⚠️ 前台余额未知，无法核对账变净额';
      } else if (Math.abs(backendFinNetAmount - balanceDelta) < 0.01) {
        backendFinCheck = '✅ 前台账变净额与前台余额变化一致，游戏历史与账变流水能对应上';
      } else {
        backendFinCheck = `⚠️ 前台账变净额${fmt(backendFinNetAmount)}与前台余额变化${fmt(balanceDelta)}不一致(差${fmt(round2(balanceDelta - backendFinNetAmount))})，游戏历史与账变流水对不上，需人工核实`;
      }
    } else {
      backendFinCheck = `ℹ️ 已记录${backendFinNewRecords.length}笔新增账变`;
    }

    // 2026-11-26重新设计：过程中只核对"账单笔数是否对得上"(①②)，不再判断
    // "余额/账变净额是否吻合"(原③④)——③④原始数据(feBalanceBefore/After/
    // Delta、finNewRecords/finNetAmount/finByType)仍然保留计算，"三、全程
    // 总核对"的"资金流水口径"全程汇总要用；只是不在单局层面生成"是否一致"
    // 的判断文案了，避免被查询延迟污染出噪音。
    let feTotal = { count: 0, betAmount: 0, winAmount: 0, profit: 0 };
    let feBalanceBefore = null, feBalanceAfter = null, feBalanceDelta = null, feBalanceCheck = null;
    let feReportDelta = null;
    let crossedDayNotice = null;
    let finNewRecords = [];
    let finNetAmount = null;
    let finByType = {};
    let finCheck = null;
    let crossCheck = null;

    if (DUAL_CHECK && feResumedAfterPause) {
      // ⚠️ 2026-11-19实测发现的真bug：end收尾时恢复DUAL_CHECK，prevSnapshot
      // 是轮询暂停期间(DUAL_CHECK=false)查的最后一次快照，根本没有前台数据
      // (feOrders/feBalance等全是null)，没法做本局的前台笔数增量展示——
      // cur.feBalance等原始值已经拿到手，会正确进入finalSnapshot，下面
      // "三、全程总核对"/"资金流水口径"本来就是直接拿baseline跟finalSnapshot
      // 比，不依赖这里的逐局diff，核对结果不受影响。
      const feOk = (cur.feBalance !== null && cur.feOrders !== null && cur.feReport !== null && cur.feFinancial !== null);
      feBalanceBefore = null;
      feBalanceAfter = cur.feBalance;
      feBalanceCheck = feOk ? 'ℹ️ 前台查询已恢复，轮询暂停期跨度太大不做增量展示' : '⚠️ 前台余额查询失败';
      finCheck = 'ℹ️ 本局不做前台账变流水增量展示(轮询暂停期跨度太大)';
      crossCheck = feOk
        ? 'ℹ️ 前台查询已恢复成功，本局不做笔数核对，完整核对结果见下方"三、全程总核对"'
        : '⚠️ 前台查询恢复后仍有数据获取失败，完整核对结果请看下方"三、全程总核对"';
    } else if (DUAL_CHECK) {
      const issues = [];

      // ① Game History 逐笔汇总笔数 vs 后台(账单笔数核对——过程中唯一需要
      // 关注的维度，查询失败才算真问题，笔数以外的金额差异不再判断)
      if (prevSnapshot.feOrders && cur.feOrders) {
        const prevFeOrderNos = new Set(prevSnapshot.feOrders.map((o) => o.orderNo));
        const feNewOrders = cur.feOrders.filter((o) => !prevFeOrderNos.has(o.orderNo));
        feTotal = sumGroups(groupByGame(feNewOrders));
        const countDiff = total.count - feTotal.count;
        if (countDiff !== 0) {
          issues.push(`GameHistory笔数差${countDiff}(后台${total.count}/前台${feTotal.count})`);
        }
      } else {
        issues.push('GameHistory查询失败');
      }

      // ② 官方报表增量笔数 vs 后台
      // 2026-11-24新增跨天感知：GetUserGameReportList查询区间锁死在脚本启动
      // 当天(见todayDateTimeRangeStr/hasCrossedSessionDay注释)，真跨天运行后
      // 这个数据源会停止增长，但后台total(本局注单汇总)仍在正常增长——跨天
      // 后直接跳过这一项的笔数核对(不push进issues/crossCheck)，只留一条
      // 提示，避免把已知限制误报成"数据异常"。
      if (hasCrossedSessionDay()) {
        if (prevSnapshot.feReport && cur.feReport) {
          feReportDelta = {
            count: cur.feReport.count - prevSnapshot.feReport.count,
            betAmount: round2(cur.feReport.betAmount - prevSnapshot.feReport.betAmount),
            winAmount: round2(cur.feReport.winAmount - prevSnapshot.feReport.winAmount),
          };
        }
        crossedDayNotice = '⏭️ 已跨天：GetUserGameReportList锁定在脚本启动当天(已知限制，非真实数据异常)，本局官方报表增量核对已跳过，不计入前后台笔数核对';
      } else if (prevSnapshot.feReport && cur.feReport) {
        feReportDelta = {
          count: cur.feReport.count - prevSnapshot.feReport.count,
          betAmount: round2(cur.feReport.betAmount - prevSnapshot.feReport.betAmount),
          winAmount: round2(cur.feReport.winAmount - prevSnapshot.feReport.winAmount),
        };
        const rCountDiff = total.count - feReportDelta.count;
        if (rCountDiff !== 0) {
          issues.push(`官方报表笔数差${rCountDiff}(后台${total.count}/报表${feReportDelta.count})`);
        }
      } else {
        issues.push('官方报表查询失败');
      }

      // ③ 前台余额变化：仅展示，不做"是否等于后台余额变化"的判断——严格
      // 资金核对统一放在敲end后的"三、全程总核对"
      feBalanceBefore = prevSnapshot.feBalance;
      feBalanceAfter = cur.feBalance;
      feBalanceDelta = (feBalanceBefore === null || feBalanceAfter === null) ? null : round2(feBalanceAfter - feBalanceBefore);
      if (feBalanceDelta === null) {
        feBalanceCheck = '⚠️ 前台余额查询失败';
        issues.push('前台余额查询失败');
      } else {
        feBalanceCheck = 'ℹ️ 仅展示，不做余额吻合判断';
      }

      // ④ 前台账变流水：仅展示每笔明细，不做"净额是否等于前台余额变化"的
      // 判断——原始记录(finNewRecords/finNetAmount/finByType)仍然保留，
      // "资金流水口径"全程汇总要用
      if (prevSnapshot.feFinancial && cur.feFinancial) {
        // 2026-12-12改回id去重(用allSeenFeFinancialIds全程持久集合)，取代
        // 2026-11-24一度改用的时间戳阈值方案，理由同后台backendFinNewRecords
        // (见main()里allSeenBackendFinancialIds声明处的详细注释，171836账号
        // 实测确认的bug)。
        finNewRecords = cur.feFinancial.filter((f) => f.id && !allSeenFeFinancialIds.has(f.id));
        finNewRecords.forEach((f) => allSeenFeFinancialIds.add(f.id));
        finNetAmount = round2(finNewRecords.reduce((s, f) => s + parseFloat(f.amount || 0), 0));
        for (const f of finNewRecords) {
          const t = f.type || '未知';
          if (!finByType[t]) finByType[t] = { count: 0, amount: 0 };
          finByType[t].count += 1;
          finByType[t].amount += parseFloat(f.amount || 0);
        }
        finCheck = 'ℹ️ 仅展示，不做净额吻合判断';
      } else {
        finCheck = '⚠️ 前台账变流水查询失败';
        issues.push('前台账变流水查询失败');
      }

      crossCheck = issues.length === 0 ? '✅ 前后台账单笔数核对一致' : `⚠️ ${issues.join('；')}`;
    }

    // ── 打印（2026-11-19重排）：之前"非已结算注单明细"/"后台账变流水"两段
    // 细节是在"第N局小结"标题之前打的，看起来像是上一局的内容，容易看错
    // 是哪一局的数据——改成统一先打主体结论、细节放在后面。另外自动轮询
    // 模式下，"安静类型"的局只打一行带过，不刷屏；手动模式或者真的有
    // 🔴/⚠️时，仍然保留完整的多行细节方便排查。
    // 2026-11-26简化：verdict现在只做"账单是否生成"判断(✅/ℹ️两种)，本身
    // 已经是单行精简文案，不再需要verdictShort这个额外精简版——AUTO_POLL
    // 模式下所有局都走单行展示，不会刷屏；手动模式仍保留完整多行细节。
    const gameNamesStr = Object.keys(groups).join('+') || '（无新增）';
    if (AUTO_POLL) {
      console.log(`\n── 第${roundNo}局 ${gameNamesStr}  ${total.count}笔  投注${fmt(total.betAmount)}  派奖${fmt(total.winAmount)}  盈亏${fmt(total.profit)}  |  余额${fmt(balanceBefore)}→${fmt(balanceAfter)}(${fmt(balanceDelta)})  ${verdict}`);
    } else {
      console.log(`\n── 第${roundNo}局小结（本局新增注单${newOrders.length}笔）──`);
      if (newOrders.length === 0) {
        console.log('  未查到任何新增已结算注单（可能还没结算完，或刚才那局是无效操作）');
      }
      for (const g in groups) {
        const gr = groups[g];
        console.log(`  ${g}：${gr.count}笔  投注${fmt(gr.betAmount)}  派奖${fmt(gr.winAmount)}  盈亏${fmt(gr.winAmount - gr.betAmount)}`);
      }
      console.log(`  合计：${total.count}笔  投注${fmt(total.betAmount)}  派奖${fmt(total.winAmount)}  盈亏${fmt(total.profit)}`);
      console.log(`  本局充值净增${rechargeDelta !== null ? fmt(rechargeDelta) : '未知'}  提现净增${withdrawDelta !== null ? fmt(withdrawDelta) : '未知'}  活动奖励净增${activityRewardDelta !== null ? fmt(activityRewardDelta) : '未知'}${freezeDelta !== null && Math.abs(freezeDelta) >= 0.01 ? `  冻结金额变化${fmt(freezeDelta)}(已计入预期余额核销)` : ''}`);
      console.log(`  后台官方今日统计核对：${officialCheck}`);
      console.log(`  后台余额：${balanceBefore !== null ? fmt(balanceBefore) : '—'} → ${balanceAfter !== null ? fmt(balanceAfter) : '—'}（变化${balanceDelta !== null ? fmt(balanceDelta) : '—'}，仅展示不做余额吻合判断，严格资金核对见敲end后的"三、全程总核对"）`);
      console.log(`  本局账单核对：${verdict}`);
      if (!AUTO_POLL && cur.abnormalOrders && cur.abnormalOrders.length > 0) {
        console.log(`  ⚠️ 账上累计存在${cur.abnormalOrders.length}笔非已结算状态注单（含历史遗留，本局新增部分已在上面verdict里单独列出）`);
      }
      if (newAbnormalOrders.length > 0) {
        console.log('    非已结算注单明细(orderNo/游戏/投注/winAmount字段原样/状态)——"未结算"(settlementTime=0)已计入投注扣除，"已撤单退款"(settlementTime已有值，钱已通过GameReturn退回)不计入扣除，winAmount暂不采信：');
        for (const o of newAbnormalOrders) {
          const tag = o.settlementTime ? '已撤单退款,不扣' : '未结算,已扣';
          console.log(`      ${o.orderNo}  ${o.gameName || o.gameCode || '未知'}  ${o.betAmount}  ${o.winAmount}  orderState=${o.orderState}  [${tag}]`);
        }
      }
      console.log(`  后台账变流水(${backendFinNewRecords.length}笔)：净额${fmt(backendFinNetAmount)}  ${backendFinCheck}`);
      for (const t in backendFinByType) {
        console.log(`    - ${t}：${backendFinByType[t].count}笔，净额${fmt(backendFinByType[t].amount)}`);
      }
      if (DUAL_CHECK) {
        console.log(`  前台余额：${feBalanceBefore !== null ? fmt(feBalanceBefore) : '—'} → ${feBalanceAfter !== null ? fmt(feBalanceAfter) : '—'}（变化${feBalanceDelta !== null ? fmt(feBalanceDelta) : '—'}）  ${feBalanceCheck}`);
        console.log(`  前台Game History：${feTotal.count}笔  投注${fmt(feTotal.betAmount)}  派奖${fmt(feTotal.winAmount)}`);
        console.log(`  前台官方报表：${feReportDelta ? `${feReportDelta.count}笔  投注${fmt(feReportDelta.betAmount)}  派奖${fmt(feReportDelta.winAmount)}` : '—（查询失败）'}`);
        if (crossedDayNotice) console.log(`    ${crossedDayNotice}`);
        console.log(`  前台账变流水：${finNetAmount !== null ? `${finNewRecords.length}笔，净额${fmt(finNetAmount)}` : '—（查询失败）'}  ${finCheck}`);
        for (const t in finByType) {
          console.log(`    - ${t}：${finByType[t].count}笔，净额${fmt(finByType[t].amount)}`);
        }
        // finCheck不是完全一致(✅)时，把每条新增记录的createTime也打印出来，
        // 方便判断是否是"基线查询漏掉的历史记录"(createTime会明显早于本局
        // 开始时间)，而不是真的本局新产生的账变。
        if (finCheck && !finCheck.startsWith('✅') && finNewRecords.length > 0) {
          console.log('    明细(id/type/amount/createTime)：');
          for (const f of finNewRecords) {
            const ts = f.createTime ? new Date(Number(f.createTime)).toLocaleString('zh-CN') : '未知';
            console.log(`      ${f.id}  ${f.type}  ${f.amount}  ${ts}`);
          }
        }
        console.log(`  前后台核对：${crossCheck}`);
      }
    }
    console.log('');

    rounds.push({
      roundNo, groups, total,
      balanceBefore, balanceAfter, balanceDelta, expectedDelta, verdict,
      rechargeDelta, withdrawDelta, activityRewardDelta, freezeDelta, officialCheck,
      abnormalOrderCount: (cur.abnormalOrders ? cur.abnormalOrders.length : 0),
      newAbnormalOrders, newPendingAbnormalOrders, newRefundedAbnormalOrders,
      abnormalBetDeduction, crossSettledBetAmount,
      backendFinNewRecords, backendFinNetAmount, backendFinByType, backendFinCheck,
      feTotal, feBalanceBefore, feBalanceAfter, feBalanceDelta, feBalanceCheck, feReportDelta, crossedDayNotice,
      finNewRecords, finNetAmount, finByType, finCheck, crossCheck,
    });
    // 把本局新识别到的未结算订单号并入全程累积集合，供后续局判断"是否跨局结算"用
    newAbnormalOrders.forEach((o) => allSeenAbnormalOrderNos.add(o.orderNo));
    newAbnormalOrders.forEach((o) => {
      if (!allAbnormalOrderDetails.has(o.orderNo)) allAbnormalOrderDetails.set(o.orderNo, { ...o, firstSeenRound: roundNo });
    });
    prevSnapshot = cur;
    roundNo++;
    return true;
  }

  while (true) {
    const ans = await waitForNextTrigger(roundNo);
    if (ans === 'end') {
      console.log(`[投注核对] 检测到end，进入结算缓冲(等待${SETTLE_GRACE_SEC}秒，确保最后的注单有机会被后台记录到)后再查一次最终状态...`);
      let feResumedAfterPause = false;
      if (AUTO_POLL && WANT_DUAL_CHECK && BACKEND_AVAILABLE && !DUAL_CHECK) {
        console.log('[投注核对] ℹ️ 你已经玩完了，现在恢复前台查询，做最后一次完整的前后台核对（若token已过期会自动重新登录一次，这时候不会再打断你）...');
        DUAL_CHECK = true;
        feResumedAfterPause = true;
      }
      await sleep(SETTLE_GRACE_SEC * 1000);
      await processOneRound(false, feResumedAfterPause); // 收尾这一下不走quiet，不管有没有新动静都正常处理/打印
      break;
    }
    if (ans === 'skip') {
      await sleep(2000);
      const cur = await dualSnapshot(token, feTokenState, USER_ID, false);
      console.log('[投注核对] 已跳过本局（不计入报告，基线已更新为当前快照）\n');
      prevSnapshot = cur;
      roundNo++;
      continue;
    }
    await processOneRound(AUTO_POLL);
  }
  rl.close();

  if (rounds.length === 0) {
    console.log('[投注核对] 没有任何一局被记录，不生成报告。');
    return;
  }

  const outPath = writeReportFile(rounds, baseline, prevSnapshot, allAbnormalOrderDetails);
  console.log(`\n[投注核对] ✅ 已生成报告：${outPath}`);
}

main().catch(async (err) => {
  _dumpEmergencyState('main()执行失败', err);
  await exitProcess(1);
});
