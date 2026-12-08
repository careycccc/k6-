// 工单(workOrderSuite)：实读盘点后发现没有专门的"创建活动"脚本
// (工单是会员发起，不是后台配置出来的活动)，只有执行/造数和验证两段。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'];
const DIR = 'k6/tests/api/activity/workOrderSuite';

module.exports = [
    {
        id: 'workOrder.submitOnly',
        menu: ['activity', 'workOrder'],
        kind: 'seed',
        title: '纯提交版工单测试',
        description: '只触发前台工单申请，无后台审核、无客服回复(比全流程版少了客服处理和等待清空两个阶段)。',
        scriptPath: `${DIR}/runWorkOrderSubmitOnly.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT_COUNT', label: '账号数量', type: 'text', default: '1' },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '1' },
            { key: 'ITERATIONS', label: '迭代数', type: 'text', default: '1' },
            {
                key: 'TRIGGER_MODE', label: '触发模式', type: 'select', default: 'all',
                options: [{ value: 'login', label: 'login(已登录)' }, { value: 'nologin', label: 'nologin(未登录)' }, { value: 'all', label: 'all(两者都测)' }],
            },
            {
                key: 'PERF_PRESET', label: '性能阈值档位', type: 'select', default: 'normal',
                options: [{ value: 'strict', label: 'strict(严格)' }, { value: 'normal', label: 'normal(常规)' }, { value: 'relaxed', label: 'relaxed(宽松)' }],
            },
        ],
    },
    {
        id: 'workOrder.full',
        menu: ['activity', 'workOrder'],
        kind: 'verify',
        title: '全流程主测试(含客服处理)',
        description: '工单发起+客服处理+多轮等待清空的工单全流程主入口(多线程+多轮)，带性能阈值校验。',
        scriptPath: `${DIR}/runWorkOrderFull.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT_COUNT', label: '账号数量', type: 'text', default: '1' },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '1' },
            { key: 'ITERATIONS', label: '迭代数', type: 'text', default: '1' },
            { key: 'IS_MAIN_ADMIN', label: '是否用主管理员账号', type: 'select', default: 'true', options: ['true', 'false'] },
            {
                key: 'TRIGGER_MODE', label: '触发模式', type: 'select', default: 'all',
                options: [{ value: 'login', label: 'login' }, { value: 'nologin', label: 'nologin' }, { value: 'all', label: 'all' }],
            },
            {
                key: 'PERF_PRESET', label: '性能阈值档位', type: 'select', default: 'normal',
                options: [{ value: 'strict', label: 'strict(严格)' }, { value: 'normal', label: 'normal(常规)' }, { value: 'relaxed', label: 'relaxed(宽松)' }],
            },
        ],
    },
    {
        id: 'workOrder.depositRepeat',
        menu: ['activity', 'workOrder'],
        kind: 'verify',
        title: '充值工单重复提交验证',
        description: '对有Wait状态USDT/BankCard充值记录的会员提交工单，等待后用相同payload再提交一次，验证是否被正确拒绝重复提交。是depositWorkOrderRepeatVerify.js的Node包装器。',
        scriptPath: `${DIR}/depositWorkOrderRepeatRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'account', label: '会员账号(手机号)', type: 'text', required: true },
            { key: 'wait', label: '等待秒数', type: 'text', default: '180' },
        ],
    },
];
