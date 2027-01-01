/**
 * 一级/二级菜单骨架 —— 仿集团后台的菜单结构。
 *
 * 一级菜单固定按集团后台顶部导航顺序列出；二级菜单是否"有内容"由
 * registry/scripts/*.js 里每个脚本条目的 menu:[一级,二级] 决定——
 * 这里只负责声明"骨架"（哪些一级/二级菜单存在、按什么顺序显示），
 * 具体有没有脚本挂在某个二级菜单下，由 server/routes.js 在运行时
 * 统计 registry/scripts 里实际登记的条目得出，不在这里写死。
 *
 * 加一个新的二级功能页：
 *   1) 如果一级菜单已存在，直接在对应 children 里加一项 { key, title }；
 *   2) 如果是全新一级菜单，在最外层数组里加一个新对象。
 *   两种情况都不需要改 server/ 或 public/ 下任何代码。
 */

module.exports = [
    {
        key: 'member',
        title: '会员管理',
        children: [
            { key: 'blacklistDevice', title: '黑名单设备号' },
        ],
    },
    {
        key: 'activity',
        title: '活动管理',
        children: [
            { key: 'signin', title: '每日签到' },
            { key: 'inviteWheel', title: '邀请转盘' },
            { key: 'rechargeWheel', title: '充值转盘' },
            { key: 'cycleReward', title: '充值循环奖励' },
            { key: 'megaJackpot', title: '超级大奖' },
            { key: 'withdrawalTimeout', title: '过期提现赔付' },
            { key: 'workOrder', title: '工单' },
            // ---- 2026-12-09 盘点补齐：k6/tests/api/activity/ 下此前漏接的子目录 ----
            { key: 'activityGuide', title: '引导活动' },
            { key: 'banner', title: '轮播图' },
            { key: 'champion', title: '锦标赛' },
            { key: 'codeWashing', title: '洗码' },
            { key: 'coupon', title: '优惠券' },
            { key: 'customizePopup', title: '定制化弹窗' },
            { key: 'dailyTasks', title: '每日任务' },
            { key: 'giftCodes', title: '礼品码' },
            { key: 'giftPack', title: '活动礼包' },
            { key: 'inmail', title: '站内信' },
            { key: 'loginPopup', title: '登录弹窗' },
            { key: 'luckyDoubleBonus', title: '幸运加倍' },
            { key: 'newagent', title: '新版返佣活动' },
            { key: 'ranking', title: '排行榜活动' },
            { key: 'rechargeGiftPack', title: '充值礼包' },
            { key: 'redRainActivity', title: '红包雨' },
            { key: 'systemActive', title: '系统活动页' },
            { key: 'tag', title: '会员标签' },
            { key: 'weekCard', title: '周卡月卡' },
            { key: 'partnerBonus', title: '合伙人奖励' },
            { key: 'rescue', title: '亏损救援金' },
            { key: 'memberLimitAdapter', title: '会员准入限制测试框架' },
        ],
    },
    {
        key: 'report',
        title: '报表管理',
        children: [
            { key: 'retention', title: '留存报表' },
            { key: 'groupReport', title: '集团充提报表' },
            { key: 'rptDashboard', title: '实时数据报表' },
            { key: 'fbAd', title: 'FB广告归因报表' },
            { key: 'memberExport', title: '数据导出' },
        ],
    },
    {
        key: 'agent',
        title: '代理管理',
        children: [
            { key: 'hierarchy', title: '代理层级' },
            { key: 'agentL3', title: '三级代理/有效邀请' },
            { key: 'agentL6', title: '六级代理/多级返佣' },
        ],
    },
    {
        key: 'game',
        title: '游戏管理',
        children: [
            { key: 'betVerify', title: '投注与游戏验证' },
        ],
    },
    {
        key: 'operation',
        title: '运营管理',
        children: [
            { key: 'channelRegister', title: '渠道埋点注册' },
            { key: 'firebasePush', title: 'Firebase推送' },
            { key: 'flutterClient', title: 'Flutter客户端识别' },
            { key: 'downloadReward', title: '下载奖励' },
        ],
    },
    {
        key: 'finance',
        title: '财务管理',
        children: [
            { key: 'autoWithdraw', title: '自动出款规则' },
            { key: 'withdrawSecurity', title: '提现安全/并发' },
            { key: 'ifsc', title: 'IFSC银行校验' },
            { key: 'pullBlacklist', title: '拉单黑名单' },
            { key: 'arupi', title: 'ARUPI钱包交易所' },
            { key: 'testAccountWithdraw', title: '测试账号模拟提现' },
        ],
    },
    {
        key: 'group',
        title: '集团管理',
        children: [],
    },
    {
        key: 'system',
        title: '系统管理',
        children: [
            { key: 'selfcheck', title: '平台自检' },
            { key: 'accountFetch', title: '账号获取' },
            { key: 'tokenPoolSeed', title: 'Redis Token池预热' },
        ],
    },
];
