// 留存报表(retention)：实读盘点后发现没有专门的"创建活动"脚本
// (留存统计不是后台配置出来的活动，是纯造数+报表核对)，只有执行/造数和验证两段。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/retention';

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'retention.day1Seed',
        menu: ['report', 'retention'],
        kind: 'seed',
        title: '①第一天数据播种',
        description: '注册新用户并随机充值1-2次，作为留存统计的起点群体。',
        scriptPath: `${DIR}/day1_seed.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_COUNT', label: '注册用户数量', type: 'text', default: '10' },
            { key: 'PACKAGE_TYPE', label: '埋点包类型(留空=用租户专属配置)', type: 'text' },
            { key: 'INVITE_CODE', label: '邀请码(留空=用配置文件默认值)', type: 'text' },
        ],
    },
    {
        id: 'retention.dayNRecharge',
        menu: ['report', 'retention'],
        kind: 'seed',
        title: '②第N天复充执行(纯执行)',
        description: '查询N天前充值成功的用户，80%概率让其今天再次充值，按级联概率参与多次复充。',
        scriptPath: `${DIR}/dayN_recharge.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'CHANNEL_PACKAGE_ID', label: '渠道来源ID', type: 'text', required: true },
            { key: 'DAYS_AGO', label: '查几天前的充值用户', type: 'text', default: '1' },
            { key: 'PARTICIPATION_RATE', label: '参与复充概率', type: 'text', default: '0.8' },
            {
                key: 'RECHARGE_STRATEGY', label: '充值策略', type: 'select', default: 'random',
                options: [{ value: 'single', label: 'single(单次)' }, { value: 'double', label: 'double(两次)' }, { value: 'triple', label: 'triple(三次)' }, { value: 'random', label: 'random(级联概率)' }],
            },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'retention.channelDailyReport',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '渠道今日新增充值分析报表',
        description: '交叉分析指定渠道今日新增注册会员中有哪些充值了、充值几次、充值金额，输出报表。',
        scriptPath: `${DIR}/channelDailyReport.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'CHANNEL_PACKAGE_ID', label: '渠道来源ID', type: 'text', required: true },
        ],
    },
    {
        id: 'retention.dayNVerify',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '③复充率验证(纯查询)',
        description: '验证连续N天复充率(不执行充值，只查询比对)。',
        scriptPath: `${DIR}/dayN_verify.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'CHANNEL_PACKAGE_ID', label: '渠道来源ID', type: 'text', required: true },
            { key: 'RETENTION_DAYS', label: '验证连续几天', type: 'text', default: '2' },
        ],
    },
    {
        id: 'retention.rechargeRetention',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '充值留存分析报表',
        description: '当日复充(same_day)或次日复充(next_day)分析报表，可指定目标日期。',
        scriptPath: `${DIR}/rechargeRetention.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'CHANNEL_PACKAGE_ID', label: '渠道来源ID', type: 'text', required: true },
            {
                key: 'MODE', label: '模式', type: 'select', required: true, default: 'same_day',
                options: [{ value: 'same_day', label: 'same_day(当日复充)' }, { value: 'next_day', label: 'next_day(次日复充)' }],
            },
            { key: 'TARGET_DATE', label: '目标日期(可选，YYYY-MM-DD)', type: 'date' },
        ],
    },
    {
        id: 'retention.retentionRunner',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '首充分析多日查询报表',
        description: '按天并发查询复充报表，并与后台报表逐项对比。是retentionRunner.js的Node包装器。',
        scriptPath: `${DIR}/retentionRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'date', label: '统计起始日D0(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'exclude-manual', label: '排除人工充值(留空=都算)', type: 'text' },
        ],
    },
    {
        id: 'retention.verifyRunner',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '7张留存报表验证',
        description: '按「表(1~7)→天」逐字段核对留存报表与后台真实数据，对不上会高亮并打印会员id。是retentionVerify.js的Node包装器。',
        scriptPath: `${DIR}/retentionVerifyRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'start', label: '范围起(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'end', label: '范围止(留空=同start)', type: 'date' },
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
        ],
    },

    // ------------------- 首充分析扩展(STORY #2377) -------------------
    // 独立子目录(firstRechargeAmountExtension/)，跟上面那套老的留存统计脚本
    // 不是同一批，id/scriptPath都用自己的命名避免跟上面冲突。
    {
        id: 'retention.firstRechargeAmtExtDay1Seed',
        menu: ['report', 'retention'],
        kind: 'seed',
        title: '首充分析扩展-①Day1造数(新注册+VIP0老会员)',
        description: '新注册会员(注册日=首充日)+VIP0老会员(注册日≠首充日)混合充值造数，为"首充分析扩展"新增的充值金额/金额留存率字段提供反例数据。',
        scriptPath: `${DIR}/firstRechargeAmountExtension/day1Seed.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'NEW_REG_COUNT', label: '全新注册会员数量', type: 'text', default: '40' },
            { key: 'VIP0_COUNT', label: 'VIP0老会员数量', type: 'text', default: '40' },
            { key: 'PACKAGE_TYPE', label: '埋点包类型(留空=用租户专属配置)', type: 'text' },
            { key: 'INVITE_CODE', label: '邀请码(留空=用配置文件默认值)', type: 'text' },
            { key: 'COUNTRY_CODE', label: '手机号区号', type: 'text', default: '91' },
        ],
    },
    {
        id: 'retention.firstRechargeAmtExtDayNRecharge',
        menu: ['report', 'retention'],
        kind: 'seed',
        title: '首充分析扩展-②DayN复充(级联概率)',
        description: '对Day1造数落盘的账号按参与率执行复充(级联：参与率充第1笔→50%再充第2笔→20%再充第3笔)，须先跑①Day1造数。',
        scriptPath: `${DIR}/firstRechargeAmountExtension/dayNRecharge.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'DAYS_AGO', label: 'Day1(首充那天)距今天数', type: 'text', default: '1' },
            { key: 'PARTICIPATION_RATE', label: '参与复充概率', type: 'text', default: '0.8' },
        ],
    },
    {
        id: 'retention.firstRechargeAmtExtDailyReportVerify',
        menu: ['report', 'retention'],
        kind: 'verify',
        title: '首充分析扩展-③日报表验证(多日期范围)',
        description: '独立验证脚本，不依赖①②的造数流程：只传商户号+日期范围即可对任意历史日期反复核验。按天打印留存报表原始JSON+「当日注册未首充」「当日无复充」两张人工核对表+独立核验对比表(用全站订单+逐用户首充时间重新计算，核对报表的当日首充/复充人数、金额、留存率是否算对)。',
        scriptPath: `${DIR}/firstRechargeAmountExtension/dailyReportVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'START_DATE', label: '范围起始日期(留空=今天)', type: 'date' },
            { key: 'END_DATE', label: '范围结束日期(留空=今天)', type: 'date' },
        ],
    },
];
