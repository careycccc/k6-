// 洗码(codeWashing)：目前只实现了洗码开关/倍数等后台配置的查询+更新(写操作)，
// 代码里留有"TODO: 在这里添加具体的创建活动逻辑"，说明并没有真正调用新建一条
// 洗码活动记录的接口。另有codeWashing.verify只读验证脚本，按VIP洗码费率×当日
// 有效投注核对账变记录，验证金额正确性/范围正确性(体育不洗码)/频次正确性(一天一笔)。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/codeWashing';

module.exports = [
    {
        id: 'codeWashing.create',
        menu: ['activity', 'codeWashing'],
        kind: 'create',
        title: '配置洗码活动开关',
        description: '后台登录后查询洗码设置(GetCodeWashingSetting)，按需更新IsOpenCodeWashing/IsSettleTheWashingAmount/IsFrontManualCodeWashing三个开关及CodeWashingMultiple打码倍数(UpdateCodeWashingSetting)，属于写操作。注意：脚本内有TODO注释，当前并未调用真正"新建一条洗码活动"的接口，只做开关/倍数配置。',
        scriptPath: `${DIR}/createCodeWashing_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'codeWashing.verify',
        menu: ['activity', 'codeWashing'],
        kind: 'verify',
        title: '洗码验证(金额/体育误洗/漏发/频次)',
        description: '按VIP等级洗码费率×当日各类型有效投注(Σ订单validAmount)核对账变记录，验证三点：①金额正确性 ②除体育外应洗尽洗，体育不应洗码 ③一天同类型只能一笔。T+1结算：WASH_DATE为洗码账变发放日，BET_DATE默认=WASH_DATE前一天(一般不需手动传)。',
        scriptPath: `${DIR}/codeWashingVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '会员userId', type: 'text', required: true },
            { key: 'WASH_DATE', label: '洗码账变查询日(YYYY-MM-DD，即会员账变里出现"洗码返水"那一天)', type: 'date', required: true },
            { key: 'BET_DATE', label: '投注日(可选，YYYY-MM-DD，默认=WASH_DATE前一天)', type: 'date' },
        ],
    },
];
