// 实时数据报表(rptDashboard)：报表管理下的二级菜单。覆盖"数据分析总览/渠道来源分析"
// 新字段验证、"实时数据统计报表"(全字段数据源认证+快照一致性+三方成功率)、
// 多渠道造数，以及3个只读探测小工具。本模块没有"创建活动"概念——这些都是
// 既有报表口径核对，不是运营活动配置。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/rptDashboard';

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'rptDashboard.multiChannelAudienceSeed',
        menu: ['report', 'rptDashboard'],
        kind: 'seed',
        title: '多渠道人群造数(官网/转盘/adjust/facebook/tiktok)',
        description: '按渠道分配比例真实注册(official走普通H5邀请码/wheel转盘/adjust/facebook/tiktok走各渠道专属packageId)+随机提现(默认开，含后台三方/人工审核闭环)。只造数不验证，验证要另跑rptDashboard.newFieldsVerify，二者刻意解耦、可分开运行。UAT(3101)下务必显式传CHANNELS=official,wheel，否则adjust/facebook/tiktok会100%注册失败。',
        scriptPath: `${DIR}/multiChannelAudienceSeed.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TOTAL_PEOPLE', label: '总造数人数', type: 'text', default: '10' },
            { key: 'CHANNELS', label: '渠道列表(逗号分隔，留空=official,wheel,adjust,facebook,tiktok；UAT请显式填official,wheel)', type: 'text' },
            { key: 'CHANNEL_PACKAGE_ID_MAP', label: '渠道→packageId映射JSON(留空=老用户步骤全跳过，只走新增注册；如{"wheel":[2],"adjust":[100058]})', type: 'text' },
            { key: 'ENABLE_WITHDRAW', label: '是否执行提现(留空=开，传false关闭)', type: 'text' },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '是否执行提现后的后台审核(留空=开，传false关闭)', type: 'text' },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'rptDashboard.newFieldsVerify',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '数据分析总览/渠道来源分析·新字段验证(需求#2240)',
        description: '只读。核对"多次充值人数/多充会员充值总额/占比"+"投注金额/派奖金额/会员盈亏"这6个新增字段：本地从充值明细(GetRechargeOrderPageList)和投注汇总(GetBetRecordGameSummary,按SettleTime)自算真值，与GetDataAnalysis(总览)、GetPackageAnalysis(渠道合计行+按packageIds分渠道求和)逐项比对。仅SIT(TENANT_ID=3004)环境部署了这6个新字段，UAT(3101)接口响应里没有，不要拿去UAT验证。建议用已结束的历史日期(今天会有秒级统计漂移)。',
        scriptPath: `${DIR}/dataAnalysisNewFieldsVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(仅3004部署了新字段，UAT/其它租户验证新字段无意义)', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DATE', label: '验证日期(留空=今天，建议用已结束的历史日期，YYYY-MM-DD)', type: 'date' },
            { key: 'PACKAGE_IDS', label: '手动指定渠道packageId列表(逗号分隔，留空=自动发现当天出现过的全部渠道)', type: 'text' },
        ],
    },
    {
        id: 'rptDashboard.allMetricsVerify',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '实时数据统计报表·全字段数据源认证',
        description: '只读。分两段核对"实时数据统计报表"：①最新节点汇总——把各类源数据(登录/充值/投注盈亏/活动等)累计到报表最新刷新时间节点，与报表该节点逐字段比对；②逐节点检查——从00:00到当前每5分钟节点逐一比对，列出不一致的节点。建议认证已结束的日期(如昨天)，验证"今天"会有报表5分钟刷新延迟带来的漂移噪声。',
        scriptPath: `${DIR}/runAllMetrics.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DATE', label: '认证日期(留空=今天，建议已结束的日期，YYYY-MM-DD)', type: 'date' },
            { key: 'SHOW', label: '逐节点检查时每字段最多打印几个不一致节点', type: 'text', default: '8' },
            { key: 'NODES', label: '是否跑②逐节点检查(留空=跑，传off只跑①最新节点汇总)', type: 'text' },
        ],
    },
    {
        id: 'rptDashboard.snapshotCompareVerify',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '实时数据统计报表·快照一致性校验',
        description: '只读。实时数据统计报表的快照口径一致性校验(金额/比率类带容差TOL，人数/次数类要求精确相等)，是snapshotCompare.js的封装入口。',
        scriptPath: `${DIR}/runSnapshotCompare.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DATE', label: '校验日期(留空=今天，YYYY-MM-DD)', type: 'date' },
            { key: 'TOL', label: '金额/比率容差(留空=0.01)', type: 'text' },
        ],
    },
    {
        id: 'rptDashboard.thirdPartyRateVerify',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '三方成功率·数据源认证',
        description: '只读。核对口径：数据源(state=1且当天有充值的三方通道day1Rate求平均) == 报表最新时间节点的thirdPartySuccessRate，容差RATE_TOL。',
        scriptPath: `${DIR}/runThirdPartyRate.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DATE', label: '认证日期(留空=今天，YYYY-MM-DD)', type: 'date' },
            { key: 'RATE_TOL', label: '通道率容差(留空=0.01)', type: 'text' },
        ],
    },
    // ------------------------- 探测(只读，不造数) -------------------------
    {
        id: 'rptDashboard.probeAccountPackageId',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '探测·单账号packageId字段',
        description: '只读探测工具。按userId查GetPageList，打印该会员完整记录(重点看packageId真实值)，不发起任何写操作。',
        scriptPath: `${DIR}/probeAccountPackageId.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '会员userId', type: 'text', required: true },
        ],
    },
    {
        id: 'rptDashboard.probeChannelPackageMapping',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '探测·渠道来源分析packageId/packageName映射',
        description: '只读探测工具。查GetPackageAnalysis(可按DATE单日或DAYS回溯多日)，打印当前实际存在哪些packageId/packageName组合，为多渠道造数/验证摸清楚渠道名↔packageId的对应关系，不发起任何造数动作。',
        scriptPath: `${DIR}/probeChannelPackageMapping.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DATE', label: '探测单日(留空且未填DAYS=只查今天，YYYY-MM-DD)', type: 'date' },
            { key: 'DAYS', label: '回溯天数(DATE留空时生效，留空=1)', type: 'text' },
            { key: 'PACKAGE_ID', label: '只看这几个packageId(逗号分隔，留空=不过滤)', type: 'text' },
        ],
    },
    {
        id: 'rptDashboard.probePackageManageApi',
        menu: ['report', 'rptDashboard'],
        kind: 'verify',
        title: '探测·渠道包管理接口可用性',
        description: '只读探测工具。翻页拉取/api/Package/GetPageList全部渠道包，反查几个预设的候选id(2/100054/100055/100058)是否存在，用来确认后台是否暴露了"渠道包管理"查询接口，不修改任何配置。',
        scriptPath: `${DIR}/probePackageManageApi.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
