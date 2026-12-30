// 礼品码活动(GiftCodes)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——giftCodes.test.js 是查询领取报表的库文件
// (queryGiftcodes，无 export default，不是独立可执行入口)，不登记为条目；
// 如实只登记创建类这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/GiftCodes';

module.exports = [
    {
        id: 'giftCodes.create',
        menu: ['activity', 'giftCodes'],
        kind: 'create',
        title: '创建礼品码活动',
        description: '后台登录后真实创建一批随机礼品码（有效期为今天+3天23:59:59），属于写操作。',
        scriptPath: `${DIR}/createGiftCodes_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
