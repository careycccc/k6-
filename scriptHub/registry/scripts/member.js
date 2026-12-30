// 会员管理(member)：此前这个一级菜单完全是空的，顺带盘点时发现
// blacklistDeviceSuite/blacklistDeviceVerify.js(Linear 2300黑名单设备号扩展)
// 从未被注册进任何registry文件——脚本本身和配套的TESTCASES.md都真实存在、
// 且已实跑过全部P0用例(见项目memory)，只是没人把它接进scriptHub。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const BLACKLIST_DIR = 'k6/tests/api/user/blacklistDeviceSuite';

module.exports = [
    {
        id: 'member.blacklistDeviceVerify',
        menu: ['member', 'blacklistDevice'],
        kind: 'verify',
        title: '黑名单设备号/浏览器指纹验证',
        description: '验证拉黑既拦注册也拦登录、关联拉黑连带IP解除、注册/登录指纹按设备维度2行自动去重等规则(Linear 2300)。整个脚本含7次≥60s等待，预计10~15分钟，请勿中途打断。',
        scriptPath: `${BLACKLIST_DIR}/blacklistDeviceVerify.js`,
        testCasesPath: `${BLACKLIST_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
