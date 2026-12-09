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
 * 账号池：复用 k6/data/loader/accountLoader.js（CSV: userName,password,userId，
 * 第三列 userId 是充值/提现场景必需的）。默认走仓库自带的 sample 占位假数据
 * （只验证脚本能跑通，不保证业务链路走得通）；真实压测用
 * -e ACCOUNTS_CSV=真实路径 指向真实账号池 CSV（该文件不要提交进 git），可以用
 * k6/playwrith/accountFetchByFilter.js 的 EXPORT_CSV 参数一键产出这种格式。
 *
 * 用法（PowerShell）：
 *   k6 run mixedLoadScenario.js -e TENANT_ID=3004 -e TOTAL_ONLINE_VUS=200 `
 *     -e LOGIN_REGISTER_VUS=20 -e DURATION=60s -e ACCOUNTS_CSV=真实路径.csv
 *   # 自定义比例(充值/提现/浏览/投注四项任意覆盖，活动参与=100-这四项，自动算，
 *   # 不单独暴露成参数——避免自定义时加起来凑不出100%)：
 *   k6 run mixedLoadScenario.js -e PCT_RECHARGE=5 -e PCT_WITHDRAW=3 -e PCT_BROWSE=15 -e PCT_BET=50
 */

import { sleep } from 'k6';
import { AdminLogin } from '../../api/login/adminlogin.test.js';
import { loginByPasswordRetry } from '../../api/common/auth.js';
import { phoneRegister } from '../../api/login/register.test.js';
import { getAccountBalance } from '../../api/balance/balance.test.js';
import { hybridRecharge } from '../../api/recharge/rechargeService.js';
import { doWithdrawOnce } from '../../api/groupRechargeWithdrawReport/withdrawAssembler.js';
import { betRun } from '../../api/runbet/betRun.js';
import { getUserWheelInfo, spinWheel } from '../../api/activity/rechargeWheel/rechargeWheelExecution.js';
import { loadAccounts, getAccount } from '../../../data/loader/accountLoader.js';

const TENANT_ID = __ENV.TENANT_ID || '3004';
const DURATION = __ENV.DURATION || '60s';

const TOTAL_ONLINE_VUS = parseInt(__ENV.TOTAL_ONLINE_VUS || '200', 10);
// 登录/注册场景独立设置并发规模，不计入下面"在线人数"的比例切分——现实中
// "瞬时登录注册峰值"和"稳定在线人数"是两个不同维度的指标，不应该混在一起分配。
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

// SharedArray 要求只在 init 阶段调一次。
const ACCOUNTS = loadAccounts();

export const options = {
    scenarios: {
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
        browse: {
            executor: 'constant-vus',
            exec: 'browse',
            vus: vusFromPct(PCT_BROWSE),
            duration: DURATION,
        },
        recharge: {
            executor: 'constant-vus',
            exec: 'recharge',
            vus: vusFromPct(PCT_RECHARGE),
            duration: DURATION,
        },
        withdraw: {
            executor: 'constant-vus',
            exec: 'withdraw',
            vus: vusFromPct(PCT_WITHDRAW),
            duration: DURATION,
        },
        bet: {
            executor: 'constant-vus',
            exec: 'bet',
            vus: vusFromPct(PCT_BET),
            duration: DURATION,
        },
        activity: {
            executor: 'constant-vus',
            exec: 'activity',
            vus: vusFromPct(PCT_ACTIVITY),
            duration: DURATION,
        },
    },
};

export function setup() {
    console.log(
        `[MixedLoad] 租户${TENANT_ID} 比例分配：` +
        `登录注册=${LOGIN_REGISTER_VUS}vus(独立) ` +
        `浏览=${vusFromPct(PCT_BROWSE)}vus(${PCT_BROWSE}%) ` +
        `充值=${vusFromPct(PCT_RECHARGE)}vus(${PCT_RECHARGE}%) ` +
        `提现=${vusFromPct(PCT_WITHDRAW)}vus(${PCT_WITHDRAW}%) ` +
        `投注=${vusFromPct(PCT_BET)}vus(${PCT_BET}%) ` +
        `活动=${vusFromPct(PCT_ACTIVITY)}vus(${PCT_ACTIVITY}%，剩余自动计算)`
    );
    // forceTenant=true + 显式传 TENANT_ID：拿"商户自己登录"的 token，充值/提现场景
    // 内部调用 forceTenant:true 必须和这里保持一致(两处 token 类型要配套)。
    const adminToken = AdminLogin(true, TENANT_ID);
    if (!adminToken) {
        throw new Error('[MixedLoad] 管理员登录失败，充值/提现场景无法进行');
    }
    console.log('[MixedLoad] ✅ 管理员登录成功');
    return { adminToken };
}

// ───── 登录/注册场景：随机新手机号直接注册(无验证码版本)，不需要账号池、不需要adminToken ─────
export function loginRegister() {
    const phone = '913' + String(Math.floor(Math.random() * 900000000 + 100000000));
    const result = phoneRegister(phone, {});
    if (!result || result.code !== 0) {
        console.warn(`[MixedLoad][注册] 注册失败或被拒绝: ${phone}`);
    }
    sleep(Math.random() * 2 + 1);
}

// ───── 首页浏览场景：登录→查余额(只读查询，语义上贴合"停留在首页查看余额") ─────
export function browse() {
    const account = getAccount(ACCOUNTS);
    const token = loginByPasswordRetry(account.userName, account.password);
    if (!token) { sleep(2); return; }
    getAccountBalance(token);
    sleep(Math.random() * 5 + 3); // 模拟用户在首页停留浏览的时间
}

// ───── 充值场景：登录→混合充值(前台优先，前台失败兜底后台) ─────
export function recharge(data) {
    const account = getAccount(ACCOUNTS);
    const token = loginByPasswordRetry(account.userName, account.password);
    if (!token || !account.userId) { sleep(2); return; }
    hybridRecharge({
        userToken: token,
        adminToken: data.adminToken,
        userId: account.userId,
        amount: RECHARGE_AMOUNT,
        forceTenant: true,
    });
    sleep(Math.random() * 3 + 2);
}

// ───── 提现场景：登录→发起提现(各类"业务正常拒绝"由 doWithdrawOnce 内部识别并
// 通过 skipReason 返回，不是脚本错误——次数用完/打码量未清零/无该渠道/未绑钱包) ─────
export function withdraw(data) {
    const account = getAccount(ACCOUNTS);
    const token = loginByPasswordRetry(account.userName, account.password);
    if (!token || !account.userId) { sleep(2); return; }
    doWithdrawOnce(data.adminToken, account.userId, token, WITHDRAW_AMOUNT, WITHDRAW_TYPE, {
        audit: WITHDRAW_AUDIT,
        forceTenant: true,
    });
    sleep(Math.random() * 3 + 2);
}

// ───── 投注场景：登录→投注(betRun 内部自己查余额，余额不足会优雅返回false，不报错) ─────
export function bet() {
    const account = getAccount(ACCOUNTS);
    const token = loginByPasswordRetry(account.userName, account.password);
    if (!token) { sleep(2); return; }
    betRun(token, account.userName, TENANT_ID);
    sleep(Math.random() * 2 + 1);
}

// ───── 活动参与场景(充值转盘)：登录→查剩余次数→有次数才抽，没有就跳过(不强行抽) ─────
export function activity() {
    const account = getAccount(ACCOUNTS);
    const token = loginByPasswordRetry(account.userName, account.password);
    if (!token) { sleep(2); return; }
    const wheelInfo = getUserWheelInfo(token);
    const info = wheelInfo && wheelInfo[WHEEL_INFO_KEY];
    if (info && info.remainSpinCount > 0) {
        spinWheel(token, WHEEL_TYPE);
    }
    sleep(Math.random() * 3 + 2);
}

export function teardown() {
    console.log('[MixedLoad] 混合压测结束');
}
