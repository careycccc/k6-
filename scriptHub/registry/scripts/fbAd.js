// FB广告归因报表(fbAd)：报表管理下的二级菜单。覆盖每日造数(注册+D0充值+老账号
// 随机行为模拟)、Tab1/2/3三张报表(归因记录/留存分析/充值分析)核对，以及4个
// 防御性安全探测脚本(CSTI/XSS/SQLi注入、防刷限流、并发竞态)。本模块没有
// "创建活动"概念——FB归因是渠道配置+报表口径核对，不是运营活动。
//
// ⚠️ 4个 attribution*Probe.js 安全探测脚本实测代码级确认：它们 import 的是
// register.test.js 里硬编码的 TENANT_3003_FB_ATTRIBUTION 常量(packageName
// com.ar3003.fb.app)，脚本内部完全不读取 __ENV.TENANT_ID、也不调用
// getEnvByTenantId 做环境切换——意味着无论传不传 TENANT_ID，请求实际打的都是
// k6 默认环境 ENV_CONFIG(=ENV_3004)的后端地址，只是请求体里夹带着"伪装成
// 3003"的归因/包名字段。脚本头部注释里的"k6p -e TENANT_ID=3003 ..."用法示例
// 与代码实际行为不一致，这里如实把 TENANT_ID 列成锁定展示项，不当作真实可调参数。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/fbAd';

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'fbAd.seed',
        menu: ['report', 'fbAd'],
        kind: 'seed',
        title: '每日造数(新账号注册+D0充值 / 老账号随机行为)',
        description: '真实写操作：①按权重分配广告系列组合+均分facebook渠道(fb419/facebook132/facebook)+目标充值档位，走facebookIdentityRegister真实注册新账号并连续充值(hybridRecharge)；②对已存在的老账号按"种子化随机"决定今天登录/充值/投注(默认关)/提现(默认开，真实发起+可能触发后台审核)。账号状态落盘到state/accounts_<tenantId>.ndjson(k6沙箱不能写文件，由Node包装器fbAdSeedRunner.js完成落盘)。DRY_RUN=1时只预览不执行、不落盘。是fbAdSeed.day.js的Node包装器。',
        scriptPath: `${DIR}/fbAdSeedRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'user-count', label: '本次新注册账号数', type: 'text', default: '10' },
            { key: 'country-code', label: '手机号区号(留空=91)', type: 'text' },
            { key: 'pixel-id', label: 'FB Pixel ID(留空=按3个facebook渠道均分，传了则全部账号固定用这个渠道)', type: 'text' },
            { key: 'event-config-id', label: '事件配置ID(留空=按3个facebook渠道均分)', type: 'text' },
            { key: 'package-name', label: '包名(留空=com.ar3004.fb.app，所有渠道共用)', type: 'text' },
            { key: 'dry-run', label: '只预览今天会做什么(留空=真实执行，传true/1只预览不执行不落盘)', type: 'text' },
            { key: 'sim-date', label: '预览用的模拟日期(仅dry-run生效，留空=今天，YYYY-MM-DD)', type: 'date' },
            { key: 'sim-limit', label: '本次最多模拟前N个老账号(留空=不限)', type: 'text' },
            { key: 'sim-accounts', label: '只模拟这几个老账号(逗号分隔手机号，留空=全部到期老账号)', type: 'text' },
            { key: 'no-withdraw', label: '关闭老账号提现(留空=开，传true/1关闭)', type: 'text' },
            { key: 'sim-bet', label: '打开老账号投注行为(留空=关，传true/1打开；耗时不确定，未充分实测)', type: 'text' },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'fbAd.verifyAttribution',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: 'Tab1·广告归因记录核对',
        description: '只读。校验"造数时指定的归因，后端是否原样记录"：对每个本地造数账号(state/accounts_<tenantId>.ndjson)，按userId在/api/RptFbAd/GetAttributionPageList里逐项比对归因6字段(campaignId/Name、adsetId/Name、adId/Name)、渠道来源packageName、注册时间、首充时间是否落在本地注册/首充日。依赖本地state文件，需先跑过fbAd.seed才有数据可比对；全程只读。',
        scriptPath: `${DIR}/verifyAttribution.test.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'START_DATE', label: '起点(留空=脚本内FBAD_DATA_START_DATE常量，YYYY-MM-DD)', type: 'date' },
            { key: 'END_DATE', label: '止点(留空=今天，YYYY-MM-DD；闭区间，含造数脚本注册日期范围)', type: 'date' },
        ],
    },
    {
        id: 'fbAd.verifyRecharge',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: 'Tab3·充值分析核对(新增付费/首充/D0复充/累计复充)',
        description: '只读。期望值全部从"广告归因记录表"GetAttributionPageList出发自算(不依赖本地state文件)，与被测报表/api/RptFbAd/GetRechargePageList逐行+合计行比对：新增付费(人数/金额/率/ARPPU)、首充(人数+首充率)、当日ARPPU均已交叉验证过按判定处理；首充ARPPU公式未独立验证，只展示不判定。是verifyRecharge.js的Node包装器，汇总打印##NEWPAY##/##FIRST##/##D0##/##CUM##等标记行成表格。退出码非0代表有MISMATCH/NO_BACKEND/NO_LOCAL。',
        scriptPath: `${DIR}/verifyRechargeRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'start-date', label: '起点(留空=脚本内FBAD_DATA_START_DATE常量，YYYY-MM-DD)', type: 'date' },
            { key: 'end-date', label: '止点(留空=今天，YYYY-MM-DD)', type: 'date' },
            { key: 'only-bad', label: '只打印有问题的行(留空=全部打印，传true只打印异常)', type: 'text' },
        ],
    },
    {
        id: 'fbAd.verifyRetention',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: 'Tab2·留存分析核对(登录留存+复充留存)',
        description: '只读。期望值全部从"广告归因记录表"GetAttributionPageList出发自算(不依赖本地state文件，存量数据也能验)，逐用户查登录日志/充值订单自算期望，与被测报表/api/RptFbAd/GetRetentionPageList逐行+合计行比对。是verifyRetention.day.js的Node包装器，退出码非0代表有MISMATCH/NO_BACKEND/NO_LOCAL/UNREACHED_HAS_VALUE。',
        scriptPath: `${DIR}/verifyRetentionRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', default: '3004', options: TENANT_OPTS },
            { key: 'start-date', label: '起点(留空=脚本内FBAD_DATA_START_DATE常量，YYYY-MM-DD)', type: 'date' },
            { key: 'end-date', label: '止点(留空=今天，YYYY-MM-DD)', type: 'date' },
            { key: 'only-bad', label: '只打印有问题的行(留空=全部打印，传true只打印异常)', type: 'text' },
        ],
    },
    // ------------------------- 安全探测(会真实发送攻击/边界payload，在SIT测试环境进行) -------------------------
    {
        id: 'fbAd.probeAbuse',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: '安全探测·归因防刷/限流(同设备频率+fbclid重复使用)',
        description: '这是安全探测脚本，会真实连续发起最多ATTEMPTS次游客注册请求(每次都是真实注册调用)，测试归因注册接口是否存在"同一归因欺诈攻击面"：场景rate_limit固定deviceId、fbclid每次变化，探测同设备频率限流阈值；场景fbclid_reuse固定完整Fbc值、deviceId每次变化，探测同一点击ID被重复消费是否被识别。只读黑盒(不做绕过/攻击性利用)，会真实创建测试账号，量级受ATTEMPTS控制。⚠️ 代码硬编码使用register.test.js的TENANT_3003_FB_ATTRIBUTION常量，不读取__ENV.TENANT_ID、也不做环境切换，实际请求打的是k6默认环境(ENV_3004)，TENANT_ID对本脚本无效，这里锁定展示仅供参考。',
        scriptPath: `${DIR}/attributionAbuseProbe.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(脚本硬编码走TENANT_3003_FB_ATTRIBUTION，不读此变量，仅展示)', type: 'locked', value: '3003(硬编码，不受此参数影响)' },
            {
                key: 'SCENARIO', label: '探测场景', type: 'select', default: 'all',
                options: [{ value: 'all', label: 'all(两个场景都跑)' }, { value: 'rate_limit', label: 'rate_limit(同设备频率限流)' }, { value: 'fbclid_reuse', label: 'fbclid_reuse(同fbclid重复使用)' }],
            },
            { key: 'ATTEMPTS', label: '每个场景的请求次数(留空=10)', type: 'text' },
            { key: 'INTERVAL_MS', label: '请求间隔毫秒(留空=300)', type: 'text' },
        ],
    },
    {
        id: 'fbAd.probeCsti',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: '安全探测·归因字段CSTI(客户端模板注入)分层探测',
        description: '这是安全探测脚本，会真实用4条分层payload({{7*7}}/${7*7}/{{window.location.href}}/{{constructor.constructor(\'document.title="标记"\')()}}())作为campaignName字段真实注册4个账号，测试该字段在后台"广告归因记录"Vue页面渲染时是否存在客户端模板注入(CSTI)漏洞——如果L0({{7*7}})被求值显示成49，证实CSTI存在；L2如果真执行会篡改页面标题。本脚本只测"后端是否原样存入"这一层(API黑盒)，测不出"前端渲染是否转义"，需要配合用浏览器打开归因记录页面核对这批userId的显示结果。只读防御性探测，在SIT环境进行。⚠️ 代码硬编码TENANT_3003_FB_ATTRIBUTION，没有任何__ENV参数(连TENANT_ID都不读)，实际打的是k6默认环境(ENV_3004)。',
        scriptPath: `${DIR}/attributionCstiProbe.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(脚本硬编码走TENANT_3003_FB_ATTRIBUTION，不读任何__ENV参数，仅展示)', type: 'locked', value: '3003(硬编码，不受此参数影响；本脚本没有任何可调参数)' },
        ],
    },
    {
        id: 'fbAd.probeInjection',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: '安全探测·归因字段注入(XSS/SQLi/编解码/超长串/控制字符)',
        description: '这是安全探测脚本，会真实用20+条payload(含<script>alert(document.cookie)</script>等存储型XSS、\' OR \'1\'=\'1/\'; DROP TABLE Users;--等SQL注入、URL编解码畸形值、10000字符超长串、空字节/CRLF等控制字符)依次写入FIELD字段(默认campaignName)真实注册对应账号，测试归因字段(来自不可控的外部落地页URL参数)后端是否做了输入校验/是否会原样存入数据库。只测API黑盒这一层，XSS是否真的在后台Vue页面触发需要再用浏览器核对对应userId的渲染结果。只读防御性探测，在SIT环境进行，不是打生产系统。⚠️ 代码硬编码TENANT_3003_FB_ATTRIBUTION，不读取__ENV.TENANT_ID，实际打的是k6默认环境(ENV_3004)。',
        scriptPath: `${DIR}/attributionInjectionProbe.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(脚本硬编码走TENANT_3003_FB_ATTRIBUTION，不读此变量，仅展示)', type: 'locked', value: '3003(硬编码，不受此参数影响)' },
            {
                key: 'FIELD', label: '注入目标字段', type: 'select', default: 'campaignName',
                options: ['campaignName', 'adsetName', 'adName'],
            },
        ],
    },
    {
        id: 'fbAd.probeRace',
        menu: ['report', 'fbAd'],
        kind: 'verify',
        title: '安全探测·归因注册并发竞态(TOCTOU)',
        description: '这是安全探测脚本，会真实用VUS个并发VU、同一个固定deviceId、几乎同一时刻真实发起游客注册请求，测试"后端对同设备唯一性限制"在高并发下是否存在TOCTOU(先查后建、中间没加锁)竞态漏洞——若全部VU都注册成功属预期(本来就无唯一性限制)；若只有1个成功说明限制在并发下依然健壮；若success数>1但<VUS则证实存在竞态。只读防御性探测，在SIT环境进行。⚠️ 代码硬编码TENANT_3003_FB_ATTRIBUTION，不读取__ENV.TENANT_ID，实际打的是k6默认环境(ENV_3004)。',
        scriptPath: `${DIR}/attributionRaceProbe.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID(脚本硬编码走TENANT_3003_FB_ATTRIBUTION，不读此变量，仅展示)', type: 'locked', value: '3003(硬编码，不受此参数影响)' },
            { key: 'VUS', label: '并发VU数(留空=20)', type: 'text' },
        ],
    },
];
