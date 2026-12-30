// 活动礼包(giftPack)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——giftPack.test.js 是查询领取报表的库文件
// (queryGiftPack/queryGiftPackDetail，无 export default，不是独立可执行入口)，
// 不登记为条目；如实只登记创建类这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/giftPack';

module.exports = [
    {
        id: 'giftPack.create',
        menu: ['activity', 'giftPack'],
        kind: 'create',
        title: '创建活动礼包',
        description: '后台登录后真实创建活动礼包，先查询优惠券ID列表（查不到则用默认值500108）再提交礼包配置，属于写操作。',
        scriptPath: `${DIR}/createGiftPack_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
