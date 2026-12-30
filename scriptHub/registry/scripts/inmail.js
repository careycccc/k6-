// 站内信活动(inmail)：实读盘点后发现只有创建类脚本，没有对应的只读验证脚本。
// 目录下存在两个各自带 export default function 的可独立执行入口：
// createInmail_dispatch.js（后台登录自动拿token+图片资源不足时自动上传，无需手填参数）
// test_createInmail.js（更早的手工测试脚本，要求自己传 TOKEN/IMAGE_SRC/IMAGE_URL）。
// 两者最终都调用同一个 createInmail()，疑似新旧两版，不确定哪个是权威版本——
// dispatch看起来更完整（自动登录+自动上传兜底），但不能排除 test_createInmail
// 仍在被人单独使用；因此两个都登记，并在各自description里如实写明这一点。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/inmail';

module.exports = [
    {
        id: 'inmail.create',
        menu: ['activity', 'inmail'],
        kind: 'create',
        title: '创建站内信活动(自动登录版)',
        description: '后台登录后真实创建站内信（按jumpType数量批量创建，图片资源缺失时自动上传后再创建）并启用，属于写操作。疑似与test_createInmail.js是新旧两版，不确定哪个是权威版本，但本脚本自带后台登录+自动兜底上传，无需手填token/图片。',
        scriptPath: `${DIR}/createInmail_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'inmail.createManualToken',
        menu: ['activity', 'inmail'],
        kind: 'create',
        title: '创建站内信活动(手填token/图片版)',
        description: '调用与inmail.create相同的createInmail()核心逻辑，但不自动登录，需要手工传入已有的后台token和已上传好的图片src/url，属于写操作。疑似是更早的手工测试脚本，与createInmail_dispatch.js是新旧两版，不确定哪个是权威版本，如果不确定token/图片怎么拿建议优先用inmail.create。',
        scriptPath: `${DIR}/test_createInmail.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TOKEN', label: '后台管理员Token(手填)', type: 'text', required: true, default: '' },
            { key: 'IMAGE_SRC', label: '图片资源地址(已上传，IMAGE_SRC)', type: 'text', required: false, default: 'https://example.com/default-image.jpg' },
            { key: 'IMAGE_URL', label: '图片相对路径(已上传，IMAGE_URL)', type: 'text', required: false, default: '/default-image.jpg' },
        ],
    },
];
