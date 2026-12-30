/**
 * 邀请转盘(inviteTurntable) —— 参数来自对 k6/tests/api/activity/inviteTurntable/
 * 目录的实读盘点(非凭记忆)。目录下大量脚本有"Node包装器(跑k6+汇总打印)"和它
 * 包装的"真正k6脚本"成对出现——本次只登记 Node 包装器(execMode:'node')作为
 * 主入口(输出更友好、是项目约定的推荐用法)，不重复登记其包装的底层k6脚本，
 * 避免列表里出现大量功能重复的卡片；只有找不到对应包装器的才直接登记k6脚本本身。
 *
 * auditProbe.js(临时排查脚本，文件头写"用完删")已排除，不登记。
 */

const DIR = 'k6/tests/api/activity/inviteTurntable';
const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];

module.exports = [
    // ------------------------- 创建 -------------------------
    {
        id: 'inviteWheel.create',
        menu: ['activity', 'inviteWheel'],
        kind: 'create',
        title: '创建邀请转盘活动',
        description: '后台登录后创建/检查并配置邀请转盘活动设置。',
        scriptPath: `${DIR}/createInviteTurntable_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'inviteWheel.agentFullNotifyFlow',
        menu: ['activity', 'inviteWheel'],
        kind: 'seed',
        title: '总代全链路造数(触发后台通知)',
        description: '一次跑完总代注册→开转盘→邀请下级充值→转盘提现→自充值投注→提现申请→后台出款全链路，用于触发后台多种自动通知。',
        scriptPath: `${DIR}/agentFullNotifyFlow.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'SUB_COUNT', label: '下级数量', type: 'text', default: '3' },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '是否后台自动审核(0/1)', type: 'select', default: '1', options: ['1', '0'] },
            { key: 'DRY', label: '仅加载预检(=1)', type: 'select', default: '', options: [{ value: '', label: '否(真实跑)' }, { value: '1', label: '是(仅预检)' }] },
        ],
    },
    {
        id: 'inviteWheel.dailyGrowth',
        menu: ['activity', 'inviteWheel'],
        kind: 'seed',
        title: '每日造数(新注册+留存复参与)',
        description: '新注册总代走完整邀请转盘流程 + 老账号按概率登录/重新参与，自动把账号状态落盘。是inviteWheelRetention.day.js的Node包装器。参数已对照 inviteWheelRunner.js 头部注释 + __ENV 读取点逐个核实补全(2026-12-10)；底层k6脚本本身还支持 VU_GAP/MAX_REG_ATTEMPTS 两个参数，但 runner 没有做对应的 --flag 透传(parseArgs/envs 组装里都没有这两项)，无法通过本表单配置，只能走k6脚本内置默认值(1秒错峰/最多重试3次)——这是runner本身的限制，不是本次登记遗漏。',
        scriptPath: `${DIR}/inviteWheelRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'agents', label: '总代个数(留空=1~3随机)', type: 'text', default: '', required: false },
            { key: 'subs', label: '每总代下级数', type: 'text', default: '3' },
            { key: 'rounds', label: '轮数', type: 'text', default: '2' },
            { key: 'retention-vus', label: '老账号留存检查并发VU数', type: 'text', default: '5', required: false },
            { key: 'country', label: '手机号区号(留空=按租户默认)', type: 'text', default: '', required: false },
            { key: 'login-rate', label: '老账号登录概率(0~1)', type: 'text', default: '0.72', required: false },
            { key: 'reparticipate-rate', label: '登录后重新走完整流程概率(0~1)', type: 'text', default: '0.20', required: false },
            { key: 'fission-rate', label: '下级裂变参与概率(0~1，只转一次轮盘不递归)', type: 'text', default: '0.5', required: false },
            {
                key: 'skip-register', label: '是否跳过新总代造数(只做老账号留存检查)', type: 'select', default: '', required: false,
                // ⚠️ "否"这个选项的 value 必须是空字符串，不能是 'false'：node-flag 风格下
                // runner.js 的 buildEnvArgs 只在值非空时才会拼 --skip-register <val>；而
                // inviteWheelRunner.js 自己的 parseArgs 对"存在的 --flag"一律按 !!字符串
                // 判真假——传 --skip-register false 这个 'false' 字符串本身是truthy，会被
                // 误判成"要跳过"。空字符串让 buildEnvArgs 直接不传这个 flag，才是真正的"否"。
                options: [{ value: '', label: '否(默认，正常执行)' }, { value: '1', label: '是(跳过，只做老账号留存检查)' }],
            },
            {
                key: 'skip-retention', label: '是否跳过老账号留存检查(只做新总代造数)', type: 'select', default: '', required: false,
                options: [{ value: '', label: '否(默认，正常执行)' }, { value: '1', label: '是(跳过，只做新总代造数)' }],
            },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'inviteWheel.verifyFullFlow',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '完整流程验证',
        description: '验证邀请转盘活动完整流程：总代注册→开礼物盒→转盘→拿邀请码→邀请下级→下级充值→提现。',
        scriptPath: `${DIR}/verifyInviteTurntable.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'GENERAL_AGENT_COUNT', label: '总代数量', type: 'text', default: '1' },
            { key: 'SUB_MIN_NUMBER', label: '下级数(下限)', type: 'text', default: '2' },
            { key: 'SUB_MAX_NUMBER', label: '下级数(上限)', type: 'text', default: '5' },
        ],
    },
    {
        id: 'inviteWheel.verifyManualSpin',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '手动旋转验证',
        description: '验证后台InviteAutoRotate关闭后，手动触发旋转的3种策略(A/B/C)是否被后端正确处理。',
        scriptPath: `${DIR}/verifyInviteTurntableManualSpin.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'WHEEL_NUMBER', label: '转盘编号', type: 'text', default: '9' },
        ],
    },
    {
        id: 'inviteWheel.verifySameDeviceInvite',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '同设备邀请计次验证',
        description: '验证同设备并发注册/跨轮复用设备/总代设备自刷三种场景下，邀请次数是否只计一次。',
        scriptPath: `${DIR}/verifySameDeviceInvite.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            {
                key: 'TEST_MODE', label: '测试模式', type: 'select', default: 'concurrent',
                options: [
                    { value: 'concurrent', label: 'concurrent(并发注册)' },
                    { value: 'cross_round', label: 'cross_round(跨轮复用设备)' },
                    { value: 'agent_device', label: 'agent_device(总代设备自刷)' },
                ],
            },
        ],
    },
    {
        id: 'inviteWheel.dailyGrantVerify',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '每日00点免费次数发放验证',
        description: '验证邀请转盘"每天00点免费次数发放"是否成功，循环轮询直至命中或超时。是inviteWheelDailyGrantVerify.js的Node包装器。',
        scriptPath: `${DIR}/inviteWheelDailyGrantRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        // 代理白名单(2026-12-25)：该Runner实际spawn的inviteWheelDailyGrantVerify.js
        // 只走会员前台接口(查邀请转盘次数)，不含任何后台登录/后台域名，已核实可走代理。
        proxyAllowed: true,
        params: [
            { key: 'phone', label: '手机号', type: 'text', required: true },
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'wait-midnight', label: '等待跨午夜(1/0)', type: 'select', default: '0', options: ['0', '1'] },
        ],
    },
    {
        id: 'inviteWheel.retentionLoginVerify',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '真实留存核验(按登录日志)',
        description: '以后台登录日志(非本地文件)判定真实留存，计算次日/三日留存。是retentionLoginVerify.js的Node包装器。',
        scriptPath: `${DIR}/retentionLoginRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'inviteWheel.auditG3',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '出款审核·条件组三(新增)批次验证',
        description: '出款自动审核"通过规则条件组三(新增)"分批改规则→等待→并发跑用例，跑完自动恢复原始配置。是auditG3Verify.js的Node包装器。',
        scriptPath: `${DIR}/auditG3Runner.js`,
        testCasesPath: `${DIR}/auditG3TestCases.md`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            {
                key: 'batches', label: '批次(逗号分隔，留空=全部)', type: 'text', default: '',
            },
        ],
    },
    {
        id: 'inviteWheel.auditRule',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '出款审核·通过规则(含累计组二)验证',
        description: '验证出款自动审核"通过规则(含累计组二)"是否按渠道+轮次匹配规则正确通过/拒绝。是auditRuleVerify.js的Node包装器。',
        scriptPath: `${DIR}/auditRuleRunner.js`,
        testCasesPath: `${DIR}/withdrawAuditTestGuide.md`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'cases', label: '用例(逗号分隔，留空=默认)', type: 'text', default: '' },
        ],
    },
    {
        id: 'inviteWheel.audit',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '出款自动审核用例验证',
        description: '按CASE驱动造总代→开转盘→邀请下级→充值→提现→等待自动审核，验证审核结果是否符合预期。是auditVerify.js的Node包装器。',
        scriptPath: `${DIR}/auditRunner.js`,
        testCasesPath: `${DIR}/withdrawAuditTestGuide.md`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            {
                key: 'suite', label: '用例套件', type: 'select', default: 'reject',
                options: [
                    { value: 'reject', label: 'reject(R1/R2/R3/R5·拒绝类)' },
                    { value: 'pass', label: 'pass(P0/P1_ok/P1_ok_sub/P1_fail/P2_ok/P2_fail·通过类)' },
                    { value: 'combo', label: 'combo(C_priority/C_downgrade·组合类)' },
                ],
            },
        ],
    },
    {
        id: 'inviteWheel.auditFP',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '出款审核·浏览器指纹拒绝规则验证(需求2142，R7/R8)',
        description: '固化6条用例，验证出款自动审核"同浏览器指纹关联数≥X(R7)"/"同IP且同浏览器指纹(R8)"两条拒绝规则：FP_self_reject(总代自己共享指纹)、FP_subs_reject(被邀请人间共享)、FP_stranger_noeffect(与路人共享不应误伤)、FP_all_distinct_pass(各自独立指纹对照组)、FP_all_empty_pass(空指纹豁免)、FP_diff_ip_same_fp_pass(同指纹不同IP，需要代理，默认不跑)。此前只在同项目Go参照版(k6-go)验证过，这是第一次移植进本JS项目。⚠️每条用例要求的后台规则开关状态不同，运行前先看报表里的"后台要求"提示手动配好；多条连续跑时每条前会暂停等你确认已切换开关。是auditFPVerify.js的Node包装器，会真实注册账号(部分走指纹覆盖)+充值+提现。',
        scriptPath: `${DIR}/auditFPRunner.js`,
        testCasesPath: `${DIR}/withdrawAuditTestGuide.md`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'cases', label: '用例(逗号分隔，留空=跑5个单段式用例，不含需要代理的那条)', type: 'text', default: '' },
            { key: 'fp-threshold', label: '后台"同浏览器指纹关联数≥X"阈值(3004=2，3101UAT=3，按实际配置传)', type: 'text', default: '2' },
            { key: 'proxy', label: 'HTTP代理地址(仅FP_diff_ip_same_fp_pass需要，如http://127.0.0.1:10808；留空则该用例自动跳过)', type: 'text', default: '' },
            { key: 'audit-wait', label: '自动审核等待秒数(比普通用例更宽松，默认300)', type: 'text', default: '300' },
        ],
    },
    {
        id: 'inviteWheel.withdrawConcurrent',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '并发提现竞态验证',
        description: '多个VU同时对同一总代发起提现，验证是否存在并发竞态导致重复提现。是withdrawConcurrentVerify.js的Node包装器。',
        scriptPath: `${DIR}/withdrawConcurrentRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'conc', label: '并发数', type: 'text', default: '5' },
        ],
    },
    {
        id: 'inviteWheel.withdrawTwice',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '二次提现(防重放)验证',
        description: '相同payload重放一次提现，验证第二次是否被正确拒绝(防重复提现/防重放)。是withdrawTwiceVerify.js的Node包装器。',
        scriptPath: `${DIR}/withdrawTwiceRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'inviteWheel.withdrawTwiceRounds',
        menu: ['activity', 'inviteWheel'],
        kind: 'verify',
        title: '多轮重复提现验证',
        description: '同一总代多轮，每轮提现成功后用完全相同payload再提现一次，验证重复提现防护。是withdrawTwiceRoundsVerify.js的Node包装器。',
        scriptPath: `${DIR}/withdrawTwiceRoundsRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'rounds', label: '轮数', type: 'text', default: '2' },
        ],
    },
];
