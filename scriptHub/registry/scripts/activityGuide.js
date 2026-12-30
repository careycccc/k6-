// 引导活动(activityGuide)：后台「充值视频观看」引导活动的查询+更新+启用。
// 实读盘点后发现只有创建类脚本（内部先查再改配置、再启用，属写操作），
// 没有对应的只读验证脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/activityGuide';

module.exports = [
    {
        id: 'activityGuide.create',
        menu: ['activity', 'activityGuide'],
        kind: 'create',
        title: '创建充值视频观看引导活动',
        description: '后台登录后查询"充值视频观看"引导活动配置→调用UpdateGuideConfig更新观看时长/奖励金额等参数→调用UpdateGuideConfigState启用，属于写操作（修改并启用后台已有的引导活动配置，不会新建一条全新记录）。',
        scriptPath: `${DIR}/createActivityGuide_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
