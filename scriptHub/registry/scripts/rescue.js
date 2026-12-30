// 亏损救援金(rescue)：实读盘点后发现2个真实可执行入口。createRescue.js/
// rescueValidation.js是被各自dispatch/test文件import的纯业务逻辑层(无
// export default/options)，不单独注册；rescue.test.js也是可被其它文件import
// 的辅助模块，没有自己的export default，同样不注册。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/rescue';

module.exports = [
    // ---创建---
    {
        id: 'rescue.create',
        menu: ['activity', 'rescue'],
        kind: 'create',
        title: '创建亏损救援金活动(按比例返还JILI+按金额返还AR彩票)',
        description: '写操作：后台API一次性创建2个亏损救援金活动——活动1(按比例返还，限制JILI游戏厂商)、活动2(按金额返还，'
            + '限制ARLottery彩票族，VIP0-1)，各自上传封面图片后查询并启用。',
        scriptPath: `${DIR}/createRescue_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    // ---验证---
    {
        id: 'rescue.validate',
        menu: ['activity', 'rescue'],
        kind: 'verify',
        title: '亏损救援金完整业务验证(注册/充值/投注/领奖)',
        description: '写操作：setup阶段先读取当前生效活动的准入VIP范围和奖励档位配置；若活动允许VIP0则真实注册新账号'
            + '(手机号失败时兜底邮箱注册)，否则从允许的VIP等级里随机抽取一个存量会员；真实充值(金额取配置区间且确保'
            + '≥触发门槛的2倍)，等待5秒后用WinGo/TrxWinGo彩票族单笔大额投注制造亏损，驱动亏损救援金判定逻辑。'
            + '若活动配置禁用ARLottery作为亏损累计条件，脚本会检测到并提前退出(本脚本基于彩票流程设计，无法覆盖该场景)。',
        scriptPath: `${DIR}/runRescueValidation.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_COUNT', label: '并发VU数(每个VU独立跑一次完整验证流程)', type: 'text', default: '1', required: false },
        ],
    },
];
