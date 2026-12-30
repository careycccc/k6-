// 幸运加倍活动(luckyDoubleBonus)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——该目录没有查询报表类的库文件。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/luckyDoubleBonus';

module.exports = [
    {
        id: 'luckyDoubleBonus.create',
        menu: ['activity', 'luckyDoubleBonus'],
        kind: 'create',
        title: '创建幸运加倍活动',
        description: '后台登录后真实创建幸运加倍活动（含注册/自动/手动三类子活动配置），属于写操作。',
        scriptPath: `${DIR}/createluckyDoubleBonus_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
