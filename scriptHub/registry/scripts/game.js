/**
 * 游戏管理 / 投注与游戏验证 —— 盘点项目里"彩票投注类"和"边投注边看账号资金"相关
 * 脚本后新增的注册表（之前"游戏管理"一级菜单是空壳，这是第一批真实接入的脚本）。
 *
 * 项目里投注/游戏验证分两条并行技术路线：
 *   1. ARLottery 纯 API 路线（k6/tests/api/runbet/）：覆盖彩票类游戏(WinGo/TrxWinGo/
 *      K3/D5等)，不需要浏览器，能做到"确定性自动核对"。
 *   2. 第三方厂商 Playwright 路线（k6/playwrith/）：NG/ICG/9G 等游戏引擎的真实投注
 *      协议未被逆向(可能是WebSocket)，只能做"批量打开游戏判断能否进入"这一层，
 *      真实下注仍需人工/半自动核对(betVerifyInteractive.js，交互式/轮询模式，和
 *      scriptHub"填表单→一次性执行→看结果"的模型不匹配，暂不接入，保留命令行用)。
 *
 * 三个都会产生真实网络请求/业务副作用(真实注册+充值+投注，或真实打开游戏页面)，
 * 不是只读演示脚本。
 */

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];

module.exports = [
    {
        id: 'game.betProbe',
        menu: ['game', 'betVerify'],
        kind: 'seed',
        title: '游戏投注能力探测(ARLottery彩票族)',
        description: '真实注册+充值+逐游戏试投+回查后台落库，探测当前租户哪些彩票游戏(WinGo/TrxWinGo/K3/D5等ARLottery族)真能投注，耗时2-3分钟。结果写入state/gameCapability.ndjson缓存，供betRun.js/betRoundTripVerify.js等脚本读取判断"这个租户真能投哪些游戏"。⚠️ 会花测试站真实的钱。刷新正式缓存时"只测这几个游戏码"必须留空(走全量18个)，否则会用这次测的子集整体覆盖旧结果。',
        scriptPath: 'k6/tests/api/runbet/gameBetProbeRunner.js',
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'amount', label: '每注金额(建议固定200，与现有探测经验一致)', type: 'text', default: '200', required: false },
            { key: 'account', label: '复用已有账号(留空=新注册；部分租户新注册需要邀请码会失败，遇到这种情况手动传一个已有账号)', type: 'text', default: '', required: false },
            { key: 'recharge', label: '充值金额(复用已有余额账号可填0)', type: 'text', default: '5000', required: false },
            { key: 'games', label: '只测这几个游戏码(逗号分隔，调试子集用；刷新正式缓存必须留空)', type: 'text', default: '', required: false },
        ],
    },
    {
        id: 'game.betRoundTripVerify',
        menu: ['game', 'betVerify'],
        kind: 'verify',
        title: '投注+后台三层核对(自动版"边投注边看资金")',
        description: '自动投注+核对后台数据的确定性闭环，核对三层问题：①投了后台是否找得到数据 ②是否正常结算 ③有没有"未结算却已派奖"的严重异常。⚠️ 覆盖范围硬限制：只能确定性覆盖ARLottery厂商(WinGo/TrxWinGo/K3/D5/MotoRace/LuckyWinGo系列)；NG/ICG/9G等第三方游戏引擎真实投注协议未被逆向，本脚本无法覆盖，那部分仍需用betVerifyInteractive.js人工核对(交互式/轮询模式，暂未接入scriptHub)。会真实注册/充值/投注。',
        scriptPath: 'k6/tests/api/runbet/betRoundTripVerify.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT', label: '复用已有账号(留空=新注册)', type: 'text', default: '', required: false },
            { key: 'PASSWORD', label: '账号密码(复用已有账号时填)', type: 'text', default: 'qwer1234', required: false },
            { key: 'RECHARGE', label: '新注册时充值金额(复用已有余额账号可填0)', type: 'text', default: '5000', required: false },
            { key: 'GAMES', label: '只测这几个游戏码(逗号分隔，留空=按该租户已知能投的游戏缓存，缓存未命中回退WinGo_30S)', type: 'text', default: '', required: false },
            { key: 'AMOUNT', label: '每注金额', type: 'text', default: '100', required: false },
            { key: 'ROUNDS', label: '每个游戏投几笔', type: 'text', default: '1', required: false },
            { key: 'SETTLE_WAIT_SEC', label: '投注后首次回查后台前等待秒数(覆盖WinGo_30S这类30秒一期+几秒出结果的周期)', type: 'text', default: '65', required: false },
            { key: 'QUERY_RETRY', label: '查不到/未结算时最多重试几次', type: 'text', default: '3', required: false },
            { key: 'QUERY_INTERVAL_SEC', label: '每次重试间隔秒数', type: 'text', default: '20', required: false },
        ],
    },
    {
        id: 'game.vendorExplorer',
        menu: ['game', 'betVerify'],
        kind: 'verify',
        title: '三方游戏厂商批量可达性探测',
        description: '批量打开指定厂商的全部游戏，只判断"能不能正常进入"，不要求真的点完一次下注——这是NG/ICG/9G等协议未被逆向的三方游戏引擎目前唯一能自动化覆盖的层面(真实投注需要人工/半自动核对)。用Playwright驱动真实Chrome。⚠️ 会真实登录会员账号打开游戏页面；大厂商(如evo elect 853款)建议先用"每厂商最多探测几款"抽样跑一部分，不要一次全量。',
        scriptPath: 'k6/playwrith/vendorGameExplorer.js',
        execMode: 'node',
        argStyle: 'node-env',
        // 代理白名单(2026-12-25)：只走会员前台登录+游戏大厅/三方游戏域名，全程不碰
        // 后台管理接口，已核实可走代理。
        proxyAllowed: true,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT', label: '前台登录账号', type: 'text', default: '', required: true },
            { key: 'PASSWORD', label: '前台登录密码', type: 'text', default: 'qwer1234', required: false },
            { key: 'VENDORS', label: '要探测的厂商vendorCode(逗号分隔，如NG,ICG,9G)', type: 'text', default: '', required: true },
            { key: 'CATEGORY_CODE', label: '大厅分类code(留空=默认Slots分类)', type: 'text', default: '', required: false },
            { key: 'MAX_GAMES_PER_VENDOR', label: '每个厂商最多探测几款游戏(大厂商建议先填小值抽样)', type: 'text', default: '20', required: false },
            { key: 'HEADLESS', label: '是否无头运行', type: 'select', default: 'true', options: [
                { value: 'true', label: 'true(无头，推荐——网页一键执行场景不方便观察浏览器画面)' },
                { value: 'false', label: 'false(弹出浏览器窗口，仅本地单独调试用)' },
            ] },
        ],
    },
];
