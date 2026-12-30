// 运营管理(operation)：渠道埋点注册(Facebook/TikTok/Adjust三方归因SDK对接)、
// Firebase推送验证闭环、Flutter客户端识别，三类性质完全不同的运营工具。
//
// 渠道埋点注册——facebook/adjust/tiktok(新版channel目录)三个脚本是同一代、
// 同一套参数风格(都支持TEAM_MODE团队模式)，只有tiktok旧版(login目录下的
// batchEventRegister.multi-tenant.test.js)是早期精简版，没有团队模式/充值
// 投注提现开关，channel/README.md里"TikTok暂保留在原位置向后兼容"指的就是
// 这个旧版——这里两个都登记，不替用户二选一(不确定哪个才是当前权威在用版本)。
//
// Firebase推送——collectUsers/collectTaggedUsers采集名单(含改密码供后续登录)
// →firebaseBatchImport/firebaseCompositeTagPush后台发推送→delivery-verify用
// 真实Chrome(Playwright)拦截埋点上报验证送达率，是一条完整四段流水线。
// delivery-verify.js不传DURATION会常驻不退出(按Ctrl+C手动结束)，这里给了
// 默认值避免点"执行"后服务端请求永久挂起；这3个Node脚本都要求真实Chrome
// (channel:'chrome')，不是k6无头HTTP测试，运行环境要有装好的Chrome浏览器。
//
// Flutter客户端识别——flutterAppLogin.js是一套2026-11-10抓包验证出的函数库
// (packageName/deviceId等字段和H5版本不同)，之前项目里没有调用它的独立可执行
// 脚本，补了flutterAppLoginVerify.js作为入口(验证码自动登录/注册+密码登录
// 负向路径)，这里注册表条目指向这个新脚本，不再是runnable:false。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const CHANNEL_DIR = 'k6/tests/api/channel';
const FIREBASE_DIR = 'k6/tests/api/activity/firebase';
const PLAYWRITH_DIR = 'k6/playwrith';

// facebook/adjust/tiktok(新版)三个渠道注册脚本共用的"行为开关"参数(团队模式)，
// 三者代码实现风格一致，字段名完全相同。
const TEAM_MODE_PARAMS = [
    { key: 'TEAM_MODE', label: '团队模式(总代+邀请下级+行为分层)', type: 'select', default: 'false', options: ['false', 'true'] },
    { key: 'TEAM_TOTAL', label: '团队总人数(仅团队模式)', type: 'text', default: '50' },
    { key: 'TEAM_LEVELS', label: '团队层级数(仅团队模式)', type: 'text', default: '4' },
    { key: 'EMBED_RATE', label: '下级埋点注册比例(仅团队模式)', type: 'text', default: '0.6' },
    { key: 'RECHARGE_RATE', label: '下级充值比例(仅团队模式)', type: 'text', default: '0.9' },
    { key: 'BET_RATE', label: '充值成功后投注比例(仅团队模式)', type: 'text', default: '0.8' },
    { key: 'WITHDRAW_RATE', label: '充值成功后提现比例(仅团队模式)', type: 'text', default: '0.6' },
];

module.exports = [
    // ======================= 渠道埋点注册 =======================
    {
        id: 'operation.facebookRegister',
        menu: ['operation', 'channelRegister'],
        kind: 'seed',
        title: 'Facebook埋点批量注册',
        description: '总代/多租户/团队模式三种形态批量注册Facebook渠道埋点账号，可选级联充值/投注/提现(后台自动审核)。',
        scriptPath: `${CHANNEL_DIR}/batchFacebookRegister.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(单租户)', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'TENANTS', label: '多租户并行(逗号分隔，填了则忽略TENANT_ID)', type: 'text' },
            { key: 'USER_COUNT', label: '注册人数', type: 'text', default: '10' },
            { key: 'REGISTER_ONLY', label: '仅注册(跳过充值/投注/提现)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_RECHARGE', label: '是否充值', type: 'select', default: 'true', options: ['true', 'false'] },
            { key: 'ENABLE_BET', label: '是否投注(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_WITHDRAW', label: '是否提现(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台自动审核', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'INVITE_CODE', label: '自定义邀请码(可选)', type: 'text' },
            { key: 'FB_DOMAIN', label: '覆盖注册域名(可选)', type: 'text' },
            ...TEAM_MODE_PARAMS,
        ],
    },
    {
        id: 'operation.adjustRegister',
        menu: ['operation', 'channelRegister'],
        kind: 'seed',
        title: 'Adjust埋点批量注册',
        description: '和Facebook注册同一套风格(总代/多租户/团队模式)，只是对接的归因SDK换成Adjust。',
        scriptPath: `${CHANNEL_DIR}/batchAdjustRegister.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(单租户)', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'TENANTS', label: '多租户并行(逗号分隔，填了则忽略TENANT_ID)', type: 'text' },
            { key: 'USER_COUNT', label: '注册人数', type: 'text', default: '10' },
            { key: 'REGISTER_ONLY', label: '仅注册(跳过充值/投注/提现)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_RECHARGE', label: '是否充值', type: 'select', default: 'true', options: ['true', 'false'] },
            { key: 'ENABLE_BET', label: '是否投注(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_WITHDRAW', label: '是否提现(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台自动审核', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'INVITE_CODE', label: '自定义邀请码(可选)', type: 'text' },
            { key: 'ADJUST_DOMAIN', label: '覆盖注册域名(可选)', type: 'text' },
            ...TEAM_MODE_PARAMS,
        ],
    },
    {
        id: 'operation.tiktokRegisterNew',
        menu: ['operation', 'channelRegister'],
        kind: 'seed',
        title: 'TikTok埋点批量注册(新版·推荐)',
        description: '和Facebook/Adjust注册同一套风格(总代/多租户/团队模式)，额外支持INVITE_CODE_MODE邀请标识模式。放在channel目录下，和旧版(见下一条)是两份独立实现。',
        scriptPath: `${CHANNEL_DIR}/batchTiktokRegister.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(单租户)', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'TENANTS', label: '多租户并行(逗号分隔，填了则忽略TENANT_ID)', type: 'text' },
            { key: 'USER_COUNT', label: '注册人数', type: 'text', default: '10' },
            { key: 'REGISTER_ONLY', label: '仅注册(跳过充值/投注/提现)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_RECHARGE', label: '是否充值', type: 'select', default: 'true', options: ['true', 'false'] },
            { key: 'ENABLE_BET', label: '是否投注(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_WITHDRAW', label: '是否提现(需充值成功)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'ENABLE_BACKEND_APPROVAL', label: '提现是否走后台自动审核', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'TIKTOK_DOMAIN', label: '覆盖注册域名(可选)', type: 'text' },
            {
                key: 'INVITE_CODE_MODE', label: '邀请标识模式(仅团队模式)', type: 'select', default: '1',
                options: [
                    { value: '1', label: '1(代理邀请码，默认)' },
                    { value: '2', label: '2(邀请转盘，尾字母换W)' },
                    { value: '3', label: '3(userId作为邀请标识)' },
                    { value: 'mix', label: 'mix(三种随机混合)' },
                ],
            },
            ...TEAM_MODE_PARAMS,
        ],
    },
    {
        id: 'operation.tiktokRegisterLegacy',
        menu: ['operation', 'channelRegister'],
        kind: 'seed',
        title: 'TikTok埋点批量注册(旧版)',
        description: '早期版本：只有单租户/多租户并行注册，无团队模式、无充值后投注/提现开关。channel/README.md称其"暂保留在原位置，向后兼容"。不确定当前哪个版本是权威在用版本，两个都登记，具体以谁为准请找开发确认。',
        scriptPath: 'k6/tests/api/login/batchEventRegister.multi-tenant.test.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID(单租户)', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'TENANTS', label: '多租户并行(逗号分隔，填了则忽略TENANT_ID)', type: 'text' },
            { key: 'USER_COUNT', label: '注册人数', type: 'text', default: '1' },
            { key: 'PACKAGE_TYPE', label: '包类型(不传则走租户专属配置)', type: 'text' },
            { key: 'REGISTER_ONLY', label: '仅注册(跳过后续行为)', type: 'select', default: 'false', options: ['false', 'true'] },
            { key: 'INVITE_CODE', label: '自定义邀请码(可选)', type: 'text' },
            { key: 'TIKTOK_DOMAIN', label: '覆盖注册域名(可选)', type: 'text' },
        ],
    },
    {
        id: 'operation.channelFunnelVerify',
        menu: ['operation', 'channelRegister'],
        kind: 'verify',
        title: '渠道获客漏斗报表验证',
        description: '查日期范围内按渠道包注册的真实用户+广告消耗+系统漏斗报表，逐用户核对充值/投注/提现/首二三充/活动数据，本地计算值与系统报表值逐字段对比生成竖向报表。',
        scriptPath: `${CHANNEL_DIR}/channelFunnelVerify.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'PACKAGE_ID', label: '渠道包ID(逗号分隔，如1,2,3)', type: 'text', required: true, default: '1' },
            { key: 'DATE_RANGE', label: '日期范围(YYYY-MM-DD~YYYY-MM-DD)', type: 'text', required: true },
        ],
    },
    // ======================= Firebase推送 =======================
    {
        id: 'operation.firebaseCollectUsers',
        menu: ['operation', 'firebasePush'],
        kind: 'seed',
        title: '采集会员名单(通用·含改密码)',
        description: '并发翻页采集userId+account写入1.txt/2.txt，可选把这批账号密码重置为统一测试密码(供后续delivery-verify真实登录)。是collectUsers.js的权威版本(activity/firebase目录下的同名旧文件已废弃，登录不带vCode对已启用验证码的租户会失败)。',
        scriptPath: `${PLAYWRITH_DIR}/collect-users.js`,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TARGET', label: '目标采集条数', type: 'text', default: '50' },
            { key: 'PAGE_SIZE', label: '每页条数(最大500)', type: 'text', default: '500' },
            { key: 'PACKAGE_ID', label: '渠道过滤(可选，不传=全部渠道)', type: 'text' },
            { key: 'SETPWD', label: '采集后是否重置登录密码', type: 'select', default: 'false', options: ['false', 'true'] },
        ],
    },
    {
        id: 'operation.firebaseBatchImport',
        menu: ['operation', 'firebasePush'],
        kind: 'seed',
        title: 'Firebase批量导入消息推送',
        description: '把名单(同目录1.txt，由上面"采集会员名单"生成)按targetType=6(指定会员)后台批量导入一条Firebase推送。前置依赖1.txt必须已存在。',
        scriptPath: `${FIREBASE_DIR}/firebaseBatchImport.test.js`,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'REMARK', label: '后台备注(可选，不传自动生成)', type: 'text' },
        ],
    },
    {
        id: 'operation.firebaseSingleUserPush',
        menu: ['operation', 'firebasePush'],
        kind: 'seed',
        title: 'Firebase指定会员推送',
        description: '直接给一个会员userId(不用像"Firebase批量导入消息推送"那样先跑采集名单脚本生成1.txt)，按targetType=6(指定会员)后台发一条推送给这一个会员。',
        scriptPath: `${FIREBASE_DIR}/firebaseSingleUserPush.test.js`,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'USER_ID', label: '目标会员userId', type: 'text', required: true },
            { key: 'REMARK', label: '后台备注(可选，不传自动生成)', type: 'text' },
        ],
    },
    {
        id: 'operation.firebaseCollectTaggedUsers',
        menu: ['operation', 'firebasePush'],
        kind: 'seed',
        title: '采集组合标签命中/不命中会员',
        description: '随机挑组合标签，找命中的会员(正向)和确定不命中的会员(反向，新注册账号+详情复核确保真的不命中)，重置密码供delivery-verify登录，产出tagIds.txt/positive-accounts.txt/negative-accounts.txt。',
        scriptPath: `${PLAYWRITH_DIR}/collect-tagged-users.js`,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'TAG_COUNT', label: '随机挑选标签数(可选，默认3-6随机)', type: 'text' },
            { key: 'TAG_IDS', label: '手动指定标签ID(逗号分隔，可选，覆盖随机挑选)', type: 'text' },
            { key: 'POSITIVE_COUNT', label: '正向(命中)会员数(可选，默认10-13随机)', type: 'text' },
            { key: 'NEGATIVE_COUNT', label: '反向(不命中)会员数(可选，默认3-6随机)', type: 'text' },
            { key: 'MAX_SCAN_PAGES', label: '扫描会员列表最大翻页数', type: 'text', default: '50' },
        ],
    },
    {
        id: 'operation.firebaseCompositeTagPush',
        menu: ['operation', 'firebasePush'],
        kind: 'seed',
        title: 'Firebase组合标签定向推送',
        description: '读同目录tagIds.txt(由上面"采集组合标签命中/不命中会员"生成)，按targetType=17(组合标签)后台发一条定向推送。前置依赖tagIds.txt必须已存在。',
        scriptPath: `${FIREBASE_DIR}/firebaseCompositeTagPush.test.js`,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'FIREBASE_ID', label: 'Firebase推送配置ID(后台数字主键，按租户各自独立)', type: 'text', default: '300023' },
            { key: 'REMARK', label: '后台备注(可选，不传自动生成)', type: 'text' },
        ],
    },
    {
        id: 'operation.firebaseDeliveryVerify',
        menu: ['operation', 'firebasePush'],
        kind: 'verify',
        title: '推送送达闭环验证',
        description: '真实Chrome(非k6无头HTTP)批量登录目标账号，拦截前端+ServiceWorker的mp_notification_receive埋点上报精确计数送达率(送达率=D/R)，比纯看console日志准确。⚠️已设DURATION默认值避免常驻不退出；运行环境必须装有真实Chrome浏览器。登录后请去后台手动发送推送给这批账号。',
        scriptPath: `${PLAYWRITH_DIR}/delivery-verify.js`,
        execMode: 'node',
        argStyle: 'node-env',
        // 代理白名单(2026-12-25)：只批量登录会员前台账号+拦截前端埋点上报，全程不碰
        // 后台管理接口(fetchBackendReport当前是未接入的预留TODO)，已核实可走代理。
        proxyAllowed: true,
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'COUNT', label: '验证账号数(最大500)', type: 'text', default: '5' },
            { key: 'DURATION', label: '运行秒数(到时自动出报表退出)', type: 'text', required: true, default: '300' },
            { key: 'START_VUS', label: '起始并发浏览器数', type: 'text', default: '5' },
            { key: 'MAX_VUS', label: '最大并发浏览器数', type: 'text', default: '50' },
            { key: 'RAMP_SECONDS', label: '爬坡到最大并发所需秒数', type: 'text', default: '120' },
            { key: 'HEADLESS', label: '是否无头模式(DISCOVER侦察模式会自动关闭无头)', type: 'select', default: 'true', options: ['true', 'false'] },
            { key: 'DISCOVER', label: '侦察模式(首次用，摸清上报接口)', type: 'select', default: 'false', options: ['false', 'true'] },
        ],
    },
    // ======================= Flutter客户端识别 =======================
    {
        id: 'operation.flutterAppLogin',
        menu: ['operation', 'flutterClient'],
        kind: 'verify',
        title: 'Flutter App专属登录/注册方式',
        description: '2026-11-10真实抓包验证：Flutter App调用MobileAutoLogin时packageName/deviceId/eventIdentity等关键字段和H5/浏览器版本完全不同，是目前唯一能区分"这次登录是不是来自Flutter App"的实锤证据。Flutter App只有验证码一种登录/注册方式(2026-12-09用户澄清)：填了账号就用这个账号走验证码登录，不填就随机生成全新手机号走验证码自动注册，核心逻辑在flutterAppLogin.js函数库的flutterAutoLoginFlow里，这里补了独立可执行的验证脚本(flutterAppLoginVerify.js)。仅实测配置过3004这一个租户的packageName。',
        scriptPath: 'k6/tests/api/login/flutterAppLoginVerify.js',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'PHONE_NUMBER', label: '指定账号(留空=随机生成新账号走自动注册)', type: 'text' },
        ],
    },
    // ======================= 下载奖励 =======================
    {
        id: 'operation.downloadRewardVerify',
        menu: ['operation', 'downloadReward'],
        kind: 'verify',
        liveMetrics: true, // 虽是verify类(默认不走实时引擎)，但内部真实建号/充值/改配置，
        // 不是纯只读查询，而且整体耗时很长(含G组多次sleep(60))，显式打开实时接口卡片墙
        // +中途可"停止运行"，不用对着"执行中…"干等；跑完后自动切回結构化结果渲染。
        title: '下载APP奖励(DownloadPage)全量验证',
        description: '下载奖励接口级全量验证：clientType客户端识别(含安全发现)/PWA+APP合计限1次/首充6场景/充值发起时间vs资格获得时间点(时序bug)/真实订单补单流程阈值判定/设备ID+IP+浏览器指纹三项限流/PWA与APP开关延迟生效/注册端跨接口路径防重复发放/"待完成记录字段停留默认值"展示问题复现，共12个场景组自动跑完并打印汇总+2处安全问题结论。⚠️G组含多次sleep(60)等待开关生效，单独约7-8分钟，整体运行较耗时；⚠️E组(IP限流)要完整验证"额度内应放行"，需给这次k6 run进程设HTTP_PROXY/HTTPS_PROXY环境变量换一个干净出口IP，不设代理只能验出"超额度会被拦截"这部分。',
        scriptPath: 'k6/tests/api/activity/downloadReward/downloadRewardVerify.js',
        testCasesPath: 'k6/tests/api/activity/downloadReward/DOWNLOAD_REWARD_TESTCASES.md',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'HTTP_PROXY', label: 'HTTP代理(可选，用于换出口IP验证E组IP限流"额度内应放行")', type: 'text', default: '', required: false },
            { key: 'HTTPS_PROXY', label: 'HTTPS代理(同HTTP_PROXY，建议两个一起传)', type: 'text', default: '', required: false },
        ],
    },
];
