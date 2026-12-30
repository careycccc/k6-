// 代理层级(agentHierarchy)：纯只读验证，不造数、不改数据，没有创建/执行类脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/agentHierarchy';

module.exports = [
    {
        id: 'agentHierarchy.single',
        menu: ['agent', 'hierarchy'],
        kind: 'verify',
        title: '单总代层级+转线验证',
        description: '以指定userId为根验其子树(直属数量/层级/递归总数)，并验证当天转入本团队的会员新层级是否正确。',
        scriptPath: `${DIR}/agentHierarchyValidation.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '后台userId(总代或某层级代理)', type: 'text', required: true },
            { key: 'TIME_FROM', label: '转线起始时间(ms，留空=今天00:00)', type: 'text' },
            { key: 'TIME_TO', label: '转线结束时间(ms，留空=今天23:59)', type: 'text' },
        ],
    },
    {
        id: 'agentHierarchy.allGeneral',
        menu: ['agent', 'hierarchy'],
        kind: 'verify',
        title: '全部总代批量验证+野生总代扫描',
        description: '验证ROOT_IDS指定的总代集合∪当天转线遗留的"野生总代"(解绑态未绑回团队)，批量跑层级+转线核对。',
        scriptPath: `${DIR}/verifyAllGeneralAgents.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3006', options: TENANT_OPTS },
            { key: 'ROOT_IDS', label: '总代userId列表(逗号分隔)', type: 'text', required: true },
            { key: 'TIME_FROM', label: '转线起始时间(ms，留空=今天00:00)', type: 'text' },
            { key: 'TIME_TO', label: '转线结束时间(ms，留空=今天23:59)', type: 'text' },
        ],
    },
];
