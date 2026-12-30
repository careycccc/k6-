// 系统活动(systemActive)：实读盘点后发现只有创建类脚本，没有对应的只读
// 验证脚本——如实只登记这一条，不编造验证脚本。
//
// EXCLUDE_PAGETYPES 参数来源核实：createSystemActive.js 内 `-e
// EXCLUDE_PAGETYPES=28,29` 用于临时跳过指定 pageType（systemJumpType清单里
// 的跳转入口类型），跳过的pageType"不触碰"其现有后台记录（不新增也不更新），
// 不传则按 systemJumpType 全量清单逐个处理。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/systemActive';

module.exports = [
    {
        id: 'systemActive.create',
        menu: ['activity', 'systemActive'],
        kind: 'create',
        title: '创建系统活动(跳转入口配置)',
        description: '按已启用的语言×systemJumpType跳转入口类型(pageType)逐个处理：上传对应图片后查询现有系统活动(GetPageList)，查到就Update，查不到就Add新建，最后统一UpdateState启用，是真实创建/更新系统活动跳转入口的写操作。脚本内部未传TENANT_ID时会回退到3006，但表单传参会覆盖此默认值并同步切换对应租户的域名配置，避免打到错误商户域名。',
        scriptPath: `${DIR}/createSystemActive_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            {
                key: 'EXCLUDE_PAGETYPES', label: '排除的pageType(逗号分隔，可留空)', type: 'text', default: '',
                required: false,
            },
        ],
    },
];
