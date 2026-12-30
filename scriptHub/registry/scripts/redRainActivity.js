// 红包雨活动(RedRainActivity，目录本身是PascalCase，文件名统一用小写开头
// 的camelCase)：实读盘点后发现只有创建类脚本，没有对应的只读验证脚本——
// 如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/RedRainActivity';

module.exports = [
    {
        id: 'redRainActivity.create',
        menu: ['activity', 'redRainActivity'],
        kind: 'create',
        title: '创建红包雨活动',
        description: '后台真实新增一条红包雨(CashRain)活动配置(AddConfig)，开始时间按"当前时段+偏移小时数"的规则自动计算(避开凌晨/深夜时段，顺延到次日10点)，属于写操作。',
        scriptPath: `${DIR}/createRedRainActivity_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
