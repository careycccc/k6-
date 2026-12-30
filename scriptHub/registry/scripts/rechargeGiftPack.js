// 充值礼包活动(rechargeGiftPack)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——如实只登记这一条，不编造验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/rechargeGiftPack';

module.exports = [
    {
        id: 'rechargeGiftPack.create',
        menu: ['activity', 'rechargeGiftPack'],
        kind: 'create',
        title: '创建充值礼包活动',
        description: '上传礼包图片后，后台真实新增一条充值礼包活动(AddRechargeGiftPack)，查询出刚创建的活动(GetRechargeGiftPackPageList)取ID后启用状态(UpdateRechargeGiftPackState)，再新增该礼包对应的充值档位规则(AddActivityRecharge)，属于写操作。',
        scriptPath: `${DIR}/createRechargeGiftPack_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
