// 洗码(codeWashing)：目前只实现了洗码开关/倍数等后台配置的查询+更新(写操作)，
// 代码里留有"TODO: 在这里添加具体的创建活动逻辑"，说明并没有真正调用新建一条
// 洗码活动记录的接口。实读盘点后发现只有这一个创建/配置类脚本，没有对应的只读验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'];
const DIR = 'k6/tests/api/activity/codeWashing';

module.exports = [
    {
        id: 'codeWashing.create',
        menu: ['activity', 'codeWashing'],
        kind: 'create',
        title: '配置洗码活动开关',
        description: '后台登录后查询洗码设置(GetCodeWashingSetting)，按需更新IsOpenCodeWashing/IsSettleTheWashingAmount/IsFrontManualCodeWashing三个开关及CodeWashingMultiple打码倍数(UpdateCodeWashingSetting)，属于写操作。注意：脚本内有TODO注释，当前并未调用真正"新建一条洗码活动"的接口，只做开关/倍数配置。',
        scriptPath: `${DIR}/createCodeWashing_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
