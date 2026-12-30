const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/rechargeWheel';

module.exports = [
    {
        id: 'rechargeWheel.create',
        menu: ['activity', 'rechargeWheel'],
        kind: 'create',
        title: '创建充值转盘活动',
        description: '后台登录后创建充值转盘活动。',
        scriptPath: `${DIR}/createRechargeWheel_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'rechargeWheel.execValidation',
        menu: ['activity', 'rechargeWheel'],
        kind: 'seed',
        title: '按充值条件造数执行',
        description: '获取后台充值转盘开关和充值条件(0-3档)，按该条件执行一遍完整流程造数，供报表验证用。',
        scriptPath: `${DIR}/rechargeWheelValidation.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '3' },
            { key: 'ITER', label: '每VU迭代数', type: 'text', default: '7' },
            {
                key: 'CONDITION', label: '充值条件(留空=读后台配置)', type: 'select', default: '',
                options: [
                    { value: '', label: '(读后台当前配置)' },
                    { value: '0', label: '0(无需首充)' },
                    { value: '1', label: '1(需首充)' },
                    { value: '2', label: '2(二充)' },
                    { value: '3', label: '3(三充)' },
                ],
            },
        ],
    },
    {
        id: 'rechargeWheel.verifyReport',
        menu: ['activity', 'rechargeWheel'],
        kind: 'verify',
        title: '数据统计报表验证',
        description: '从原始记录自算后台统计报表每个字段，与官方统计报表逐字段对比。是rechargeWheelVerify.js的Node包装器。',
        scriptPath: `${DIR}/rechargeWheelVerifyRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'start', label: '开始日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'end', label: '结束日期(留空=同开始日期)', type: 'date' },
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
