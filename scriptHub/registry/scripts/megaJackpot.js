// 超级大奖(MegaJackpot)：注意createMegaJackpot_dispatch.js是写操作脚本
// (会调UpdateJackpotConfig/BigJackpot/Add/UpdateState)，不是只读的——
// 之前以为这个目录全是只读验证，实读盘点后纠正了这个误判。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/MegaJackpot';

module.exports = [
    {
        id: 'megaJackpot.create',
        menu: ['activity', 'megaJackpot'],
        kind: 'create',
        title: '创建并启用超级大奖活动',
        description: '登录后台→查询/配置超级大奖开关与限额→创建活动→启用，属于写操作。',
        scriptPath: `${DIR}/createMegaJackpot_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'megaJackpot.verify',
        menu: ['activity', 'megaJackpot'],
        kind: 'verify',
        title: '触发只读核对',
        description: '只读核对超级大奖触发是否符合规则(不触发、不领取，只拉取配置/记录/注单做比对)，逐会员按投注时间模拟判定漏发/多发/超限。',
        scriptPath: `${DIR}/megaJackpotVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'GRACE_SEC', label: '容差秒数', type: 'text', default: '120' },
        ],
    },
];
