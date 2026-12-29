// 工单(workOrderSuite)：工单业务的"会员提交"一侧——执行/造数+验证两段。
//
// 2026-12-09补充：发现k6/tests/api/activity/orderSystem目录是同一个"工单"
// 业务领域的另一侧——后台配置工单活动类型+客服处理回复流程，跟上面
// workOrderSuite(会员提交工单)是互补的两个角度，不新开菜单，统一并入
// ['activity','workOrder']，id统一加workOrder.前缀。orderSystem目录里
// createOrder.js/createOrdersystem.js/oderyconfig.js都是被各自dispatch/test
// 文件import的纯逻辑层(无export default/options)，不单独注册。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/workOrderSuite';
const ORDER_SYSTEM_DIR = 'k6/tests/api/activity/orderSystem';

module.exports = [
    {
        id: 'workOrder.submitOnly',
        menu: ['activity', 'workOrder'],
        kind: 'seed',
        title: '纯提交版工单测试',
        description: '只触发前台工单申请，无后台审核、无客服回复(比全流程版少了客服处理和等待清空两个阶段)。',
        scriptPath: `${DIR}/runWorkOrderSubmitOnly.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT_COUNT', label: '账号数量', type: 'text', default: '1' },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '1' },
            { key: 'ITERATIONS', label: '迭代数', type: 'text', default: '1' },
            {
                key: 'TRIGGER_MODE', label: '触发模式', type: 'select', default: 'all',
                options: [{ value: 'login', label: 'login(已登录)' }, { value: 'nologin', label: 'nologin(未登录)' }, { value: 'all', label: 'all(两者都测)' }],
            },
            {
                key: 'PERF_PRESET', label: '性能阈值档位', type: 'select', default: 'normal',
                options: [{ value: 'strict', label: 'strict(严格)' }, { value: 'normal', label: 'normal(常规)' }, { value: 'relaxed', label: 'relaxed(宽松)' }],
            },
        ],
    },
    {
        id: 'workOrder.full',
        menu: ['activity', 'workOrder'],
        kind: 'verify',
        title: '全流程主测试(含客服处理)',
        description: '工单发起+客服处理+多轮等待清空的工单全流程主入口(多线程+多轮)，带性能阈值校验。',
        scriptPath: `${DIR}/runWorkOrderFull.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ACCOUNT_COUNT', label: '账号数量', type: 'text', default: '1' },
            { key: 'VUS', label: '并发VU数', type: 'text', default: '1' },
            { key: 'ITERATIONS', label: '迭代数', type: 'text', default: '1' },
            { key: 'IS_MAIN_ADMIN', label: '是否用主管理员账号', type: 'select', default: 'true', options: ['true', 'false'] },
            {
                key: 'TRIGGER_MODE', label: '触发模式', type: 'select', default: 'all',
                options: [{ value: 'login', label: 'login' }, { value: 'nologin', label: 'nologin' }, { value: 'all', label: 'all' }],
            },
            {
                key: 'PERF_PRESET', label: '性能阈值档位', type: 'select', default: 'normal',
                options: [{ value: 'strict', label: 'strict(严格)' }, { value: 'normal', label: 'normal(常规)' }, { value: 'relaxed', label: 'relaxed(宽松)' }],
            },
        ],
    },
    {
        id: 'workOrder.depositRepeat',
        menu: ['activity', 'workOrder'],
        kind: 'verify',
        title: '充值工单重复提交验证',
        description: '对有Wait状态USDT/BankCard充值记录的会员提交工单，等待后用相同payload再提交一次，验证是否被正确拒绝重复提交。是depositWorkOrderRepeatVerify.js的Node包装器。',
        scriptPath: `${DIR}/depositWorkOrderRepeatRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'account', label: '会员账号(手机号)', type: 'text', required: true },
            { key: 'wait', label: '等待秒数', type: 'text', default: '180' },
        ],
    },
    // ------------------------- 后台配置+客服处理(orderSystem) -------------------------
    {
        id: 'workOrder.createActivity',
        menu: ['activity', 'workOrder'],
        kind: 'create',
        title: '创建工单活动配置(后台巡检并自动新建/开启各类型工单)',
        description: '写操作：后台登录后调用createOrder()逐个创建工单活动类型配置(如外部链接/一对一客服/存款未到账等'
            + '多语言工单表单)。',
        scriptPath: `${ORDER_SYSTEM_DIR}/createOrder_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'workOrder.appendLanguage',
        menu: ['activity', 'workOrder'],
        kind: 'seed',
        title: '补全工单类型显示语言(新站点印尼语等场景/多语言站点一键全补)',
        description: '写操作：调用 /api/TenantForm/Update 给当前租户已启用的工单类型批量补全/修正显示语言的'
            + '翻译内容(标题+字段名+外链)，只更新已存在记录，不新建工单类型。'
            + '两种方式：①更新——记录在该语言下已有内容但为空(标题/字段名/外链名称)时只补空的，非空保留原值，'
            + '外链的真实地址(link)永远不会被覆盖；②新建——记录在该语言下已有坑位但完全没有某个字段/没有'
            + '任何外链时，以id:0新建该字段/用oderyconfig.js里配置的占位模板新建外链(新建后外链地址仍是'
            + '占位，需要运营到后台把link改成真实业务地址)。'
            + '目标语言留空=按tenantLanguageConfig.js里这个租户配置的全部语言依次补全(多语言站点一次跑完，'
            + '对单语言站点效果和指定那一种语言完全一样)；选具体语言=只补这一种。'
            + '2026-12-29 实测确认的边界：translationData数组里如果这个语言的坑位压根不存在(不是内容为空，'
            + '是从未被创建过)，/api/TenantForm/Update 这个接口本身不支持新开坑位(换field.id=原值/0/打包全部'
            + '语言一起提交三种写法分别只会报11057或181两种后端拒绝)，脚本遇到这种情况只会跳过并在日志里'
            + 'warn说明，不会尝试必然失败的提交，也不会把它算作失败。'
            + '去重：按"数组是否已非空"判断是否已创建过，不是比较文本/链接内容是否相同，保证重复跑这个脚本、'
            + '或者一个工单类型下有多条记录(如已登录/未登录两个版本各自独立判断)时，都不会对同一条记录重复'
            + '创建/重复新增。',
        scriptPath: `${ORDER_SYSTEM_DIR}/appendOrderLanguage.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3008', options: TENANT_OPTS },
            {
                key: 'TARGET_LANG', label: '目标语言(留空=该租户配置的全部语言)', type: 'select', required: false, default: '',
                options: [
                    { value: '', label: '(留空=按租户配置自动遍历全部语言)' },
                    { value: 'zh', label: 'zh(中文)' }, { value: 'en', label: 'en(英语)' },
                    { value: 'hi', label: 'hi(印地语)' }, { value: 'es', label: 'es(西班牙语)' },
                    { value: 'pt', label: 'pt(葡萄牙语)' }, { value: 'vi', label: 'vi(越南语)' },
                    { value: 'ur', label: 'ur(乌尔都语)' }, { value: 'ms', label: 'ms(马来语)' },
                    { value: 'bn', label: 'bn(孟加拉语)' }, { value: 'id', label: 'id(印尼语)' },
                ],
            },
            { key: 'ONLY_IDS', label: '只处理这些id(逗号分隔，留空=全部启用记录)', type: 'text', default: '' },
        ],
    },
    {
        id: 'workOrder.csReply',
        menu: ['activity', 'workOrder'],
        kind: 'seed',
        title: '工单客服回复流程(锁单+客服多轮回复+会员多轮回复)',
        description: '写操作：查询今日待处理的"一对一客服"工单，后台锁定工单(模拟客服抢单)，客服随机回复1-3次(50%概率'
            + '真实上传图片)，再查会员账号拼出14位长userId，以会员前台身份随机回复1-3次(50%概率真实上传图片)。'
            + '支持的参数经grep确认仅TENANT_ID(用于切换环境配置和客服remark前缀，非必填，不传走默认商户配置)。',
        scriptPath: `${ORDER_SYSTEM_DIR}/runCsReply.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'workOrder.triggerFlow',
        menu: ['activity', 'workOrder'],
        kind: 'seed',
        title: '工单触发流程(自愈创建缺失活动类型+前台未登录提交工单)',
        description: '写操作：setup阶段巡检所有配置的工单活动类型，发现未创建的会自动上传封面图片+调用Create接口新建并'
            + '开启，全部关闭的会自动开启第一条；主流程查询前台未登录状态下可见的工单列表，目前只演示动态触发"一对一'
            + '客服"类型(workOrderTypeId=2)——动态解析该工单的字段结构，自动填充UserName/验证码等字段值后提交'
            + '/api/WorkOrder/Submit。实读确认zero __ENV引用，不支持任何参数，固定跑项目默认商户配置(3004)。',
        scriptPath: `${ORDER_SYSTEM_DIR}/runOrderTrigger.test.js`,
        params: [],
    },
];
