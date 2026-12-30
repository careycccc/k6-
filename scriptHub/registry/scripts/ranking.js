// 会员排行榜活动(ranking)：实读盘点后发现只有创建/配置类脚本，
// 没有对应的只读验证脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/ranking';

module.exports = [
    {
        id: 'ranking.create',
        menu: ['activity', 'ranking'],
        kind: 'create',
        title: '创建会员充值/投注排行榜',
        description: '查询现有会员排行榜配置(GetUserRankConfigList)后，批量Update排行设置(UpdateRankSetting)、用户排行配置(UpdateUserRankConfig)、奖金分配比例(UpdateUserBonusConfig)，并切换排行榜开关状态(UpdateUserRankState)使其生效，全部是对已有配置行的Update，属于写操作。',
        scriptPath: `${DIR}/createRanking_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
