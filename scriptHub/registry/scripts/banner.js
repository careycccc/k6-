// 轮播图(banner)：后台真实创建一批Banner消息(Message/Add)+查询+启用。
// 实读盘点后发现只有创建类脚本，没有对应的只读验证脚本——如实只登记这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/banner';

module.exports = [
    {
        id: 'banner.create',
        menu: ['activity', 'banner'],
        kind: 'create',
        title: '创建轮播图(Banner)活动',
        description: '后台真实创建轮播图：为每个激活语言上传图片并调用Message/Add创建3条轮播图(跳转链接/弹窗/定制弹窗三种跳转类型)→调用Message/GetPageList查出刚创建的ID→调用Message/UpdateState逐个启用，属于写操作。',
        scriptPath: `${DIR}/createBanner_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
