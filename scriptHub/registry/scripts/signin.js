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
 *   - createInheritanceTestActivities3006.js 同理内部 const TENANT_ID = 3006
 *     写死，不读 __ENV，头部注释的 "-e TENANT_ID=3006" 只是约定格式不影响
 *     实际执行；vipSegmentInheritanceVerify3006.js 则相反——脚本体里
 *     `if (__ENV.TENANT_ID !== TENANT_ID)` 会严格校验，和 typeRoutingVerify3004
 *     一样必须锁死成 3006。这两个脚本 2026-12-10 由另一个并行会话
 *     （分支 claude/pensive-shaw-7362cd）新增，登记当天脚本文件还没合并到
 *     本分支，曾短暂标过 runnable:false；该分支已 cherry-pick 进
 *     feature/viz-integration-v2 并 merge 进本分支(commit 310a355f /
 *     62564e01)，现在可以正常执行了。
 *   - testCasesPath 统一指向同一份 TESTCASES.md，不为单个脚本另起一份用例
 *     摘要文档：这份文件本身由负责 freeWeeklySuite 业务开发的会话持续维护
 *     （包括本次两个新脚本对应的"10.11节"），scriptHub 只负责引用，不复制
 *     一份出来维护——避免制造第二份容易分叉不同步的拷贝。
 *   - testCaseSections（可选）：用户2026-12-10反馈"不同脚本的查看用例内容完全
 *     一样"——根因是上面这条("统一指向同一份文件")本身没问题，但之前"查看
 *     用例"只原样渲染 testcaseParser.js 解析出的"五、测试用例清单"(A~I，9组
 *     114条，这是整个套件的通用设计用例，天然所有脚本共享，不该拆开)，完全没
 *     有体现"九/十"章节里按日期记录的、各脚本专属的补测过程(比如10.3节专门讲
 *     typeRoutingVerify3004.js)。逐节通读过TESTCASES.md"九、十"章节全文后，
 *     确认哪些脚本能明确对应到一个或几个章节标题(不是瞎猜/关键词模糊匹配)：
 *     typeRoutingVerify3004→10.3/10.3b/10.10，vipDowngradeCrossDayProbe→
 *     10.3b/10.7，dailyRoutineAdvance→10.7/10.8，expiredForfeitVerify→10.8b，
 *     createInheritanceTestActivities3006/vipSegmentInheritanceVerify3006→
 *     10.11。其余4个脚本(createFreeWeekly3003/3006/3007、seedAccounts)在文档
 *     里只是被各章节表格/段落顺带提及，没有一个标题"属于"它们，如实不配置这
 *     个字段，继续展示通用清单，不为了凑格式编一个不准确的章节映射。
 *     server/testcaseParser.js 的 extractRawSections() 按这里声明的标题关键词
 *     原样截取对应章节的 Markdown 原文（不强行拆成 caseId/字段，这些补测记录
 *     本来就是叙述文字+非标准表格，硬拆等于编造原文没有的格式）。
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
        id: 'signin.createInheritanceTestActivities3006',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3006 VIP段继承验证专属活动',
        description: '为"同类型(免费+充值-按自然周)跨VIP段进度继承"需求新建两个干净的专属活动：VIP5专属(临时)/VIP10专属(临时)，7天门槛都直接等于目标VIP本身，避开3006现有活动的VIP段占用，不干扰其它测试。已跑过一次，创建了activityId=100029(VIP5)/100030(VIP10)，配合下面的 vipSegmentInheritanceVerify3006 使用，一般不需要重跑。',
        scriptPath: `${SUITE_DIR}/createInheritanceTestActivities3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.11 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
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
        testCaseSections: ['10.7 ', '10.8 '],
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
        testCaseSections: ['10.3 ', '10.3b ', '10.10 '],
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
        testCaseSections: ['10.3b ', '10.7 '],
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
        testCaseSections: ['10.8b '],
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
    {
        id: 'signin.vipSegmentInheritanceVerify3006',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '3006同类型跨VIP段进度继承验证',
        description: '验证"免费+充值-按自然周"同一类型内，VIP段从5切到10(活动100029→100030)时签到/累计里程碑进度是否继承。day1注册新账号+锁VIP=5(今天锁，预期次日生效，不签到)；day2~day4在活动100029连续签到(day4触发3天累计里程碑，故意不领，签到后立即锁VIP=10)；day5(核心验证)核对VIP是否已变10、是否路由到活动100030、已签天数/里程碑是否继承；day6可选，交叉验证累计天数是继承延续计数还是独立重计数。day2起必须带上day1日志里打印的ACCOUNT/USER_ID(同一账号贯穿全程)，这是个跨多天手动推进的脚本，不是一次性跑完的。',
        scriptPath: `${SUITE_DIR}/vipSegmentInheritanceVerify3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.11 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'day1',
                options: [
                    { value: 'day1', label: 'day1（今天：注册新账号+锁VIP=5，不签到，预期次日才真正生效）' },
                    { value: 'day2', label: 'day2（次日：VIP应已变5，活动100029签到第1天）' },
                    { value: 'day3', label: 'day3（次日：活动100029签到第2天）' },
                    { value: 'day4', label: 'day4（次日：活动100029签到第3天·触发3天里程碑故意不领，签到后立即锁VIP=10）' },
                    { value: 'day5', label: 'day5（次日·核心验证：VIP应变10，核对是否路由到活动100030且继承进度）' },
                    { value: 'day6', label: 'day6（可选：继续观察累计天数是继承延续计数还是独立重计数）' },
                ],
            },
            { key: 'ACCOUNT', label: '账号(day2起必填，取day1日志里打印的手机号)', type: 'text', default: '', required: false },
            { key: 'PASSWORD', label: '密码', type: 'text', default: 'qwer1234', required: false },
            { key: 'USER_ID', label: '用户ID(day2起必填，取day1日志里打印的userId)', type: 'text', default: '', required: false },
        ],
    },
];
