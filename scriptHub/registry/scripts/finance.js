// 财务(finance)：自动出款/提现安全/IFSC银行校验/拉单黑名单，均为只读或
// 安全边界探测类验证脚本，没有"创建活动"概念(不是运营活动)。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const WITHDRAW_DIR = 'k6/tests/api/withdraw';
const IFSC_DIR = 'k6/tests/api/withdraw/ifscSuite';
const RECHARGE_DIR = 'k6/tests/api/recharge';

module.exports = [
    // ------------------------- 自动出款 autoWithdraw -------------------------
    {
        id: 'finance.autoWithdrawBetRatio',
        menu: ['finance', 'autoWithdraw'],
        kind: 'verify',
        title: '自动出款·注单比例三项检测',
        description: '只读查询：按会员渠道匹配出款规则，核对低赔率注单比例/小额注单比例/低赔率注单金额比例三项是否判定正确。',
        scriptPath: `${WITHDRAW_DIR}/autoWithdrawBetRatioVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '会员userId', type: 'text', required: true },
        ],
    },
    {
        id: 'finance.autoWithdrawFull',
        menu: ['finance', 'autoWithdraw'],
        kind: 'verify',
        title: '自动出款·全项核对(不短路)',
        description: '覆盖AutoWithdrawConfig全部字段，每一项都带阈值和实际值，一次性跑完汇总(部分字段无数据源，标"无法核实")。',
        scriptPath: `${WITHDRAW_DIR}/autoWithdrawFullVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '会员userId', type: 'text', required: true },
        ],
    },
    {
        id: 'finance.autoWithdrawNewRules',
        menu: ['finance', 'autoWithdraw'],
        kind: 'verify',
        title: '自动出款·新增两项规则验证',
        description: '验证"邀请转盘奖金后无法自动出款"+"参与指定游戏无法自动出款"两个新增独立开关。',
        scriptPath: `${WITHDRAW_DIR}/autoWithdrawNewRulesVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '会员userId', type: 'text', required: true },
        ],
    },
    // ------------------------- 提现安全 withdrawSecurity -------------------------
    {
        id: 'finance.bindCountLimit',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: '绑定数量上限验证',
        description: '银行卡/USDT/电子钱包/UPI各连续绑定LIMIT+2次，验证第N+1次起正确拒绝且后台数量不超限。',
        scriptPath: `${WITHDRAW_DIR}/bindCountLimitVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.concurrentBind',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: '并发绑卡竞态验证',
        description: '用http.batch()真正同时发出两个绑同一张银行卡的请求，验证是否存在"两条记录都写入成功"的竞态漏洞。',
        scriptPath: `${WITHDRAW_DIR}/concurrentBindVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.walletUniqueness',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: '钱包绑定唯一性验证',
        description: '验证银行卡/USDT/电子钱包的绑定唯一性开关：删除后能否重新绑定、换会员能否绑定、开关实时生效性(TC1~TC4矩阵)。',
        scriptPath: `${WITHDRAW_DIR}/walletUniquenessVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.negativeBalanceWithdraw',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: '负数余额提现漏洞验证',
        description: '验证余额≤0时提现是否被正确拒绝、边界情况是否产生负数余额、快速重复提现是否存在双重扣款。',
        scriptPath: `${WITHDRAW_DIR}/negativeBalanceWithdraw.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.concurrentLockWithdraw',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: '并发锁单竞争验证',
        description: '用两个不同权限后台账号同时对同一笔"待审核"提现订单发起锁单，验证并发互斥保护(预期只有一个成功)。需提前准备一笔待审核订单。',
        scriptPath: `${WITHDRAW_DIR}/concurrentLockWithdraw.test.js`,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TARGET_USER_ID', label: '前台用户userId(推荐，精确)', type: 'text' },
            { key: 'TARGET_USER', label: '前台用户账号(TARGET_USER_ID留空时用)', type: 'text' },
            { key: 'WITHDRAW_AMOUNT', label: '提现金额(需与已有待审核订单金额匹配)', type: 'text', default: '500' },
        ],
    },
    {
        id: 'finance.usdtWithdrawLimit',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: 'USDT提现限制(前N次提现禁用USDT)验证',
        description: '验证开关IsLimitUSDTWithdrawBySuccessCount：累计成功提现(任意渠道合并计数)未达N次时USDT被拦截(code:11 msgCode:10070)，达到N次后永久放行(超过N次也一直放行)；开关关闭时不受限；USDT限制不影响其它渠道正常提现；只统计Pass状态(Submitted/Reject不计入)。覆盖5个场景、22条用例，全部实测通过，默认同时跑N=1/N=3两轮。',
        scriptPath: `${WITHDRAW_DIR}/usdtWithdrawLimitVerify.js`,
        testCasesPath: `${WITHDRAW_DIR}/USDT_WITHDRAW_LIMIT_TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'N_LIST', label: 'N值列表(逗号分隔，每个N值独立跑一轮边界扫描)', type: 'text', default: '1,3' },
        ],
    },
    {
        id: 'finance.usdtWithdrawLimitInviteWheel',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'verify',
        title: 'USDT提现限制·邀请转盘入口验证',
        description: '验证同一条USDT提现限制规则(IsLimitUSDTWithdrawBySuccessCount)在邀请转盘(Invited Wheel)提现到外部钱包(IsInvitedWheelCashToMainWallet=0)这个独立入口上同样生效：0次成功时提交被拦截(code:11 msgCode:10070)，攒够N次成功(银行卡渠道)后提交被放行(code:0 msgCode:0)。转盘余额走真实邀请下级+充值流程获取，不走免费旋转捷径。只验证提交阶段，不覆盖后续独立的"转盘出款自动审核"流程。',
        scriptPath: `${WITHDRAW_DIR}/usdtWithdrawLimitInviteWheelVerify.js`,
        testCasesPath: `${WITHDRAW_DIR}/USDT_WITHDRAW_LIMIT_INVITE_WHEEL_TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'N', label: 'N值(成功提现次数门槛)', type: 'text', default: '1' },
        ],
    },
    {
        id: 'finance.withdrawSingleOrMulti',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'seed',
        title: '指定账号提现(单账号/多账号并发)',
        description: '对指定账号(或留空随机生成新账号)走完整提现链路：注册/复用→绑定全部钱包类型(银行卡/USDT/电子钱包/PIX/UPI)→设提现密码→发起提现。填TARGET_USERS(逗号分隔)时每个账号独立VU并发执行，优先级高于TARGET_USER。',
        scriptPath: `${WITHDRAW_DIR}/withdraw.test.js`,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TARGET_USER', label: '单账号(可选，留空且TARGET_USERS也留空则随机生成新账号)', type: 'text' },
            { key: 'TARGET_USERS', label: '多账号批量(逗号分隔，每个账号独立VU并发，优先级高于TARGET_USER)', type: 'text' },
            { key: 'IS_REGISTER', label: '是否注册新账号', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '是否自动后台审核', type: 'select', default: 'false', options: ['false', 'true'] },
        ],
    },
    {
        id: 'finance.batchWithdrawAuto',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'seed',
        title: '批量提现(自动扫描达标账号)',
        description: '不需要预先知道账号——自动从后台分页扫描余额达标(>MIN_BALANCE)的用户凑够FETCH_COUNT个，对每个账号执行登录→(可选)充值top-up→绑卡→设密码→按WITHDRAW_COUNT_DIST概率分布的次数发起提现。',
        scriptPath: `${WITHDRAW_DIR}/batchWithdraw.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'FETCH_COUNT', label: '要凑够的达标账号数', type: 'text', default: '10' },
            { key: 'MIN_BALANCE', label: '余额下限(大于此值才参与)', type: 'text', default: '2000' },
            { key: 'SKIP_RECHARGE', label: '跳过充值(true=直接用已有余额提现)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'WITHDRAW_COUNT_DIST', label: '提现次数分布(格式"次数:权重,..."，默认1次50%/2次17%/3次33%)', type: 'text', default: '1:50,2:17,3:33' },
        ],
    },
    {
        id: 'finance.withdrawFlood',
        menu: ['finance', 'withdrawSecurity'],
        kind: 'load',
        title: '提现洪水压测(只发起不审核)',
        description: '⚠️破坏性压测：往后台真实堆最多TOTAL笔提现订单(默认6000)，只发起不审核，验证后台在大量待审核订单下是否卡顿。账号池文件不存在时(仅默认路径)自动先跑collect-users.js采集，是withdrawFlood.test.js的Node包装器。',
        scriptPath: `${WITHDRAW_DIR}/withdrawFloodRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'vus', label: '并发VU数', type: 'text', default: '20' },
            { key: 'total', label: '全局提现发起总数封顶', type: 'text', default: '6000' },
            { key: 'min-amount', label: '单笔提现下限', type: 'text', default: '100' },
            { key: 'max-amount', label: '单笔提现上限', type: 'text', default: '600' },
            { key: 'stop-balance', label: '余额低于此值换账号', type: 'text', default: '500' },
            { key: 'topup-to', label: '余额不足时上分补到此值', type: 'text', default: '15000' },
            { key: 'gap', label: '每笔提现间隔秒', type: 'text', default: '4' },
            { key: 'max-duration', label: 'k6最大运行时长', type: 'text', default: '3h' },
            { key: 'pool-file', label: '账号池文件路径(留空=默认路径，首次会自动采集)', type: 'text' },
            { key: 'pool-target', label: '账号池为空时自动采集的目标条数', type: 'text', default: '200' },
            { key: 'pool-package-id', label: '自动采集的渠道过滤(可选)', type: 'text' },
        ],
    },
    // ------------------------- IFSC银行自动校验 ifsc -------------------------
    {
        id: 'finance.ifscAutoMatch',
        menu: ['finance', 'ifsc'],
        kind: 'verify',
        title: 'IFSC自动纠正银行名规则验证',
        description: '验证IFSC前4位命中银行字典后是否正确强制纠正bankName(命中1条/多条/禁用/无命中四种分支)。',
        scriptPath: `${IFSC_DIR}/ifscAutoMatchVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.ifscFormatValidation',
        menu: ['finance', 'ifsc'],
        kind: 'verify',
        title: 'IFSC格式+通用字段校验',
        description: '补齐IFSC基础格式(长度/第5位固定0/大小写/首尾空白)+holderName/accountNo等通用字段校验用例，用确定无命中的IFSC排除自动纠正逻辑干扰。',
        scriptPath: `${IFSC_DIR}/ifscFormatAndFieldValidationVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'finance.bankDictionaryEdgeCases',
        menu: ['finance', 'ifsc'],
        kind: 'verify',
        title: '银行字典边界/异常用例验证',
        description: '纯后台操作验证：code唯一性、分页参数边界、orderBy合法/非法值、未登录调用、SQL注入探测、幂等性等。',
        scriptPath: `${IFSC_DIR}/bankDictionaryEdgeCasesVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    // ------------------------- 充值拉单黑名单 pullBlacklist -------------------------
    {
        id: 'finance.pullBlacklist',
        menu: ['finance', 'pullBlacklist'],
        kind: 'verify',
        title: '充值拉单黑名单风控验证',
        description: '验证单日累计未支付订单数触发风控进表+SetLimitTime两阶段拦截+时长校验等规则(默认跑16条短用例，长用例cross_day/dubai_release默认不跑)。是pullBlacklistVerify.js的Node包装器。',
        scriptPath: `${RECHARGE_DIR}/pullBlacklistRunner.js`,
        testCasesPath: `${RECHARGE_DIR}/PULL_BLACKLIST_TESTCASES.md`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'cases', label: '指定用例(逗号分隔，留空=16条短用例全跑)', type: 'text' },
            { key: 'max-duration', label: 'k6最大运行时长(长用例如cross_day需调到24h)', type: 'text', default: '120m' },
        ],
    },
];
