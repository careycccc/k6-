// 系统管理 / 账号获取：按VIP等级+最后登录时间范围批量获取会员账号，统一把密码
// 重置成约定好的测试密码，供手动登录/造数用。
//
// ⚠️ 这个脚本和这个文件里的"平台自检"压测demo性质完全不同——它是真实调用
// /api/Users/GetPageList查会员、再调/api/Users/UpdatePassword改密码的写操作，
// 不是只读/演示脚本。登录路由第一优先级走集团后台(按租户归属到GROUP_ADMIN_TEST
// 或GROUP_ADMIN_UAT)，集团不可用才降级到商户自己登录——这是业务上明确要求的
// 优先级，不是可选项。详见脚本头部注释。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'];
const PLAYWRITH_DIR = 'k6/playwrith';

module.exports = [
    {
        id: 'system.accountFetchByFilter',
        menu: ['system', 'accountFetch'],
        kind: 'seed',
        title: '按条件批量获取账号(改密)',
        description: '按VIP等级+最后登录时间范围查会员(state=1正常会员)，把这批账号密码统一重置为约定密码。登录第一优先级走集团后台，集团不可用才降级商户自己登录。不传最后登录时间则默认"昨天"(按该租户时区)。输出已去掉区号前缀，方便整段复制。',
        scriptPath: `${PLAYWRITH_DIR}/accountFetchByFilter.js`,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'VIP_LEVELS', label: 'VIP等级(逗号分隔，如1,2,3,4,5；留空=不限)', type: 'text' },
            { key: 'LOGIN_BEGIN', label: '最后登录-开始日期(留空=默认昨天)', type: 'date' },
            { key: 'LOGIN_END', label: '最后登录-结束日期(留空且填了开始日期=同一天)', type: 'date' },
            { key: 'COUNT', label: '获取账号个数', type: 'text', required: true, default: '20' },
            { key: 'NEW_PWD', label: '统一重置为的密码(固定)', type: 'locked', value: 'qwer1234' },
        ],
    },
];
