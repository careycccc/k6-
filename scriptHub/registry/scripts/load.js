/**
 * "压测(load)"类脚本注册表 —— 走异步执行(liveRunner)，有实时报告页/聚合对比，
 * 和 seed/verify 的同步执行(runner.js)是两条不同的流水线。
 *
 * 实查发现+修复记录：
 *   - normal-load/spike/stress/endurance 四个既有性能测试脚本曾经全部 import 一个"不存在"
 *     的模块 k6/data/loader/accountLoader.js，一跑就是 module not found。真实根因不是
 *     "脚本被删了"，是 .gitignore 里裸写的 data/ 规则误伤了 k6/data/ 这整个目录，导致它
 *     下面的任何文件永远无法被 git 追踪——已把 .gitignore 改成锚定根目录的 /data/，补上
 *     了 k6/data/loader/accountLoader.js + k6/data/csv/accounts.sample.csv 占位账号池，
 *     4 个脚本现在都能正常执行了，不再需要 runnable:false/unavailableReason。
 *   - httpbinLoadDemo.js 是本平台自带的、不依赖项目后端的压测效果演示脚本，用来真实验证
 *     实时报告/聚合对比功能（菜单里和业务脚本明确区分，归在"系统管理→平台自检"）。
 *   - mixedLoadScenario.js 是"混合压测"：登录注册单独设并发规模，其余在线人数按
 *     充值/提现/浏览/投注/活动参与五类业务行为比例切分，对应 RunnerGo"一个计划
 *     导入多场景、各自独立配置并发"的设计（k6 原生 options.scenarios 多场景机制）。
 *     2026-12-09 账号池机制从"CSV账号密码+每次登录"改成了项目既有的 Redis token
 *     池机制（k6/libs/redis/tokenPool.js + k6/libs/load/loadTestRunner.js）——
 *     已实测验证本环境会员 token 距签发约4小时仍有效（"约55秒失效"那条项目记忆
 *     针对的是另一类场景，不是所有登录 token 的普遍寿命），setup 阶段批量预取、
 *     VU 阶段全程复用是安全的，不需要每次迭代都重新登录。运行前必须先用
 *     "系统管理→Redis Token池预热"(system.seedTokenPool) 把账号注入 Redis，
 *     否则 setup 阶段会直接报错中止，不是本脚本的 bug。
 *     会产生真实的充值/提现申请/投注/抽奖，执行前要确认压测规模。
 *   - mixedBehaviorStress.test.js 是项目里原本就有的"旧版"混合压测，和上面的
 *     mixedLoadScenario.js 是两种不同设计思路：这个不分场景/不按比例切并发，固定
 *     3个新注册账号在同一条时间线上按权重随机交替"登录/充值批次/提现批次"三种行为，
 *     模拟单个真实用户交叉操作；mixedLoadScenario.js 是按业务比例切分成多个独立并发
 *     场景。两者都保留，覆盖的测试目的不完全一样，不是重复实现。
 */

module.exports = [
    {
        id: 'load.httpbinDemo',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '压测效果演示(httpbin)',
        description: '本平台自带、不依赖项目后端的压测演示脚本：ramping-vus爬坡到指定并发，打公网httpbin.org验证实时报告/聚合对比功能。',
        scriptPath: 'scriptHub/demo/httpbinLoadDemo.js',
        runnable: true,
        // 代理白名单(2026-12-25)：只打公网httpbin.org，跟本项目/本集团任何后台域名
        // 完全无关，已核实可走代理，且恰好是验证代理生效本身最合适的demo脚本。
        proxyAllowed: true,
        params: [
            { key: 'MODE', label: '压测模式', type: 'select', default: 'concurrency', options: [
                { value: 'concurrency', label: '并发模式(concurrency，固定VU数)' },
                { value: 'qps', label: 'QPS模式(qps，固定每秒请求数)' },
            ] },
            { key: 'PEAK_VUS', label: '峰值并发数(仅并发模式生效)', type: 'text', default: '15', required: false, distributable: true },
            { key: 'PEAK_RPS', label: '峰值QPS(仅QPS模式生效)', type: 'text', default: '20', required: false, distributable: true },
        ],
    },
    {
        id: 'load.normalLoad',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '常规负载测试(normal-load)',
        description: '模拟日常稳定并发(登录80%+注册20%)，预热→正常负载→高峰→冷却四阶段。',
        scriptPath: 'k6/tests/performance/load/normal-load.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
        ],
    },
    {
        id: 'load.spike',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '峰值脉冲测试(spike)',
        description: '模拟突发流量脉冲，验证系统应对瞬时高并发的能力。',
        scriptPath: 'k6/tests/performance/load/spike.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'SPIKE_VUS', label: '峰值并发(机器管理里开多进程并行可突破单进程瓶颈)', type: 'text', default: '200', distributable: true },
        ],
    },
    {
        id: 'load.stress',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '压力极限测试(stress)',
        description: '持续加压到系统上限，寻找性能拐点。',
        scriptPath: 'k6/tests/performance/stress/stress.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'MAX_VUS', label: '最大并发(机器管理里开多进程并行可突破单进程瓶颈)', type: 'text', default: '500', distributable: true },
        ],
    },
    {
        id: 'load.endurance',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '长稳耐久测试(endurance)',
        description: '长时间保持中等负载，排查内存泄漏/性能衰减。',
        scriptPath: 'k6/tests/performance/endurance/endurance.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'SOAK_MODE', label: '时长模式', type: 'select', default: 'short', options: [{ value: 'short', label: 'short(30分钟)' }, { value: 'long', label: 'long(8小时)' }] },
        ],
    },
    {
        id: 'load.mixedScenario',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '混合压测(登录注册+充值+提现+浏览+投注+活动)',
        description: '按业务行为比例混合压测：登录注册单独设并发规模，剩余"在线人数"按充值/提现/首页浏览/投注/活动参与(转盘)五类业务比例切分，每类各自独立场景并发执行。走Redis token池机制(setup阶段批量预取，VU阶段复用，不用每次迭代重新登录)。⚠️ 运行前必须先执行"系统管理→Redis Token池预热"把账号注入池子，否则setup阶段会直接报错中止。会产生真实的充值/提现申请/投注/抽奖，提现场景默认不走审核放款(避免触发完整后台流程)，但仍会在后台堆积"Wait"状态提现订单。',
        scriptPath: 'k6/tests/performance/mixed/mixedLoadScenario.js',
        runnable: true,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'REDIS_URL', label: 'Redis地址(留空=redis://localhost:6379)', type: 'text', default: '', required: false },
            { key: 'TOTAL_ONLINE_VUS', label: '在线人数(单机k6建议几百以内，机器管理里开多进程并行可突破单进程瓶颈)', type: 'text', default: '200', required: false, distributable: true },
            { key: 'SCENES', label: '启用场景(逗号分隔key，留空=全部6个：login_register,browse,recharge,withdraw,bet,activity)', type: 'text', default: '', required: false },
            { key: 'LOGIN_REGISTER_VUS', label: '登录/注册并发数(独立设置，不计入在线人数比例)', type: 'text', default: '20', required: false, distributable: true },
            { key: 'DURATION', label: '压测持续时长', type: 'text', default: '60s', required: false },
            { key: 'PCT_RECHARGE', label: '充值占比(%)', type: 'text', default: '5', required: false },
            { key: 'PCT_WITHDRAW', label: '提现占比(%)', type: 'text', default: '3', required: false },
            { key: 'PCT_BROWSE', label: '首页浏览占比(%)', type: 'text', default: '15', required: false },
            { key: 'PCT_BET', label: '投注占比(%)', type: 'text', default: '50', required: false },
            { key: 'WITHDRAW_AUDIT', label: '提现是否走审核放款', type: 'select', default: 'false', options: [{ value: 'false', label: 'false(仅申请，不审核，默认)' }, { value: 'true', label: 'true(完整走审核放款流程)' }] },
        ],
    },
    {
        id: 'load.mixedBehaviorStress',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '随机混合行为压测(旧版·登录+充值+提现)',
        description: '3个新注册账号在整个运行期间按权重随机交替做：登录刷新token/充值批次(连续发起N笔后统一审核)/提现批次(连续申请N笔后走后台审核到账)，模拟真实用户交叉操作而非固定脚本顺序。会真实注册账号、绑卡设提现密码，并产生真实充值/提现申请+后台审核放款。',
        scriptPath: 'k6/tests/api/mixedStress/mixedBehaviorStress.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'] },
            { key: 'ROUNDS', label: '每个账号跑几轮随机行为', type: 'text', default: '6', required: false },
            { key: 'BATCH_MIN', label: '充值/提现每批最少笔数', type: 'text', default: '3', required: false },
            { key: 'BATCH_MAX', label: '充值/提现每批最多笔数', type: 'text', default: '10', required: false },
            { key: 'WITHDRAW_PWD', label: '提现密码', type: 'text', default: '123456', required: false },
        ],
    },
];
