// 优惠券(coupon)：后台真实创建2张优惠券(Coupon/Add)+查询+启用。
// 实读盘点后发现只有创建类脚本，没有对应的只读验证脚本——如实只登记这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/coupon';

module.exports = [
    {
        id: 'coupon.create',
        menu: ['activity', 'coupon'],
        kind: 'create',
        title: '创建优惠券活动',
        description: '后台真实创建优惠券：调用Coupon/Add创建"充值奖励优惠券011"和"奖励优惠券011"两张(多语言翻译)→调用Coupon/GetPageList查出刚创建的ID→调用Coupon/UpdateState启用前2张，属于写操作。',
        scriptPath: `${DIR}/createCoupon_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
