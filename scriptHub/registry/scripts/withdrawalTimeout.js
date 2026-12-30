// 过期提现赔付(withdrawalTimeout)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/withdrawalTimeout';

module.exports = [
    {
        id: 'withdrawalTimeout.create',
        menu: ['activity', 'withdrawalTimeout'],
        kind: 'create',
        title: '创建超时提现赔付配置',
        description: '设置提现预计到账超时时间→查询默认赔付配置ID→新增并启用两档赔付规则，属于写操作。',
        scriptPath: `${DIR}/createWithdrawalTimeout_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
