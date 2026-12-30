// 系统管理 / 账号获取：按VIP等级+最后登录时间范围批量获取会员账号，统一把密码
// 重置成约定好的测试密码，供手动登录/造数用。
//
// ⚠️ 这个脚本和这个文件里的"平台自检"压测demo性质完全不同——它是真实调用
// /api/Users/GetPageList查会员、再调/api/Users/UpdatePassword改密码的写操作，
// 不是只读/演示脚本。登录路由第一优先级走集团后台(按租户归属到GROUP_ADMIN_TEST
// 或GROUP_ADMIN_UAT)，集团不可用才降级到商户自己登录——这是业务上明确要求的
// 优先级，不是可选项。详见脚本头部注释。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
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
    {
        id: 'system.seedTokenPool',
        menu: ['system', 'tokenPoolSeed'],
        kind: 'seed',
        title: 'Redis Token池预热(混合压测账号准备)',
        description: '批量注册新会员账号，把{userId,token}写入Redis的token_pool:{tenantId}池，供"混合压测"等走Redis token池机制的压测脚本使用(k6/libs/redis/tokenPool.js + k6/libs/load/loadTestRunner.js)。flat模式=并发平铺注册(普通压测用)；invite模式=分层级邀请注册(测多级返佣场景)。⚠️ 会创建真实新会员账号；执行前确认本地Redis已启动(docker-compose up -d redis)。',
        scriptPath: 'k6/tests/load/seed.tokenPool.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'SEED_MODE', label: '预热模式', type: 'select', default: 'flat', options: [
                { value: 'flat', label: 'flat(平铺并发注册，普通压测用)' },
                { value: 'invite', label: 'invite(分层级邀请注册，测多级返佣)' },
            ] },
            { key: 'USER_COUNT', label: '注册数量(仅flat模式生效，建议≥混合压测的TOTAL_ONLINE_VUS)', type: 'text', default: '200', required: false },
            { key: 'INVITE_CODE', label: '邀请码(flat模式可选；invite模式必填)', type: 'text', default: '', required: false },
            { key: 'TEAM_TOTAL', label: '团队总人数(仅invite模式生效)', type: 'text', default: '50', required: false },
            { key: 'TEAM_LEVELS', label: '邀请层级数(仅invite模式生效)', type: 'text', default: '3', required: false },
            { key: 'REDIS_URL', label: 'Redis地址(留空=redis://localhost:6379)', type: 'text', default: '', required: false },
        ],
    },
];
