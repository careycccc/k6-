// 六级代理/多级返佣(sixearn)：和三级代理(agentL3.js)是完全不同的两套体系——
// 六级返佣判定、查询都走 /api/RebateLevel/*、/api/RebateLevelRate/* 这套接口
// （RebateLevel.test.js），返佣报表口径核对走系统报表③GetListUserRebateLvReport
// （l6AgentReport.test.js），前台对比走GetPromotionData（runSixearn.js的
// verifyPromotion分支）；查"下级/整个团队"这一步底层仍是通用的
// /api/Agent/GetPageListAgentList，和agentL3共用，只是各自上层的筛选/计算逻辑
// （返佣费率 vs 有效邀请达标）完全不同。
//
// multiThread/runner.js是对multiLevelRebate.test.js(17种REBATE_MODE模式)的
// 升级重写——Node调度器+多线程建树/转线/充投提流水线，额外支持mode_3team(3团队
// 场景)+中途追加下级，功能是multiLevelRebate.test.js的超集，这里只注册runner.js
// 这一个入口，不重复登记旧版单脚本(按既定的"有Runner就不重复注册原始脚本"政策)。
// runner.js读的是process.env.XXX(纯环境变量,见multiThread/README_MultiThread.md)，
// 不是--key形式的命令行flag，用的是新加的execMode:'node'+argStyle:'node-env'
// (参数转成子进程环境变量，而不是CLI参数，这个风格是这次新增的，之前只有
// 'k6-env'和'node-flag'两种)。
//
// runSixearn.js是一个"多合一"工具脚本，靠ACTION环境变量切3种完全不同的场景
// (查询返佣明细/前台对比验证/解绑绑定操作)，这里按ACTION拆成3个独立条目，
// 而不是做成一个带select的卡片——因为3种ACTION各自需要的参数字段完全不同
// (放一个表单里会让人搞不清哪些字段对哪个场景生效)，用locked锁死ACTION更清楚。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const SIXEARN_DIR = 'k6/tests/api/sixearn';

// 16(+1)种REBATE_MODE模式速查(摘自 sixearn/REBATE_MODE_GUIDE.md 的"模式速查表")，
// 格式: 绑定前A|绑定前B → 绑定后A|绑定后B。V2=三段式随机分层。
const REBATE_MODE_OPTS = [
    { value: 'mode_3team', label: 'mode_3team(默认·新版3团队：建ABC→各充投→转前邀请→6次互转→转后邀请→全员充投提现+等5分钟验层级)' },
    { value: 'mode1', label: 'mode1(基准：A充投|无 → 无|B充投)' },
    { value: 'mode2', label: 'mode2(双方充投|充投 → 无|无，互换后不操作)' },
    { value: 'mode3', label: 'mode3(A只充值|无 → 无|B充投，验证投注归新团队)' },
    { value: 'mode4', label: 'mode4(无|无 → 充投|充投，先换人再双方充投)' },
    { value: 'mode5', label: 'mode5(A充投|无 → A充投|B充投，换人后A持续充投)' },
    { value: 'mode6', label: 'mode6(只充值|只充值 → 充投|充投，换人后双方补投注)' },
    { value: 'mode7', label: 'mode7(A充投|B只充 → 无|B充投，换人后B补完)' },
    { value: 'mode8', label: 'mode8(与mode1对称：无|B充投 → A充投|无)' },
    { value: 'mode9', label: 'mode9(A(V2)|无 → 无|B(V2)，单侧随机换人)' },
    { value: 'mode10', label: 'mode10(A(V2)|B(V2) → 无|无，双侧随机后互换)' },
    { value: 'mode11', label: 'mode11(A充投|无 → A(V2)|B(V2)，确定换人后引入随机)' },
    { value: 'mode12', label: 'mode12(A(V2)|B只充 → 无|B充投，A随机B半完整)' },
    { value: 'mode13', label: 'mode13(与mode12对称：A只充|B(V2) → A充投|无)' },
    { value: 'mode14', label: 'mode14(A(V2)|B(V2) → A(V2)|B(V2)，全程随机最大不确定性)' },
    { value: 'mode15', label: 'mode15(A充投|B(V2) → A(V2)|B充投，确定与随机交叉)' },
    { value: 'mode16', label: 'mode16(与mode15完全对称)' },
    { value: 'mode17', label: 'mode17(A充投|无 → 无|无，互换后双方静止)' },
];

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'agentL6.multiThreadPipeline',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '多级返佣流水线(推荐·支持17种模式+3团队场景)',
        description: '多线程Node调度器：并发建树→(可选中途追加下级)→单线程解绑绑定转线→多线程并发充值/投注/提现→等待后用verifyAllGeneralAgents核对层级。是multiLevelRebate.test.js的升级版，额外支持mode_3team(3团队)，功能更全不重复注册旧版单脚本。',
        scriptPath: `${SIXEARN_DIR}/multiThread/runner.js`,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3101', options: TENANT_OPTS },
            { key: 'REBATE_MODE', label: '测试模式', type: 'select', default: 'mode_3team', options: REBATE_MODE_OPTS },
            { key: 'TEAM1_TOTAL', label: '团队A人数', type: 'text', default: '10' },
            { key: 'TEAM1_LEVELS', label: '团队A层级数', type: 'text', default: '4' },
            { key: 'TEAM2_TOTAL', label: '团队B人数', type: 'text', default: '15' },
            { key: 'TEAM2_LEVELS', label: '团队B层级数', type: 'text', default: '4' },
            { key: 'TEAM3_TOTAL', label: '团队C人数(仅mode_3team用)', type: 'text', default: '10' },
            { key: 'TEAM3_LEVELS', label: '团队C层级数(仅mode_3team用)', type: 'text', default: '5' },
            { key: 'INACTIVE_RATE', label: 'V2不活跃比例', type: 'text', default: '0.1' },
            { key: 'RECHARGE_ONLY_RATE', label: 'V2只充值比例', type: 'text', default: '0.1' },
            { key: 'ACTION_VUS', label: '充投并发VU数(限流敏感勿调高)', type: 'text', default: '4' },
            { key: 'SWAP_MIN', label: '每次转线最少搬人数', type: 'text', default: '1' },
            { key: 'SWAP_MAX', label: '每次转线最多搬人数', type: 'text', default: '3' },
            { key: 'SWAP_PRE_WAIT', label: '转线前等待秒', type: 'text', default: '5' },
            { key: 'SWAP_POST_WAIT', label: '转线后等待秒', type: 'text', default: '8' },
            { key: 'INVITE_MIN', label: '每波追加下级最少人数(仅mode_3team用)', type: 'text', default: '2' },
            { key: 'INVITE_MAX', label: '每波追加下级最多人数(仅mode_3team用)', type: 'text', default: '5' },
            { key: 'WITHDRAW_RATE', label: '最终充投人群提现概率', type: 'text', default: '0.3' },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台审核出款', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'VERIFY_WAIT_SEC', label: '执行完毕后等待多久再做层级验证(秒)', type: 'text', default: '180' },
            { key: 'SKIP_VERIFY', label: '跳过执行后的层级验证', type: 'select', default: 'false', options: ['false', 'true'] },
        ],
        // 供 scriptHub/server/proxyGate.js 的"预计注册人数超过20人就不走代理"规则
        // 用——mode_3team 下是 A+B+C 三队相加，其余模式只建 A/B 两队(C队默认值
        // 不生效)，所以按 REBATE_MODE 分支判断要不要把 TEAM3_TOTAL 算进去。
        estimateAccountCount: (fv) => {
            const t1 = Number(fv.TEAM1_TOTAL) || 0;
            const t2 = Number(fv.TEAM2_TOTAL) || 0;
            const t3 = (fv.REBATE_MODE === 'mode_3team') ? (Number(fv.TEAM3_TOTAL) || 0) : 0;
            return t1 + t2 + t3;
        },
    },
    {
        id: 'agentL6.multiTeamRandomRebate',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '多团队全随机返佣(无转线)',
        description: '动态建N个团队(不跨团队转线)，按V2比例随机划分不活跃/只充值/充投，充投成员自动执行完整提现生命周期，输出精简报表。如需给某个团队单独配规模，命令行自行加TEAM1_TOTAL/TEAM1_LEVELS等，本表单只覆盖全局默认值。',
        scriptPath: `${SIXEARN_DIR}/multiTeamRandomRebate.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TEAM_COUNT', label: '团队数量', type: 'text', default: '3' },
            { key: 'TEAM_TOTAL', label: '每团队人数(全局默认)', type: 'text', default: '10' },
            { key: 'TEAM_LEVELS', label: '每团队层级数(全局默认)', type: 'text', default: '3' },
            { key: 'INACTIVE_RATE', label: '不活跃比例', type: 'text', default: '0.2' },
            { key: 'RECHARGE_ONLY_RATE', label: '只充值比例', type: 'text', default: '0.2' },
        ],
    },
    {
        id: 'agentL6.distributedForest',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '分布式森林批量建树压测',
        description: '在setup阶段无邀请码注册建全局根节点，default阶段用分布式森林算法让多VU并发挂载下级，形成一棵大规模合法层级树，用于批量造六级代理层级数据。',
        scriptPath: `${SIXEARN_DIR}/distributedForest.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '500' },
            { key: 'TOTAL_USERS', label: '目标总注册人数', type: 'text', default: '10000' },
            { key: 'LEVELS', label: '每VU内部树层级数', type: 'text', default: '5' },
        ],
    },
    {
        id: 'agentL6.multiAgentTransfer',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '单总代转线+随机行为场景',
        description: '对指定总代的下级随机执行"充值/充值投注/先转线后充值/先转线后充值投注/先转线后充值投注提现"等行为组合，验证转线前后返佣归属。',
        scriptPath: `${SIXEARN_DIR}/multiAgentTransfer.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ROOT_UIDS', label: '总代UID(逗号分隔，必填)', type: 'text', required: true },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台审核出款', type: 'select', default: 'false', options: ['false', 'true'] },
        ],
    },
    {
        id: 'agentL6.longRunMultiTenantTransfer',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '长时间多租户转线(含充值/投注/提现)',
        description: '多租户同时跑，每租户注册N个总代、每对总代间互转M次，每次转线前后随机做充值/投注/提现，最后对全员跑V2分层。单个总代可用AGENT{N}_MEMBERS/AGENT{N}_LEVELS单独覆盖人数层级，断点续跑用ROOT_UIDS_<租户ID>，这些高级用法本表单未覆盖，详见脚本头注释。',
        scriptPath: `${SIXEARN_DIR}/longRunMultiTenantTransfer.test.js`,
        params: [
            { key: 'TENANT_IDS', label: '租户ID列表(逗号分隔)', type: 'text', required: true, default: '3004' },
            { key: 'AGENTS_PER_TENANT', label: '每租户总代数', type: 'text', default: '3' },
            { key: 'MEMBERS_PER_AGENT', label: '每总代默认人数', type: 'text', default: '100' },
            { key: 'LEVELS_PER_AGENT', label: '每总代默认层级数', type: 'text', default: '8' },
            { key: 'TRANSFERS_PER_PAIR', label: '每对总代互转次数', type: 'text', default: '3' },
            { key: 'INACTIVE_RATE', label: '不活跃比例', type: 'text', default: '0.2' },
            { key: 'RECHARGE_ONLY_RATE', label: '只充值比例', type: 'text', default: '0.2' },
            { key: 'MAX_RECHARGE_BEFORE', label: '转线前最多充值次数', type: 'text', default: '3' },
            { key: 'MAX_RECHARGE_AFTER', label: '转线后最多充值次数', type: 'text', default: '3' },
            { key: 'MAX_BET_BEFORE', label: '转线前最多投注次数', type: 'text', default: '3' },
            { key: 'MAX_BET_AFTER', label: '转线后最多投注次数', type: 'text', default: '3' },
            { key: 'ENABLE_WITHDRAW', label: '是否触发提现', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台审核出款', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'MAX_WITHDRAW_BEFORE', label: '转线前最多提现次数', type: 'text', default: '1' },
            { key: 'MAX_WITHDRAW_AFTER', label: '转线后最多提现次数', type: 'text', default: '1' },
        ],
    },
    {
        id: 'agentL6.longRunMultiTenantTransferOnly',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '长时间多租户纯转线(无充值/投注)',
        description: '和上面"含充值/投注/提现"版本同一套多租户/总代互转骨架，但每次转线不触发任何充值投注行为，只测转线本身的层级正确性，跑得更快。',
        scriptPath: `${SIXEARN_DIR}/longRunMultiTenantTransferOnly.test.js`,
        params: [
            { key: 'TENANT_IDS', label: '租户ID列表(逗号分隔)', type: 'text', required: true, default: '3004' },
            { key: 'AGENTS_PER_TENANT', label: '每租户总代数', type: 'text', default: '3' },
            { key: 'MEMBERS_PER_AGENT', label: '每总代默认人数', type: 'text', default: '100' },
            { key: 'LEVELS_PER_AGENT', label: '每总代默认层级数', type: 'text', default: '8' },
            { key: 'TRANSFERS_PER_PAIR', label: '每对总代互转次数', type: 'text', default: '3' },
        ],
    },
    {
        id: 'agentL6.bundearnOps',
        menu: ['agent', 'agentL6'],
        kind: 'seed',
        title: '手动解绑+重新绑定代理关系',
        description: '把指定账号从当前团队解绑、再用新邀请码绑定到另一个团队，打印解绑前后的金字塔团队结构对比图。用于手动准备"转线类"测试数据，或修复代理套娃(死循环绑定)问题。是runSixearn.js的ACTION=bundearn分支。',
        scriptPath: 'k6/tests/api/script/runSixearn.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACTION', label: '场景(固定)', type: 'locked', value: 'bundearn' },
            { key: 'UNBIND_UID', label: '要解绑的账号UID', type: 'text', required: true },
            { key: 'BIND_INVITE_CODE', label: '要绑定到的新邀请码', type: 'text', required: true },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'agentL6.report',
        menu: ['agent', 'agentL6'],
        kind: 'verify',
        title: '六级代理返佣报表口径核对',
        description: '核对系统报表③(GetListUserRebateLvReport)"有效投注(或投注额)×费率=返佣"的统计口径，是六级代理专属的RebateLevel/RebateLevelRate接口验证，和3级代理的AgentL3接口不是一回事。',
        scriptPath: `${SIXEARN_DIR}/l6AgentReport.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'UID', label: '总代UID', type: 'text', required: true },
            { key: 'START_DATE', label: '目标日期(可选，不传=昨天)', type: 'date' },
        ],
    },
    {
        id: 'agentL6.querySubAccounts',
        menu: ['agent', 'agentL6'],
        kind: 'verify',
        title: '查询下级返佣计算明细(后台自算)',
        description: '查询指定UID全部下级的返佣计算明细(后台自己按规则算一遍，当参考值打印出来，不是和官方报表比对——口径比对用"六级代理返佣报表口径核对")。是runSixearn.js的默认(无ACTION)分支。',
        scriptPath: 'k6/tests/api/script/runSixearn.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TARGET_UID', label: '目标总代UID', type: 'text', required: true, default: '135833' },
        ],
    },
    {
        id: 'agentL6.verifyPromotion',
        menu: ['agent', 'agentL6'],
        kind: 'verify',
        title: '前台返佣数据对比验证',
        description: '先跑后台返佣计算打印明细，再跑前台GetPromotionData接口对比，含yesterdayTotalCommission自动比对——前后台一起验，和纯后台自算的"查询下级返佣计算明细"不同维度。是runSixearn.js的ACTION=verifyPromotion分支。',
        scriptPath: 'k6/tests/api/script/runSixearn.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACTION', label: '场景(固定)', type: 'locked', value: 'verifyPromotion' },
            { key: 'TARGET_UID', label: '目标总代UID', type: 'text', required: true, default: '135833' },
        ],
    },
];
