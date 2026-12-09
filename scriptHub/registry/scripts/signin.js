/**
 * 每日签到相关脚本的注册表条目。
 *
 * 每一项都是对应 k6 脚本参数的"元数据"，由 server/runner.js 转成
 * `-e KEY=VAL` 传给 k6；前端按这份数据自动渲染参数表单，加脚本只需要
 * 在这个数组（或新文件）里加一项，不用改 server/ 或 public/ 代码。
 *
 * 参数 type 说明：
 *   - 'select'：下拉框。options 可以是字符串数组，也可以是 {value,label} 数组。
 *   - 'locked'：固定值，表单里只读展示（通常是脚本内部已经硬编码校验的值，
 *     传别的值脚本会直接报错退出），但仍然会作为 -e KEY=VAL 传给 k6。
 *   - 'date'：日期选择器，值按 YYYY-MM-DD 传。
 *
 * 字段来源核实说明（写在这里避免以后忘记为什么这么配）：
 *   - typeRoutingVerify3004.js / vipDowngradeCrossDayProbe.js 脚本体里
 *     `if (__ENV.TENANT_ID !== TENANT_ID)` 会严格校验传入值必须等于脚本内部
 *     硬编码的 '3004'，否则 logger.error 并直接 return，所以这里锁死成
 *     locked，不给用户乱填的机会。
 *   - expiredForfeitVerify.js 虽然没有做严格相等校验（只判断非空），但脚本
 *     里的账号(912026112323)/userId(171293)/充值金额都是写死给 3004 商户的，
 *     传别的租户没有意义，同样锁死成 3004。
 *   - seedAccounts.js / dailyRoutineAdvance.js 支持的租户集合核实自
 *     accountRoles.js 注释："3003(100019)/3006(100017)/3007(100018)三个商户
 *     的新类型活动都已经建好...原来只覆盖3004的10个角色"——即这两个脚本目前
 *     只对 3003/3004/3006/3007 四个商户有意义。
 *   - createFreeWeekly3003/3006/3007.js 内部各自把 TENANT_ID 写死成常量
 *     （3003/3006/3007），不读 __ENV.TENANT_ID，所以这三个条目没有任何
 *     可配置参数，locked 字段只是用于前端展示"这个脚本固定打哪个商户"。
 */

const SUITE_DIR = 'k6/tests/api/activity/signin/freeWeeklySuite';

module.exports = [
    // ------------------------- 执行/造数类 -------------------------
    {
        id: 'signin.createFreeWeekly3003',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3003每日签到活动',
        description: '管理端API创建「免费+充值-按自然周」新类型签到活动，固定打3003商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3003.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3003' },
        ],
    },
    {
        id: 'signin.createFreeWeekly3006',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3006每日签到活动',
        description: '管理端API创建「新类型-缺口覆盖」签到活动，固定打3006商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
        ],
    },
    {
        id: 'signin.createFreeWeekly3007',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3007每日签到活动',
        description: '管理端API创建每日签到活动，固定打3007商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3007.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3007' },
        ],
    },
    {
        id: 'signin.seedAccounts',
        menu: ['activity', 'signin'],
        kind: 'seed',
        title: '批量注册测试账号(Day1)',
        description: '按角色矩阵一次性注册/复用本轮全部测试账号，并把VIP充到各自目标等级。',
        scriptPath: `${SUITE_DIR}/seedAccounts.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            {
                key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004',
                options: ['3003', '3004', '3006', '3007'],
            },
        ],
    },
    {
        id: 'signin.dailyRoutineAdvance',
        menu: ['activity', 'signin'],
        kind: 'seed',
        title: '每日常规推进',
        description: '对核心角色账号逐个补齐"今天该做的事"（签到/领milestone/领premium），可安全每天重跑。',
        scriptPath: `${SUITE_DIR}/dailyRoutineAdvance.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            {
                key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004',
                options: ['3003', '3004', '3006', '3007'],
            },
        ],
    },
    // ------------------------- 验证类 -------------------------
    {
        id: 'signin.typeRoutingVerify3004',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '3004新/老类型签到路由验证',
        description: 'VIP跨越新/老类型活动门槛时的路由归属验证，分day1/day2/nextcycle三阶段跑。',
        scriptPath: `${SUITE_DIR}/typeRoutingVerify3004.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'day1',
                options: [
                    { value: 'day1', label: 'day1（今天：注册账号 + 第1天全部用例）' },
                    { value: 'day2', label: 'day2（次日：请求新类型应失败 + 观察老类型第2天）' },
                    { value: 'nextcycle', label: 'nextcycle（老类型周期结束后：验证是否按VIP改派新类型）' },
                ],
            },
        ],
    },
    {
        id: 'signin.vipDowngradeCrossDayProbe',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: 'VIP降级跨天归属探测',
        description: '用VIP锁定/解锁接口模拟VIP降级，验证"今天签到归属"是否要等到第二天才按新VIP重算。',
        scriptPath: `${SUITE_DIR}/vipDowngradeCrossDayProbe.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'existing',
                options: [
                    { value: 'existing', label: 'existing（推荐：复用已有账号，锁定+解锁VIP后立即复测）' },
                    { value: 'tomorrow', label: 'tomorrow（次日：查归属是否已切回老活动）' },
                    { value: 'today', label: 'today（已验证此路不通，仅作参考，不建议使用）' },
                ],
            },
        ],
    },
    {
        id: 'signin.expiredForfeitVerify',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '充值加赠过期作废验证',
        description: '验证充值加赠奖励达标后故意不领取，过了当天expireTime是否真的作废。固定用专用对照账号912026112323，两阶段隔天运行。',
        scriptPath: `${SUITE_DIR}/expiredForfeitVerify.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'seed',
                options: [
                    { value: 'seed', label: 'seed（今天：充值触发待领取档位，故意不领）' },
                    { value: 'verify', label: 'verify（明天：重查状态 + 尝试领取，应失败）' },
                ],
            },
        ],
    },
];
