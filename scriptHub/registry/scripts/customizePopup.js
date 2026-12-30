// 定制化弹窗(customizePopup)：后台真实创建4个定制化弹窗(CustomizePopup/Add)+查询+启用。
// 实读盘点后发现只有创建类脚本，没有对应的只读验证脚本——如实只登记这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/customizePopup';

module.exports = [
    {
        id: 'customizePopup.create',
        menu: ['activity', 'customizePopup'],
        kind: 'create',
        title: '创建定制化弹窗活动',
        description: '后台真实创建定制化弹窗：为4个弹窗（跳每日签到/跳亏损救援金/跳客服/跳转外部链接）各自上传图片并调用CustomizePopup/Add创建→调用CustomizePopup/GetPageList查出刚创建的ID→调用CustomizePopup/UpdateState逐个启用，属于写操作。',
        scriptPath: `${DIR}/createCustomizePopup_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
