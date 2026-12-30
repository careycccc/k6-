// 数据导出(memberExport)：报表管理下的二级菜单。目前只有"连续登录且未充值会员"
// 这一个按业务场景导出会员名单的专项验证工具，纯只读集合运算，不涉及"创建活动"。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/memberExport';

module.exports = [
    {
        id: 'memberExport.continuousLoginNoRechargeVerify',
        menu: ['report', 'memberExport'],
        kind: 'verify',
        title: '「连续登录且未充值会员」名单验证',
        description: '纯只读集合运算，不发起任何注册/充值/提现等写操作。统计区间=以商户时区"昨天"为最后一天向前取DAYS个完整自然日；逐天查全站登录用户集合(GetUserLoginLogPageList)求交集得"连续登录候选"，整个区间一次性查成功充值用户集合(GetRechargeOrderPageList，Payed，含人工充值)，候选减去充值集合即为命中名单，再逐个查明文手机号(GetPageList)。用于核对后台"数据导出中心→连续登录且未充值会员"导出类型的统计口径是否正确。',
        scriptPath: `${DIR}/continuousLoginNoRechargeVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DAYS', label: '连续登录天数(1-366整数，留空=7)', type: 'text', default: '7' },
            { key: 'MAX_SCAN', label: '单次全站翻页保护上限(留空=200页×500条)', type: 'text' },
        ],
    },
];
