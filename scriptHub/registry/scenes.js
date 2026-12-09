/**
 * 「压测计划管理」的场景元信息表 —— 不是通用的"任意脚本任意函数都能声明成场景"
 * 这种抽象，而是专门对应 k6/tests/performance/mixed/mixedLoadScenario.js 里
 * options.scenarios 的 6 个 key。
 *
 * 为什么不做成"动态生成胶水脚本、import 任意业务函数"那种更通用的架构（最初设计
 * 方案里设想过）：真实需求是"从这 6 个已经写好、已经验证过的场景里任意组合勾选"，
 * 不是"任意脚本的任意函数都能被当场景"——mixedLoadScenario.js 本身已经通过 SCENES
 * 环境变量支持"只启用逗号列表里的场景"，"压测计划"只需要把 UI 上勾选的场景+占比
 * 转换成这个脚本的表单参数即可，不需要动态生成一份新的 k6 入口文件去拼业务逻辑
 * （那样反而会导致同一段业务调用代码分裂成两份维护，复杂度更高、风险更大）。
 *
 * 加/改场景：这里的 key 必须和 mixedLoadScenario.js 的 options.scenarios key
 * 一一对应；多了/少了/改了这里都不会自动同步到脚本本身，两边改动要配套。
 */

const SCENES = [
    {
        key: 'login_register',
        title: '登录/注册',
        description: '随机新手机号直接注册新账号，不走 token 池，独立设置并发规模（不计入"在线人数"的占比切分）。',
        independent: true, // 独立设 VU，不参与占比切分，字段名是 vus 不是 pct
        needsTokenPool: false,
        defaultVus: 20,
    },
    {
        key: 'browse',
        title: '首页浏览',
        description: '从 token 池取号登录后查询余额，纯只读查询。',
        independent: false,
        needsTokenPool: true,
        defaultPct: 15,
    },
    {
        key: 'recharge',
        title: '充值',
        description: '从 token 池取号后发起混合充值（前台优先，前台失败兜底后台）。',
        independent: false,
        needsTokenPool: true,
        defaultPct: 5,
    },
    {
        key: 'withdraw',
        title: '提现',
        description: '从 token 池取号后发起提现申请；默认不走审核放款(WITHDRAW_AUDIT=false)，但仍会在后台堆积"Wait"状态订单。',
        independent: false,
        needsTokenPool: true,
        defaultPct: 3,
    },
    {
        key: 'bet',
        title: '投注',
        description: '从 token 池取号后投注；余额不足时业务函数自己优雅跳过，不算脚本错误。',
        independent: false,
        needsTokenPool: true,
        defaultPct: 50,
    },
    {
        key: 'activity',
        title: '活动参与(充值转盘)',
        description: '从 token 池取号后查剩余抽奖次数，有次数才抽，没有就跳过。',
        independent: false,
        needsTokenPool: true,
        defaultPct: 27,
    },
];

module.exports = { SCENES };
