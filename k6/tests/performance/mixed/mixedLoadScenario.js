/**
 * 混合压测场景 —— 按业务行为比例混合模拟真实线上流量构成（登录/注册单独配置
 * 并发规模，其余业务行为从"在线人数"按百分比切分），对应 RunnerGo"一个计划
 * 导入多个独立场景、各自独立配置并发、同时执行"的设计思路（已读
 * wiki.runnergo.cn/docs/performance/* 文档确认）——这正好对应 k6 原生
 * options.scenarios 的多场景机制，不需要另外发明框架。
 *
 * ⚠️ 必读的现实约束（不是免责声明，是会直接影响压测结果解读的事实）：
 *   1. TOTAL_ONLINE_VUS 默认值(200)是"本地能真实跑起来验证比例分配框架对不对"
 *      的规模，不是业务常说的 10 万级在线人数——单机 k6 在那个量级大概率会因
 *      连接数/内存/文件句柄限制跑不动。真正做到 10 万级全链路压测需要 k6 的
 *      分布式/云端执行方案，这是基础设施层面的另一件事，不是这个脚本能解决的。
 *   2. 提现场景即使 WITHDRAW_AUDIT=false(默认，不走后台审核放款)，每次压测仍会
 *      在后台产生真实的"Wait"状态提现申请订单堆积——压测前要和业务方知会，
 *      压测后这批测试订单可能需要人工清理/标记。
 *   3. 压测关注的是系统在这个请求量级下的响应时间/稳定性/错误率，不是业务
 *      100% 成功率——"同时满足充值/提现(已清打码量)/投注(有余额)/抽奖(有次数)
 *      全部前提条件"的账号很难批量准备，大量请求走"被后端正常拒绝"分支是预期
 *      现象(各业务函数都设计了明确的 skipReason，不是脚本错误)，不是 bug。
 *
 * 账号池：走项目既有的 Redis token 池机制（k6/libs/redis/tokenPool.js +
 * k6/libs/load/loadTestRunner.js 的 batchAcquireTokens），不是自己重新发明一套。
 * setup 阶段一次性批量预取各场景所需数量的 {userId, token}，VU 阶段直接复用，
 * 不再每次迭代都重新登录。
 *
 * ⚠️ 前置依赖：这套机制要求 Redis 池内已有数据，运行前必须先跑一次预热：
 *   k6 run k6/tests/load/seed.tokenPool.js -e TENANT_ID=3004 -e SEED_MODE=flat -e USER_COUNT=200
 *   （USER_COUNT 建议 >= 本脚本 TOTAL_ONLINE_VUS，否则各场景会共用同一批账号，
 *    池子不够时 setup 阶段会直接报错中止压测，不是本脚本的 bug）。
 *
 * 2026-12-09 已实测验证：测试环境会员 token 距签发约 4 小时后仍有效（65秒后
 * 复测同一 token 查询仍成功），"约55秒失效"那条项目记忆针对的是另一类场景
 * (如投注对接第三方游戏的会话)，不是所有登录 token 的普遍寿命——Redis token
 * 池"setup 预取、全程复用"对本脚本的浏览/充值/提现/投注/活动全部场景都适用。
 * 如果某次压测确实大量命中 token 失效，是该现象的反例，需要重新评估，不代表
 * 这个判断对所有租户/环境都成立。
 *
 * 用法（PowerShell）：
 *   k6 run mixedLoadScenario.js -e TENANT_ID=3004 -e TOTAL_ONLINE_VUS=200 `
 *     -e LOGIN_REGISTER_VUS=20 -e DURATION=60s -e REDIS_URL=redis://localhost:6379
 *   # 自定义比例(充值/提现/浏览/投注四项任意覆盖，活动参与=100-这四项，自动算，
 *   # 不单独暴露成参数——避免自定义时加起来凑不出100%)：
 *   k6 run mixedLoadScenario.js -e PCT_RECHARGE=5 -e PCT_WITHDRAW=3 -e PCT_BROWSE=15 -e PCT_BET=50
 *
 * ⚠️ SCENES 开关（供 scriptHub"压测计划管理"按场景任意组合用，命令行直接用也可以）：
 *   -e SCENES=browse,bet       只启用逗号分隔的这几个场景(key 对应 options.scenarios 的
 *                              key：login_register/browse/recharge/withdraw/bet/activity)，
 *                              其余场景完全不出现在 options.scenarios 里，setup 也不会去
 *                              Redis 预取它们的 token(不占池子、不会因为它们的池子不够报错)。
 *                              不传或传空 = 老行为，6 个场景全部启用，完全向后兼容。
 *   k6 run mixedLoadScenario.js -e SCENES=browse,recharge -e TOTAL_ONLINE_VUS=50
 */

import { sleep } from 'k6';
import { AdminLogin } from '../../api/login/adminlogin.test.js';
import { phoneRegister } from '../../api/login/register.test.js';
import { getAccountBalance } from '../../api/balance/balance.test.js';
import { hybridRecharge } from '../../api/recharge/rechargeService.js';
import { doWithdrawOnce } from '../../api/groupRechargeWithdrawReport/withdrawAssembler.js';
import { betRun } from '../../api/runbet/betRun.js';
import { getUserWheelInfo, spinWheel } from '../../api/activity/rechargeWheel/rechargeWheelExecution.js';
import { checkRedisConnection, batchAcquireTokens, closeRedis } from '../../../libs/redis/tokenPool.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const DURATION = __ENV.DURATION || '60s';

const TOTAL_ONLINE_VUS = parseInt(__ENV.TOTAL_ONLINE_VUS || '200', 10);
// 登录/注册场景独立设置并发规模，不计入下面"在线人数"的比例切分——现实中
// "瞬时登录注册峰值"和"稳定在线人数"是两个不同维度的指标，不应该混在一起分配。
// 这个场景本身就是在造新账号，和 token 池无关，不受本次改造影响。
const LOGIN_REGISTER_VUS = parseInt(__ENV.LOGIN_REGISTER_VUS || '20', 10);

// 默认比例是基于游戏类应用典型用户行为给出的合理估计起点，不是精确的行业标准
// 数据——投注占大头是因为这是游戏应用的核心互动行为，浏览其次，充值/提现作为
// 核心转化行为通常只占小比例。强烈建议结合真实 DAU/行为漏斗数据调整，全部
// 支持 -e PCT_XXX=数字 覆盖。
const PCT_RECHARGE = parseFloat(__ENV.PCT_RECHARGE ?? '5');
const PCT_WITHDRAW = parseFloat(__ENV.PCT_WITHDRAW ?? '3');
const PCT_BROWSE = parseFloat(__ENV.PCT_BROWSE ?? '15');
const PCT_BET = parseFloat(__ENV.PCT_BET ?? '50');
// 活动参与=剩余百分比，不单独暴露成参数，避免自定义四项后加起来凑不出100%。
const PCT_ACTIVITY = Math.max(0, 100 - PCT_RECHARGE - PCT_WITHDRAW - PCT_BROWSE - PCT_BET);

const RECHARGE_AMOUNT = parseFloat(__ENV.RECHARGE_AMOUNT || '100');
const WITHDRAW_AMOUNT = parseFloat(__ENV.WITHDRAW_AMOUNT || '50');
// 'USDT' 是项目里已验证过的真实提现渠道类型取值(accountSeed.day.js)，不是随手编的。
const WITHDRAW_TYPE = __ENV.WITHDRAW_TYPE || 'USDT';
// 默认不走审核放款(doWithdrawOnce 的 audit:false)，避免压测触发完整后台审核流程；
// 显式传 -e WITHDRAW_AUDIT=true 才会真的审核放款。
const WITHDRAW_AUDIT = (__ENV.WITHDRAW_AUDIT || 'false').toLowerCase() === 'true';
const WHEEL_TYPE = parseInt(__ENV.WHEEL_TYPE || '1', 10); // 1=白银 2=黄金 3=钻石 4=特殊
const WHEEL_INFO_KEY = ['', 'silverWheelInfo', 'goldWheelInfo', 'diamondWheelInfo', 'specialWheelInfo'][WHEEL_TYPE];

function vusFromPct(pct) {
    return Math.max(1, Math.round(TOTAL_ONLINE_VUS * pct / 100));
}

const BROWSE_VUS = vusFromPct(PCT_BROWSE);
const RECHARGE_VUS = vusFromPct(PCT_RECHARGE);
const WITHDRAW_VUS = vusFromPct(PCT_WITHDRAW);
const BET_VUS = vusFromPct(PCT_BET);
const ACTIVITY_VUS = vusFromPct(PCT_ACTIVITY);

// SCENES 为空 = 老行为(全部 6 个场景都启用)，完全向后兼容；传了就只保留逗号列表里的 key。
// 用 Set 不用数组，下面 ENABLED.has(key) 高频判断的写法更直观。
const SCENE_KEYS_FROM_ENV = (__ENV.SCENES || '').split(',').map((s) => s.trim()).filter(Boolean);
const ALL_SCENE_KEYS = ['login_register', 'browse', 'recharge', 'withdraw', 'bet', 'activity'];
const ENABLED = new Set(SCENE_KEYS_FROM_ENV.length > 0 ? SCENE_KEYS_FROM_ENV : ALL_SCENE_KEYS);

const ALL_SCENARIOS = {
    login_register: {
        executor: 'ramping-vus',
        exec: 'loginRegister',
        startVUs: 0,
        stages: [
            { duration: '10s', target: LOGIN_REGISTER_VUS },
            { duration: DURATION, target: LOGIN_REGISTER_VUS },
            { duration: '10s', target: 0 },
        ],
        gracefulRampDown: '5s',
    },
    browse: { executor: 'constant-vus', exec: 'browse', vus: BROWSE_VUS, duration: DURATION },
    recharge: { executor: 'constant-vus', exec: 'recharge', vus: RECHARGE_VUS, duration: DURATION },
    withdraw: { executor: 'constant-vus', exec: 'withdraw', vus: WITHDRAW_VUS, duration: DURATION },
    bet: { executor: 'constant-vus', exec: 'bet', vus: BET_VUS, duration: DURATION },
    activity: { executor: 'constant-vus', exec: 'activity', vus: ACTIVITY_VUS, duration: DURATION },
};

// 未被 ENABLED 选中的场景整个不出现在 options.scenarios 里——k6 只会执行这里声明的
// scenario，对应的 exec 函数(下面照样定义着)不会被调用，不是"vus传0"那种还占着一个
// executor 空转的做法。
export const options = {
    scenarios: Object.fromEntries(Object.entries(ALL_SCENARIOS).filter(([key]) => ENABLED.has(key))),
};

// ───── 从该场景专属的 token 数组里按 VU 取模分配一个 {userId, token}。
// 不同场景各自独立调用 batchAcquireTokens 预取，池子较小时数组之间可能有重叠
// (同一账号被多个场景并发使用)，这是压测场景下可接受的妥协，不是 bug。─────
function pickToken(tokens, sceneName) {
    if (!tokens || tokens.length === 0) {
        console.error(`[MixedLoad][${sceneName}] token池为空，请先运行 k6/tests/load/seed.tokenPool.js 预热`);
        return null;
    }
    const idx = (__VU - 1) % tokens.length;
    return tokens[idx];
}

export async function setup() {
    console.log(
        `[MixedLoad] 租户${TENANT_ID} 启用场景：${[...ENABLED].join(', ')}` +
        (SCENE_KEYS_FROM_ENV.length > 0 ? '（SCENES 已指定，仅启用这几个）' : '（默认全部启用）')
    );
    console.log(
        `[MixedLoad] 比例分配：` +
        `登录注册=${LOGIN_REGISTER_VUS}vus(独立) ` +
        `浏览=${BROWSE_VUS}vus(${PCT_BROWSE}%) ` +
        `充值=${RECHARGE_VUS}vus(${PCT_RECHARGE}%) ` +
        `提现=${WITHDRAW_VUS}vus(${PCT_WITHDRAW}%) ` +
        `投注=${BET_VUS}vus(${PCT_BET}%) ` +
        `活动=${ACTIVITY_VUS}vus(${PCT_ACTIVITY}%，剩余自动计算)` +
        `（未启用场景的占比/VU数仍会打印，但不会真正执行，纯粹是"如果启用了会分到多少"的参考值）`
    );

    // 哪些场景需要从 token 池取号：login_register 是唯一的例外(它本身是在造新账号，
    // 不需要已有账号的 token)。只要启用场景里有任何一个需要池子，就得连 Redis；
    // 只要有任何一个需要共享 adminToken(目前是充值/提现)，就得先管理员登录。
    const POOL_SCENE_KEYS = ['browse', 'recharge', 'withdraw', 'bet', 'activity'];
    const needsPool = POOL_SCENE_KEYS.some((k) => ENABLED.has(k));
    const needsAdminToken = ENABLED.has('recharge') || ENABLED.has('withdraw');

    let adminToken = null;
    if (needsPool) {
        console.log('[MixedLoad] 检查 Redis 连接...');
        await checkRedisConnection(TENANT_ID);
    }
    if (needsAdminToken) {
        // forceTenant=true + 显式传 TENANT_ID：拿"商户自己登录"的 token，充值/提现场景
        // 内部调用 forceTenant:true 必须和这里保持一致(两处 token 类型要配套)。
        adminToken = AdminLogin(true, TENANT_ID);
        if (!adminToken) {
            throw new Error('[MixedLoad] 管理员登录失败，充值/提现场景无法进行');
        }
        console.log('[MixedLoad] ✅ 管理员登录成功');
    }

    // 未启用的场景不预取 token：既省 Redis 开销，也避免"池子不够"的报错只是因为
    // 某个根本没打算跑的场景抢了份额——batchAcquireTokens 池子不够会直接 throw，
    // 这里返回空数组(不调用它)让这类场景被跳过，而不是让整个压测因为一个未启用
    // 场景的池子问题而中止。
    console.log('[MixedLoad] 从 Redis token 池批量预取已启用场景的账号...');
    const browseTokens = ENABLED.has('browse') ? await batchAcquireTokens(TENANT_ID, BROWSE_VUS) : [];
    const rechargeTokens = ENABLED.has('recharge') ? await batchAcquireTokens(TENANT_ID, RECHARGE_VUS) : [];
    const withdrawTokens = ENABLED.has('withdraw') ? await batchAcquireTokens(TENANT_ID, WITHDRAW_VUS) : [];
    const betTokens = ENABLED.has('bet') ? await batchAcquireTokens(TENANT_ID, BET_VUS) : [];
    const activityTokens = ENABLED.has('activity') ? await batchAcquireTokens(TENANT_ID, ACTIVITY_VUS) : [];
    console.log(
        `[MixedLoad] ✅ token预取完成：浏览=${browseTokens.length} 充值=${rechargeTokens.length} ` +
        `提现=${withdrawTokens.length} 投注=${betTokens.length} 活动=${activityTokens.length}`
    );

    return { adminToken, browseTokens, rechargeTokens, withdrawTokens, betTokens, activityTokens };
}

// ───── 登录/注册场景：随机新手机号直接注册(无验证码版本)，不走token池、不需要adminToken ─────
export function loginRegister() {
    const phone = '913' + String(Math.floor(Math.random() * 900000000 + 100000000));
    const result = phoneRegister(phone, {});
    if (!result || result.code !== 0) {
        console.warn(`[MixedLoad][注册] 注册失败或被拒绝: ${phone}`);
    }
    sleep(Math.random() * 2 + 1);
}

// ───── 首页浏览场景：从token池取号→查余额(只读查询，语义上贴合"停留在首页查看余额") ─────
export function browse(data) {
    const entry = pickToken(data.browseTokens, '浏览');
    if (!entry) { sleep(2); return; }
    getAccountBalance(entry.token);
    sleep(Math.random() * 5 + 3); // 模拟用户在首页停留浏览的时间
}

// ───── 充值场景：从token池取号→混合充值(前台优先，前台失败兜底后台) ─────
export function recharge(data) {
    const entry = pickToken(data.rechargeTokens, '充值');
    if (!entry) { sleep(2); return; }
    hybridRecharge({
        userToken: entry.token,
        adminToken: data.adminToken,
        userId: entry.userId,
        amount: RECHARGE_AMOUNT,
        forceTenant: true,
    });
    sleep(Math.random() * 3 + 2);
}

// ───── 提现场景：从token池取号→发起提现(各类"业务正常拒绝"由 doWithdrawOnce 内部
// 识别并通过 skipReason 返回，不是脚本错误——次数用完/打码量未清零/无该渠道/未绑钱包) ─────
export function withdraw(data) {
    const entry = pickToken(data.withdrawTokens, '提现');
    if (!entry) { sleep(2); return; }
    doWithdrawOnce(data.adminToken, entry.userId, entry.token, WITHDRAW_AMOUNT, WITHDRAW_TYPE, {
        audit: WITHDRAW_AUDIT,
        forceTenant: true,
    });
    sleep(Math.random() * 3 + 2);
}

// ───── 投注场景：从token池取号→投注(betRun 内部自己查余额，余额不足会优雅返回false，不报错) ─────
export function bet(data) {
    const entry = pickToken(data.betTokens, '投注');
    if (!entry) { sleep(2); return; }
    betRun(entry.token, '', TENANT_ID);
    sleep(Math.random() * 2 + 1);
}

// ───── 活动参与场景(充值转盘)：从token池取号→查剩余次数→有次数才抽，没有就跳过(不强行抽) ─────
export function activity(data) {
    const entry = pickToken(data.activityTokens, '活动');
    if (!entry) { sleep(2); return; }
    const wheelInfo = getUserWheelInfo(entry.token);
    const info = wheelInfo && wheelInfo[WHEEL_INFO_KEY];
    if (info && info.remainSpinCount > 0) {
        spinWheel(entry.token, WHEEL_TYPE);
    }
    sleep(Math.random() * 3 + 2);
}

export function teardown() {
    console.log('[MixedLoad] 混合压测结束');
    closeRedis();
}
