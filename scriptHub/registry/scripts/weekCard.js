// 周卡月卡活动(weekCard)：实读盘点后发现只有创建类脚本，没有对应的只读
// 验证脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/weekCard';

module.exports = [
    {
        id: 'weekCard.create',
        menu: ['activity', 'weekCard'],
        kind: 'create',
        title: '创建周卡月卡活动',
        description: '查询后台已有的周卡/月卡配置(GetConfigs)取ID后，批量Update配置内容(含按明日日期计算的生效时间)，再UpdateState启用，是对已有配置行的Update写操作，没有Add接口——新增记录需要后台预置好配置行。',
        scriptPath: `${DIR}/createWeekCard_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
