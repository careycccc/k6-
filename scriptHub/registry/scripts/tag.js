// 会员标签体系(tag)：实读盘点后发现只有创建类脚本，没有对应的只读验证
// 脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/tag';

module.exports = [
    {
        id: 'tag.create',
        menu: ['activity', 'tag'],
        kind: 'create',
        title: '创建会员标签体系(普通/基础/组合标签)',
        description: '依次提交三类标签配置：手动标签(土豪/平民/异常玩家，SubmitTags)、基础标签(按充值/提现/VIP/流失天数等条件，SubmitBasicTag)、组合标签(SubmitCompositeTag)，各类配套对应的查询接口(GetPageList/GetBasicTagPageList/GetCompositeTagPageData)核对结果，Submit接口在后台既可新增也可更新标签记录，属于写操作。',
        scriptPath: `${DIR}/createTag_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
