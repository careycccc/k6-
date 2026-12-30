// 集团充提报表核对(groupRechargeWithdrawReport)：三个均为Node编排器，
// 内部各自spawn多个k6进程(按商户并行)。本模块没有"创建活动"概念
// (集团报表是统计口径核对，不是运营活动)，只有执行/造数和验证两段。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/groupRechargeWithdrawReport';

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'groupReport.accountSeed',
        menu: ['report', 'groupReport'],
        kind: 'seed',
        title: '造数(单次，并行多商户)',
        description: '并行spawn多个商户进程各自登录造账号+充提数据，落盘到state/accounts_<tenantId>.ndjson(新建覆盖，非累计)。',
        scriptPath: `${DIR}/accountSeedRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenants', label: '商户列表(逗号分隔，留空=3004,3006,3007)', type: 'text' },
            { key: 'account-count', label: '每商户固定账号数(留空=15-25随机)', type: 'text' },
        ],
    },
    {
        id: 'groupReport.dailyRunner',
        menu: ['report', 'groupReport'],
        kind: 'seed',
        title: '多天衰减系列·每日调度',
        description: '自动判断"今天是第几天"，按衰减规律推进新增/钓老会员人数，合并写入累计状态表(与一次性造数不同，这个是增量合并)。',
        scriptPath: `${DIR}/dailyRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'total-days', label: '系列总天数', type: 'text', default: '5' },
            { key: 'tenants', label: '商户列表(逗号分隔，留空=3004,3006,3007)', type: 'text' },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'groupReport.verify',
        menu: ['report', 'groupReport'],
        kind: 'verify',
        title: '本地聚合 vs 集团报表核对',
        description: '并行spawn各商户本地聚合+集团报表查询，逐字段对比(amount类容差比较，数量类精确相等)。是verifyLocalTenant.day.js+verifyGroupAdmin.day.js的Node编排器。',
        scriptPath: `${DIR}/verifyReportRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'start', label: '开始日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'end', label: '结束日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'tenants', label: '商户列表(逗号分隔，留空=3004,3006,3007)', type: 'text' },
            { key: 'retry', label: '对不上时重试次数', type: 'text', default: '1' },
            { key: 'retry-wait-min', label: '重试等待分钟数', type: 'text', default: '20' },
        ],
    },
];
