// 三级代理(agentL3)：3级代理的"有效邀请达标"判断走的是专属接口族
// /api/AgentL3/*（GetConfig/GetListInviteTaskConfig/GetListRebateLevelRate/
// GetPageListInvitedList），和六级代理(见 agentL6.js)用的 /api/RebateLevel/*
// 返佣报表体系完全是两套互不相关的接口——同样是"代理"，判定规则和数据源都
// 不一样，不要混为一谈。查"下级/整个团队"这一步，3级/6级/通用层级三者倒是
// 共用同一个底层接口 /api/Agent/GetPageListAgentList，只是各自的筛选/截断
// 逻辑不同（agentL3Api.js 的 getAllTeamMembersL3 是从 agentL3Validation.js
// 的 getAllTeamMembers 移植并去掉专属逻辑而来）。
//
// runAgentL3Validation.test.js是通用验证入口；inviteCondition/子目录是
// "有效邀请达标条件+生效游戏"专项，runner.js按--script参数可以跑baseline.js
// (只读基线)或scenarios.js(会改配置+造数据)，这里登记为两个不同的条目，
// --script锁定不同值，分别归到验证/执行两类。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];

module.exports = [
    {
        id: 'agentL3.validation',
        menu: ['agent', 'agentL3'],
        kind: 'verify',
        title: '三级代理验证入口',
        description: '对指定TARGET_UID跑三级代理(AgentL3)规则验证，走/api/AgentL3/*专属接口族(非六级返佣的RebateLevel体系)。',
        scriptPath: 'k6/tests/api/agentL3/runAgentL3Validation.test.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TARGET_UID', label: '目标userId', type: 'text', required: true },
            { key: 'QUERY_BATCH', label: '查询批大小(可选，加大提速)', type: 'text' },
            { key: 'QUERY_GAP', label: '查询间隔秒(可选，加大提速要配QUERY_BATCH)', type: 'text' },
        ],
    },
    {
        id: 'agentL3.inviteConditionBaseline',
        menu: ['agent', 'agentL3'],
        kind: 'verify',
        title: '有效邀请条件·只读基线核对',
        description: '不改任何配置、不造任何数据，读当前配置后对每个直推下级自算该不该有效邀请，与后台isOkInvite逐人比对。是baseline.js的Node包装器(落报告)。',
        scriptPath: 'k6/tests/api/agentL3/inviteCondition/runner.js',
        testCasesPath: 'k6/tests/api/agentL3/inviteValidCondition.testcases.md',
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'agents', label: '上级userId(逗号分隔，必填)', type: 'text', required: true },
            { key: 'script', label: '脚本', type: 'locked', value: 'baseline.js' },
            { key: 'indirect', label: '连间推(L2/L3)一起核对(留空=只核对直推L1)', type: 'text' },
        ],
    },
    {
        id: 'agentL3.inviteConditionScenarios',
        menu: ['agent', 'agentL3'],
        kind: 'seed',
        title: '有效邀请条件·场景验证(会改配置+造数据)',
        description: '按场景改配置→等待生效→建总代造下级→结算后比对isOkInvite，是写操作类的场景化验证(sticky语义：已达标不撤销)。是scenarios.js的Node包装器(落报告)。',
        scriptPath: 'k6/tests/api/agentL3/inviteCondition/runner.js',
        testCasesPath: 'k6/tests/api/agentL3/inviteValidCondition.testcases.md',
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'script', label: '脚本', type: 'locked', value: 'scenarios.js' },
            { key: 'cases', label: '场景编号(逗号分隔，如1,2,3)', type: 'text', required: true },
            { key: 'tag', label: '报告文件名后缀(可选)', type: 'text' },
        ],
    },
];
