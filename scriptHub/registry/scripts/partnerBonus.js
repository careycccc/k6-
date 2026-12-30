// 合伙人奖励(partnerBonus)：实读盘点后发现3个真实可执行入口，各自支持的
// __ENV参数经逐个grep核实，不是粗盘点列出的那11个参数无脑通用——比如
// runPartnerBonusLimit.test.js其实完全不读任何__ENV(zero __ENV引用，固定跑
// 默认商户3004，由AdminLogin(true)内部走集团路由解析)。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/partnerBonus';

module.exports = [
    // ---造数---
    {
        id: 'partnerBonus.exec',
        menu: ['activity', 'partnerBonus'],
        kind: 'seed',
        title: '合伙人奖励团队造数(注册下级+充值+投注+提现)',
        description: '写操作：按金字塔层级结构真实注册直属下级(及多层下级)，随机1-4次充值(首/二/三/四充)，随机0-3次投注，'
            + '80%概率绑定提现信息+设置提现密码+发起提现+后台自动审核。支持多种设备/指纹匹配模式(复制上级设备指纹/'
            + '直属下级共享同一套随机设备指纹/显式指定上下级设备指纹)，用于造出不同"设备风控"场景下的合伙人奖励测试数据。',
        scriptPath: `${DIR}/runPartnerBonusExec.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ROOT_INVITE_CODE', label: '邀请人邀请码(留空且未指定ROOT_USER_ID/ROOT_DEVICE/ROOT_FINGERPRINT时自动创建新上级)', type: 'text', default: '', required: false },
            { key: 'ROOT_USER_ID', label: '上级用户ID(仅MATCH_MODE=FINGERPRINT/DEVICE/BOTH时使用，取该用户的设备/指纹作为下级必须复制的基准)', type: 'text', default: '', required: false },
            {
                key: 'MATCH_MODE', label: '设备/指纹匹配模式', type: 'select', default: '', required: false,
                options: [
                    { value: '', label: '(默认，各自随机设备/指纹)' },
                    { value: 'FINGERPRINT', label: 'FINGERPRINT(下级复制ROOT_USER_ID指定上级的指纹)' },
                    { value: 'DEVICE', label: 'DEVICE(下级复制ROOT_USER_ID指定上级的设备号)' },
                    { value: 'BOTH', label: 'BOTH(下级复制ROOT_USER_ID指定上级的设备号+指纹)' },
                    { value: 'SAME_DEVICE', label: 'SAME_DEVICE(所有直属下级共享同一个随机生成的设备号)' },
                    { value: 'SAME_FINGERPRINT', label: 'SAME_FINGERPRINT(所有直属下级共享同一个随机生成的指纹)' },
                    { value: 'SAME_BOTH', label: 'SAME_BOTH(所有直属下级共享同一套随机设备号+指纹)' },
                ],
            },
            { key: 'ROOT_DEVICE', label: '上级注册设备号(模式三专用，传了会自动注册一个新上级；不传则随机或复用ROOT_INVITE_CODE)', type: 'text', default: '', required: false },
            { key: 'ROOT_FINGERPRINT', label: '上级注册指纹(模式三专用，同ROOT_DEVICE)', type: 'text', default: '', required: false },
            { key: 'SUB_DEVICE', label: '所有直属下级共享的设备号(模式三专用，不传则各自随机)', type: 'text', default: '', required: false },
            { key: 'SUB_FINGERPRINT', label: '所有直属下级共享的指纹(模式三专用，不传则各自随机)', type: 'text', default: '', required: false },
            { key: 'TOTAL_USERS', label: '团队总人数(不含已存在的上级)', type: 'text', default: '20', required: false },
            { key: 'LEVELS', label: '邀请层级数', type: 'text', default: '2', required: false },
            { key: 'VUS', label: '并发VU数(留空按人数/层级自动计算，上限50)', type: 'text', default: '', required: false },
            {
                key: 'PERF_PRESET', label: '性能阈值档位', type: 'select', default: 'relaxed',
                options: [{ value: 'strict', label: 'strict(严格)' }, { value: 'normal', label: 'normal(常规)' }, { value: 'relaxed', label: 'relaxed(宽松，默认)' }],
            },
        ],
    },
    // ---验证---
    {
        id: 'partnerBonus.limitTest',
        menu: ['activity', 'partnerBonus'],
        kind: 'verify',
        title: '合伙人奖励准入限制验证(分组/VIP/渠道/排除等多规则)',
        description: '写操作：脚本内置固定测试矩阵，自动创建/复用"土豪组"/"大哥组"分组及对应标签，反复调用'
            + 'SaveConfig改写合伙人活动的userLimit/limitGroups准入规则(platform/group/vip/channel/exclude/new_member/'
            + 'recharge/tag等多种限制类型)，每次改配置后真实注册一个下级+两笔充值(100+112)+3次投注，核对GetDataPageList'
            + '记录数是否按预期变化来断言该准入规则是否生效。⚠️ 完全不读取任何__ENV参数(实读确认zero __ENV引用)，固定跑'
            + '项目默认商户配置(ENV_CONFIG默认值=3004)，不支持通过参数切换租户。',
        scriptPath: `${DIR}/runPartnerBonusLimit.test.js`,
        params: [],
    },
    {
        id: 'partnerBonus.verify',
        menu: ['activity', 'partnerBonus'],
        kind: 'verify',
        title: '合伙人奖励本地计算 vs 系统报表核对',
        description: '只读验证：读取后台合伙人奖励活动配置(GetConfig)，查询指定总代UID下的全团队成员(分页全量)，'
            + '多线程并发查每个成员在注册后N天窗口内的充值/投注/提现数据，按配置规则本地重新计算应得奖励，与后台'
            + 'GetDataPageList报表逐字段(首充/二充/三充金额、有效投注、奖励总额)比对差异并生成报表。不产生任何写操作。',
        scriptPath: `${DIR}/runPartnerBonusVerify.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ROOT_UID', label: '邀请人(总代)的用户ID', type: 'text', required: true, default: '' },
            { key: 'VUS', label: '验证并发线程数', type: 'text', default: '5', required: false },
        ],
    },
];
