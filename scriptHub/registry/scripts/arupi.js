/**
 * ARUPI(arwallet/arb 钱包交易所) —— 跟项目自己的数字租户体系(3001-3007)完全独立的
 * 外部系统，域名/鉴权/签名方式都不一样，不走 envconfig.js 的 ENV_<租户ID>_* 机制，
 * 单独用 ARUPI_* 前缀的环境变量。归类到"财务管理"而不是"活动/报表"，因为它本质是
 * 一套外部钱包撮合交易所的压测/造数工具，跟会员钱包/提现这类财务场景更近。
 *
 * 两个入口对应两套完全不同的系统（实读 adminBatchSell.test.js 头部注释确认，非猜测）：
 *   - sellOrderSplit.test.js：会员直接登录(apiarb-sit.35456462.com)，k6原生4个scenario
 *     模拟真实并发触发后端撮合，脚本自带的默认VU数很大(每个scenario默认200)，这里把
 *     表单默认值全部调小成2，强制用户先用小流量验证脚本能跑通，再手动放大到真实压测规模
 *     （脚本头部注释本身也是这么建议的）。
 *   - adminBatchSell.test.js：后台运维工具(ar-wallet-test.arbpay.xin)，管理员登录后
 *     代会员批量创建卖出订单，是"后台批量造卖单数据"场景，跟会员并发压测互补不重复。
 *     管理员账密留空则自动读项目根目录 .env 的 ARUPI_ADMIN_USERNAME/ARUPI_ADMIN_PASSWORD
 *     （真实凭据，不在表单里给默认值，避免真实密码出现在页面上）。
 */

const DIR = 'k6/tests/api/arupi';

module.exports = [
    {
        id: 'arupi.sellOrderSplit',
        menu: ['finance', 'arupi'],
        kind: 'load',
        title: 'ARUPI卖单拆单压测(会员并发)',
        description: '会员直接登录ARUPI外部交易所，4个独立scenario对应原JMeter的4个ThreadGroup：有登录接口卖出/无登录接口卖出(复用预登录token)/撮合内部买单/卖单取消，模拟真实并发触发后端撮合。⚠️脚本自身默认每个scenario就是200 VU，这里表单默认值已调小到2，仅用于验证脚本能跑通；真实压测规模需要手动放大，且要先准备好账号池(k6/tests/api/arupi/state/下的真实SIT账号ndjson)或用下面的单账号/单金额覆盖参数做单笔验证。',
        scriptPath: `${DIR}/sellOrderSplit.test.js`,
        // 代理白名单(2026-12-25)：会员直接登录ARUPI外部交易所(apiarb-sit.35456462.com)，
        // 全程不碰本项目/本集团任何后台管理域名，已核实可走代理。
        proxyAllowed: true,
        params: [
            { key: 'ARUPI_SELL_LOGIN_VUS', label: '卖出(有登录)并发数', type: 'text', default: '2', required: false },
            { key: 'ARUPI_SELL_TOKEN_VUS', label: '卖出(无登录/复用token)并发数', type: 'text', default: '2', required: false },
            { key: 'ARUPI_BUY_VUS', label: '撮合买单并发数', type: 'text', default: '2', required: false },
            { key: 'ARUPI_CANCEL_VUS', label: '卖单取消并发数', type: 'text', default: '2', required: false },
            { key: 'ARUPI_SELL_LOGIN_RAMPUP', label: '卖出(有登录)爬坡时长', type: 'text', default: '5s', required: false },
            { key: 'ARUPI_SELL_LOGIN_HOLD', label: '卖出(有登录)持续时长', type: 'text', default: '5s', required: false },
            { key: 'ARUPI_SELL_PHONE', label: '单账号覆盖：卖方手机号(留空=走账号池文件)', type: 'text', required: false },
            { key: 'ARUPI_SELL_PASSWORD', label: '单账号覆盖：卖方密码', type: 'text', required: false },
            { key: 'ARUPI_BUY_PHONE', label: '单账号覆盖：买方手机号(留空=走账号池文件)', type: 'text', required: false },
            { key: 'ARUPI_BUY_PASSWORD', label: '单账号覆盖：买方密码', type: 'text', required: false },
            { key: 'ARUPI_AMOUNT', label: '单金额覆盖：卖出金额(留空=走金额池文件)', type: 'text', required: false },
        ],
    },
    {
        id: 'arupi.adminBatchSell',
        menu: ['finance', 'arupi'],
        kind: 'seed',
        // 实时曲线(卡片墙)现在是 create/seed 这两类k6脚本的默认行为(判定逻辑见
        // liveRunner.usesLiveEngine)，这里不用再手动开——这个脚本是最早验证这套
        // 机制的试点，保留在这里只是留个痕迹，不是说明"需要单独开关"。
        title: 'ARUPI后台批量造卖单',
        description: '管理员登录ARUPI后台运维工具(ar-wallet-test.arbpay.xin)，代会员批量创建卖出订单(后台已按KYC链接状态/余额过滤必然失败的会员)。真实写操作，会真实创建卖出订单数据。',
        scriptPath: `${DIR}/adminTool/adminBatchSell.test.js`,
        params: [
            { key: 'ARUPI_ADMIN_USERNAME', label: '管理员账号(留空=读.env的ARUPI_ADMIN_USERNAME)', type: 'text', required: false },
            { key: 'ARUPI_ADMIN_PASSWORD', label: '管理员密码(留空=读.env的ARUPI_ADMIN_PASSWORD)', type: 'text', required: false },
            { key: 'ARUPI_ADMIN_SELL_VUS', label: '并发数', type: 'text', default: '3', required: false },
            { key: 'ARUPI_ADMIN_SELL_COUNT', label: '总共创建多少笔卖出订单', type: 'text', default: '10', required: false },
            { key: 'ARUPI_ADMIN_SELL_MIN_AMOUNT', label: '单笔金额下限', type: 'text', default: '1000', required: false },
            { key: 'ARUPI_ADMIN_SELL_MAX_AMOUNT', label: '单笔金额上限', type: 'text', default: '2000', required: false },
            { key: 'ARUPI_ADMIN_SELL_MEMBER_USERNAME', label: '只压这一个会员(留空=轮询全部ONLINE会员)', type: 'text', required: false },
        ],
    },
];
