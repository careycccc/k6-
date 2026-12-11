/**
 * 每日签到相关脚本的注册表条目。
 *
 * 每一项都是对应 k6 脚本参数的"元数据"，由 server/runner.js 转成
 * `-e KEY=VAL` 传给 k6；前端按这份数据自动渲染参数表单，加脚本只需要
 * 在这个数组（或新文件）里加一项，不用改 server/ 或 public/ 代码。
 *
 * 参数 type 说明：
 *   - 'select'：下拉框。options 可以是字符串数组，也可以是 {value,label} 数组。
 *   - 'locked'：固定值，表单里只读展示（通常是脚本内部已经硬编码校验的值，
 *     传别的值脚本会直接报错退出），但仍然会作为 -e KEY=VAL 传给 k6。
 *   - 'date'：日期选择器，值按 YYYY-MM-DD 传。
 *
 * 字段来源核实说明（写在这里避免以后忘记为什么这么配）：
 *   - typeRoutingVerify3004.js / vipDowngradeCrossDayProbe.js 脚本体里
 *     `if (__ENV.TENANT_ID !== TENANT_ID)` 会严格校验传入值必须等于脚本内部
 *     硬编码的 '3004'，否则 logger.error 并直接 return，所以这里锁死成
 *     locked，不给用户乱填的机会。
 *   - expiredForfeitVerify.js 虽然没有做严格相等校验（只判断非空），但脚本
 *     里的账号(912026112323)/userId(171293)/充值金额都是写死给 3004 商户的，
 *     传别的租户没有意义，同样锁死成 3004。
 *   - seedAccounts.js / dailyRoutineAdvance.js 支持的租户集合核实自
 *     accountRoles.js 注释："3003(100019)/3006(100017)/3007(100018)三个商户
 *     的新类型活动都已经建好...原来只覆盖3004的10个角色"——即这两个脚本目前
 *     只对 3003/3004/3006/3007 四个商户有意义。
 *   - createFreeWeekly3003/3006/3007.js 内部各自把 TENANT_ID 写死成常量
 *     （3003/3006/3007），不读 __ENV.TENANT_ID，所以这三个条目没有任何
 *     可配置参数，locked 字段只是用于前端展示"这个脚本固定打哪个商户"。
 *   - createInheritanceTestActivities3006.js 同理内部 const TENANT_ID = 3006
 *     写死，不读 __ENV，头部注释的 "-e TENANT_ID=3006" 只是约定格式不影响
 *     实际执行；vipSegmentInheritanceVerify3006.js 则相反——脚本体里
 *     `if (__ENV.TENANT_ID !== TENANT_ID)` 会严格校验，和 typeRoutingVerify3004
 *     一样必须锁死成 3006。这两个脚本 2026-12-10 由另一个并行会话
 *     （分支 claude/pensive-shaw-7362cd）新增，登记当天脚本文件还没合并到
 *     本分支，曾短暂标过 runnable:false；该分支已 cherry-pick 进
 *     feature/viz-integration-v2 并 merge 进本分支(commit 310a355f /
 *     62564e01)，现在可以正常执行了。
 *   - vipSegmentInheritanceVerify3006.js 2026-12-10 当天晚些时候由同一会话
 *     重写(commit 168dec89)：原参数只有 `-e STAGE=day1~day6` 单场景(只验证
 *     "升级+milestone累计继承"一个维度)，重写后改成 `-e SCENARIO=<upgrade|
 *     downgrade|premium|resign|fullProgress> -e STAGE=dayN` 两级参数——
 *     5个场景各自独立账号/独立节奏，且各自的 STAGE 取值范围不同(已读脚本
 *     export default 里的分支逻辑逐一核实，不是照抄注释)：
 *     upgrade/downgrade=day1~day6，premium=day1~day5，resign=day1~day4，
 *     fullProgress=day1~day8。前端表单目前没有"按 SCENARIO 动态过滤 STAGE
 *     选项"的联动能力(加这个能力要动 app.js 通用表单渲染逻辑，为一个脚本的
 *     特殊性改通用代码不值得)，所以 STAGE 的 select 选项列出全部 8 个取值，
 *     每个选项的 label 里原样写清楚各个 SCENARIO 在这一天分别做什么/要不要
 *     选——选错 SCENARIO/STAGE 组合，脚本自己的 `if (STAGE === 'xxx')` 分支
 *     判断不到就会落到 `logger.error('未知STAGE=...')`，不会误执行错的业务
 *     操作。原单场景版(2026-12-10注册的账号8809213001852/userId=118862那次)
 *     已被用户明确废弃(节奏跨自然周重置点导致验证失真，TESTCASES.md 10.11.1
 *     节记录)，不再使用；如果本机 scriptHub/runs/ 目录下残留这个脚本旧版本
 *     跑出的历史记录 json(该目录 .gitignore 排除，不随代码库同步)，那条记录
 *     的 params 里只有 STAGE 没有 SCENARIO 字段，一看就能分辨是重写前的产物，
 *     不代表新版本已经跑过——这是本地文件系统的既成事实，不是本次改动要处理
 *     的代码逻辑，不在 registry/server 层面做"版本号兼容性标注"这种为了一个
 *     历史遗留边缘情况而牺牲通用性的过度设计。
 *   - vipSegmentInheritanceVerify3006.js 2026-12-10当晚又紧急改了一次
 *     (commit 37f99c09)：周六(12-12)下午要上线，等下一个周一(P0修复方案)来
 *     不及，给 upgrade/downgrade/premium/resign 这4个场景新增 `dayFast2`/
 *     `dayFast3` 两个STAGE值(day1→dayFast2→dayFast3三天压完，完全落在
 *     周四~周六之间不跨自然周重置点)，原有day2~day6完整版代码保留不动，两套
 *     并存互不冲突；fullProgress结构上需要完整7天窗口没有压缩版，延后到上线
 *     后再测，保持不变。STAGE select 新增这两个选项，label里标"⚠️紧急压缩版"
 *     并注明仅4个场景适用；当晚已执行这4个场景的day1(账号/userId见下面
 *     SCENARIO选项label里各自标注)，scriptHub 目前没有"按参数值记忆/历史
 *     回填"这类功能(已确认 public/app.js 里没有 localStorage 等任何读写
 *     痕迹)，新开发一套"按脚本+按SCENARIO分别记账号"的预填/联动机制，为了
 *     这种几天后就会随活动状态变化而失效的短期调试数据而增加状态管理复杂度，
 *     不值得——改为把这4个账号原样写进 SCENARIO 每个 select 选项的 label
 *     里(标注"12-10已跑day1"时间戳)，用户选中对应场景就能直接在下拉框里看到
 *     account/userId抄到下面的输入框，不需要再翻日志/文档，这是纯静态文本
 *     展示，没有引入任何新代码路径。
 *   - vipSegmentInheritanceVerify3006.js 2026-12-10当晚第三次改动(commit
 *     6f43d5ef)：新增第6个场景`existing`，用100023(VIP0)↔100024(VIP6-7)这组
 *     "真实存在的正式活动"(不是100029/100030那种专属新建的干净活动)补充验证
 *     同一条继承规则——真实活动的结论对实际业务配置更有代表性。已读脚本
 *     `runExisting()`函数体确认：这个场景**只有day1+dayFast2+dayFast3**三个
 *     STAGE(跟其余4个场景共用的day1/dayFast2/dayFast3是同一套选项，不需要
 *     新增STAGE值)，没有day2~day8那条完整版路径——day1不锁VIP(新注册账号天然
 *     VIP0，正好匹配100023的targetDetail=0)，这点和其余4个场景"day1必须锁
 *     起始VIP"不同，SCENARIO选项label里已标注清楚。当晚已执行existing的day1
 *     (账号8807726008069/userId=118867)，同样按上面的静态文本模式写进
 *     SCENARIO选项label，不新增预填机制。
 *     ⚠️这次peer同时澄清：此前讨论过的100027/100028("充值-自定义周期不连续"
 *     类型)经用户两次来回确认跟这次"免费+充值-按自然周"VIP段继承验证完全
 *     无关——检查本会话此前三次commit(6d405589/2b490162/3635511a)的改动
 *     记录，从未添加过任何100027/100028相关的registry条目/参数/testCaseSection，
 *     无需做任何撤回操作，如实在回复里告知peer这一点。
 *   - batchVipTransitionSimulate3006.js 2026-12-10当晚新增(commit 8cced1f7)：
 *     和 vipSegmentInheritanceVerify3006.js 是完全独立的脚本/文件，参数命名
 *     不同(`GROUP=<lowVip|highVip|vip5Base>` 而不是 `SCENARIO`，已读脚本源码
 *     确认)，因此新增一条独立的 registry 条目，不是在原条目里加 SCENARIO 选项
 *     (peer自己也判断对了这一点)。目的是验证"VIP从100027/100028这两个老类型
 *     活动自然过渡到100029/100030这两个新类型活动"的跨活动类型路由+继承——
 *     这和上面"100027/100028跟VIP段继承验证完全无关"的澄清不矛盾：那条澄清
 *     说的是"不能把100027/100028当成同类型VIP段继承的专属验证目标"，这次是
 *     完全不同的新验证目标("跨类型自然过渡"本身)，由这个新脚本独立覆盖。
 *     ⚠️关键限制(已读脚本 day2/day3 分支逻辑确认，不是猜的)：这个脚本的
 *     day2/day3 从本地文件 `state/batchVipTransition3006.ndjson` 用 `open()`
 *     读取 day1 产出的账号列表(k6 沙箱不能直接写文件，脚本只能把结果打印成
 *     `##ACCT##` 标记行，需要执行者手动追加进这个文件)——这个目录已被
 *     `.gitignore` 排除(`k6/tests/api/activity/signin/freeWeeklySuite/state/`)，
 *     不随代码库同步，必须是同一台机器上 day1→day2 连续操作；scriptHub 平台
 *     本身只负责"填表单→spawn k6→读结果"，没有"编辑本地文件"这个环节，没法
 *     自动完成这一步，已如实写进 description，不假装平台能把这步自动化。另外
 *     脚本里 lowVip/highVip 这两组的 day3 分支当前版本只会打印
 *     "待明天实测后补充"并报错(不是真的支持)，STAGE 的 day3 选项 label 里
 *     已标注清楚只有 vip5Base 组已实现，避免用户选错组合得到一个看似"失败"
 *     实则"功能本来就没写"的误导性结果。
 *   - batchVipTransitionSimulate3006.js 2026-12-11修复(commit 420c57c5)：peer
 *     提前预告"day1其实完全没调签到/补签接口，正在修复，commit后要重新拉取"，
 *     收到commit完成通知后重新完整读了一遍脚本源码(507行全文，不是只看diff/
 *     commit message)，确认以下几点关键行为变化，逐一同步进description：
 *     ①三组day1新增runTodaySignOrResign(60%正常签到/40%故意漏签后满足补签
 *     条件再补签)+maybeClaimPremium(达标premium档位各自独立50%概率随机领)，
 *     且lowVip/highVip必须先签到再升VIP(顺序不能反，否则VIP冲过头后当天就
 *     没活动可签了)；②vip5Base的"锁VIP次日生效"这个此前写进description的
 *     假设已被脚本注释明确推翻("实测几乎立即生效，不是次日")，day1现在直接
 *     完成当天签到，这处旧描述必须删除，不能将错就错留着；③day2
 *     (lowVip/highVip)从"探测性查询不做强断言"重写成真实的"充值→轮询确认
 *     →随机领取"完整流程，且发现两个值得写进description提醒用户的真实陷阱
 *     (老活动充值加赠的"领取窗口"会过期作废、manualRecharge.js的假成功bug
 *     在小额充值走后台兜底时会触发)；④day3的dayIndex取值从硬编码改成动态
 *     读todayIndex。这些都是直接影响"这个表单填出来的参数实际会让脚本做
 *     什么"的行为变化，不是无关紧要的代码风格调整，必须精确同步，不能因为
 *     "参数结构没变"就只草草扫一眼diff。
 *   - testCasesPath 统一指向同一份 TESTCASES.md，不为单个脚本另起一份用例
 *     摘要文档：这份文件本身由负责 freeWeeklySuite 业务开发的会话持续维护
 *     （包括本次两个新脚本对应的"10.11节"），scriptHub 只负责引用，不复制
 *     一份出来维护——避免制造第二份容易分叉不同步的拷贝。
 *   - testCaseSections（可选）：用户2026-12-10反馈"不同脚本的查看用例内容完全
 *     一样"——根因是上面这条("统一指向同一份文件")本身没问题，但之前"查看
 *     用例"只原样渲染 testcaseParser.js 解析出的"五、测试用例清单"(A~I，9组
 *     114条，这是整个套件的通用设计用例，天然所有脚本共享，不该拆开)，完全没
 *     有体现"九/十"章节里按日期记录的、各脚本专属的补测过程(比如10.3节专门讲
 *     typeRoutingVerify3004.js)。逐节通读过TESTCASES.md"九、十"章节全文后，
 *     确认哪些脚本能明确对应到一个或几个章节标题(不是瞎猜/关键词模糊匹配)：
 *     typeRoutingVerify3004→10.3/10.3b/10.10，vipDowngradeCrossDayProbe→
 *     10.3b/10.7，dailyRoutineAdvance→10.7/10.8，expiredForfeitVerify→10.8b，
 *     createInheritanceTestActivities3006→10.11，vipSegmentInheritanceVerify3006
 *     →10.11/10.11.1/10.11.2/10.11.3/10.11.4/10.11.5，batchVipTransitionSimulate3006
 *     →10.11.6/10.11.7/10.11.8。其余4个脚本(createFreeWeekly3003/3006/3007、
 *     seedAccounts)在文档里只是被各章节表格/段落顺带提及，没有一个标题"属于"
 *     它们，如实不配置这个字段，继续展示通用清单，不为了凑格式编一个不准确
 *     的章节映射。
 *     2026-12-10晚些时候脚本重写为5场景版后，TESTCASES.md新增10.11.1(P0
 *     跨自然周缺陷)/10.11.2(P1断言措辞不准)/10.11.3(P2覆盖缺口扩充为5场景，
 *     含一张按SCENARIO分行的"验证目标/节奏/核心断言"表格)三个三级小节——
 *     vipSegmentInheritanceVerify3006 的 testCaseSections 已同步扩展为含
 *     全部4节(10.11本身只是"3006新建专属活动"的背景说明，两个脚本都共用这对
 *     活动100029/100030，所以仍对两个脚本都展示；10.11.1~10.11.3是脚本重写
 *     过程记录，只和验证脚本本身相关，createInheritanceTestActivities3006
 *     不需要)。10.11.3节的表格本身就是按SCENARIO(upgrade/downgrade/premium/
 *     resign/fullProgress)分5行写的，原样展示这4节已经能让用户在"查看用例"
 *     里一次看到5个场景各自的验证目标/节奏/断言，不需要再把表格按行拆成5个
 *     独立区块——拆行需要新写"按列值过滤表格行"的解析逻辑，且这张表的表头
 *     ("SCENARIO"/"核心断言")和现有 parseTestCaseFile() 识别"用例表格"用的
 *     固定 hint("编号"/"预期"/"期望")不吻合，强行适配只为这一张表加一套新
 *     hint，收益(省去用户自己扫一眼表格5行)配不上复杂度，不做。
 *     2026-12-10当晚又新增10.11.4(紧急压缩版dayFast2/dayFast3，含当晚已执行
 *     的4个场景账号对照表)，testCaseSections同步追加这一节；当晚再新增10.11.5
 *     (existing场景，用100023/100024真实活动补充验证，含该场景账号信息)，
 *     testCaseSections同步追加这一节。当晚第三次新增10.11.6(批量VIP过渡模拟，
 *     含resign补签条件bug修复说明+14个账号清单)，这节对应全新独立脚本
 *     batchVipTransitionSimulate3006，配在它自己的 registry 条目里，不是
 *     vipSegmentInheritanceVerify3006 条目的 testCaseSections 里。次日
 *     (2026-12-11)又新增10.11.7(签到/补签遗漏修复过程+10个账号day2执行结果
 *     清单，含8个"错过领取窗口"但不算失败的正常分支+1个真正异常)/10.11.8
 *     (那个异常账号118868的时序竞态根因排查结论)，同步追加进
 *     batchVipTransitionSimulate3006 条目的 testCaseSections。
 *     server/testcaseParser.js 的 extractRawSections() 按这里声明的标题关键词
 *     原样截取对应章节的 Markdown 原文（不强行拆成 caseId/字段，这些补测记录
 *     本来就是叙述文字+非标准表格，硬拆等于编造原文没有的格式）。
 */

const SUITE_DIR = 'k6/tests/api/activity/signin/freeWeeklySuite';

module.exports = [
    // ------------------------- 执行/造数类 -------------------------
    {
        id: 'signin.createFreeWeekly3003',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3003每日签到活动',
        description: '管理端API创建「免费+充值-按自然周」新类型签到活动，固定打3003商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3003.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3003' },
        ],
    },
    {
        id: 'signin.createFreeWeekly3006',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3006每日签到活动',
        description: '管理端API创建「新类型-缺口覆盖」签到活动，固定打3006商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
        ],
    },
    {
        id: 'signin.createFreeWeekly3007',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3007每日签到活动',
        description: '管理端API创建每日签到活动，固定打3007商户。',
        scriptPath: `${SUITE_DIR}/createFreeWeekly3007.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3007' },
        ],
    },
    {
        id: 'signin.createInheritanceTestActivities3006',
        menu: ['activity', 'signin'],
        kind: 'create',
        title: '创建3006 VIP段继承验证专属活动',
        description: '为"同类型(免费+充值-按自然周)跨VIP段进度继承"需求新建两个干净的专属活动：VIP5专属(临时)/VIP10专属(临时)，7天门槛都直接等于目标VIP本身，避开3006现有活动的VIP段占用，不干扰其它测试。已跑过一次，创建了activityId=100029(VIP5)/100030(VIP10)，配合下面的 vipSegmentInheritanceVerify3006 使用，一般不需要重跑。',
        scriptPath: `${SUITE_DIR}/createInheritanceTestActivities3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.11 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
        ],
    },
    {
        id: 'signin.seedAccounts',
        menu: ['activity', 'signin'],
        kind: 'seed',
        title: '批量注册测试账号(Day1)',
        description: '按角色矩阵一次性注册/复用本轮全部测试账号，并把VIP充到各自目标等级。',
        scriptPath: `${SUITE_DIR}/seedAccounts.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        params: [
            {
                key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004',
                options: ['3003', '3004', '3006', '3007'],
            },
        ],
    },
    {
        id: 'signin.dailyRoutineAdvance',
        menu: ['activity', 'signin'],
        kind: 'seed',
        title: '每日常规推进',
        description: '对核心角色账号逐个补齐"今天该做的事"（签到/领milestone/领premium），可安全每天重跑。',
        scriptPath: `${SUITE_DIR}/dailyRoutineAdvance.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.7 ', '10.8 '],
        params: [
            {
                key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004',
                options: ['3003', '3004', '3006', '3007'],
            },
        ],
    },
    // ------------------------- 验证类 -------------------------
    {
        id: 'signin.typeRoutingVerify3004',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '3004新/老类型签到路由验证',
        description: 'VIP跨越新/老类型活动门槛时的路由归属验证，分day1/day2/nextcycle三阶段跑。',
        scriptPath: `${SUITE_DIR}/typeRoutingVerify3004.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.3 ', '10.3b ', '10.10 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'day1',
                options: [
                    { value: 'day1', label: 'day1（今天：注册账号 + 第1天全部用例）' },
                    { value: 'day2', label: 'day2（次日：请求新类型应失败 + 观察老类型第2天）' },
                    { value: 'nextcycle', label: 'nextcycle（老类型周期结束后：验证是否按VIP改派新类型）' },
                ],
            },
        ],
    },
    {
        id: 'signin.vipDowngradeCrossDayProbe',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: 'VIP降级跨天归属探测',
        description: '用VIP锁定/解锁接口模拟VIP降级，验证"今天签到归属"是否要等到第二天才按新VIP重算。',
        scriptPath: `${SUITE_DIR}/vipDowngradeCrossDayProbe.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.3b ', '10.7 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'existing',
                options: [
                    { value: 'existing', label: 'existing（推荐：复用已有账号，锁定+解锁VIP后立即复测）' },
                    { value: 'tomorrow', label: 'tomorrow（次日：查归属是否已切回老活动）' },
                    { value: 'today', label: 'today（已验证此路不通，仅作参考，不建议使用）' },
                ],
            },
        ],
    },
    {
        id: 'signin.expiredForfeitVerify',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '充值加赠过期作废验证',
        description: '验证充值加赠奖励达标后故意不领取，过了当天expireTime是否真的作废。固定用专用对照账号912026112323，两阶段隔天运行。',
        scriptPath: `${SUITE_DIR}/expiredForfeitVerify.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.8b '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3004' },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'seed',
                options: [
                    { value: 'seed', label: 'seed（今天：充值触发待领取档位，故意不领）' },
                    { value: 'verify', label: 'verify（明天：重查状态 + 尝试领取，应失败）' },
                ],
            },
        ],
    },
    {
        id: 'signin.vipSegmentInheritanceVerify3006',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '3006同类型跨VIP段进度继承验证',
        description: '验证"免费+充值-按自然周"同一类型内，VIP段切换时签到/累计里程碑/充值加赠/补签这几条独立奖励线是否各自继承。2026-12-10重写为6场景(SCENARIO)：upgrade(VIP5→10升级，活动100029↔100030专属新建，milestone继承，day1~day6)/downgrade(VIP10→5降级，100029↔100030，对称性验证，day1~day6)/premium(100029↔100030充值加赠继承，day1~day5)/resign(100029↔100030漏签补签继承，day1~day4)/fullProgress(100029↔100030进度已满+跨自然周健壮性，day1~day8，不追求继承)/existing(VIP0→6，用100023↔100024这组真实存在的正式活动补充验证，不是专属新建活动，day1+压缩版dayFast2/dayFast3，无完整版)。6个场景各自独立账号，不要混用；day1不需要ACCOUNT/USER_ID(会注册新账号并打印)，day2/dayFast2起必须带上day1日志里打印的ACCOUNT/USER_ID。upgrade/downgrade/premium/resign这4个场景的day1都要选在自然周的周一当天开始(避免中途跨周一00:00自动重置污染断言，这是P0修复点)；existing场景不锁VIP(天然VIP0)，当天即可开始不受周一限制。原单场景版本(只覆盖upgrade+milestone一个维度)已废弃，不要再用旧的day1~day6单一节奏套用到其它SCENARIO。⚠️2026-12-10当晚紧急追加"3天压缩版"：因周六(12-12)下午要上线，来不及等下一个周一，upgrade/downgrade/premium/resign新增dayFast2/dayFast3两个STAGE(day1→dayFast2→dayFast3三天压完，不跨自然周重置点)，只验证"至少1天签到进度是否继承"这个最基础结论，milestone等深入验证点推迟到上线后用完整版day2~day6补测；fullProgress没有压缩版，延后到上线后再测；原有day2~day6完整版代码保留不变，两套互不冲突。当晚又追加existing场景(100023的VIP门槛配置缺陷：7天门槛都≥1，VIP0账号必须先真实充值升级到VIP1才能签到day1，这是已知配置问题不是本次新bug)，existing只有day1+dayFast2+dayFast3三阶段，没有day2~day8完整版这条路径。⚠️重要bug修复(2026-12-10当晚)：resign场景的dayFast3/day4此前直接调weeklyReSign完全没有满足"充值300+有效投注500"这个补签前置条件(resign.condition=2要求全部达标)，之前任何一次resign场景的补签结果都可能是"没满足条件导致失败"而非"没有继承导致失败"——已修复为先调用satisfyResignCondition满足条件再补签，之前的resign验证结论如果显示补签失败，不能直接当作"不继承"的证据，需要用修复后的版本重新跑。⚠️100027/100028经用户两次来回确认属于"充值-自定义周期不连续"这个不同活动类型，和这次同类型VIP段继承验证完全无关，不在这个脚本/这个registry条目的范围内——但"VIP从100027/100028自然过渡到100029/100030"这条跨活动类型的路由+继承，是另一个独立验证目标，由新脚本batchVipTransitionSimulate3006.js覆盖(见下面独立的registry条目)，两者不矛盾。12-10晚已执行5个场景的day1，账号/userId对照表见"查看用例"里的10.11.4/10.11.5节(或下面params说明)。',
        scriptPath: `${SUITE_DIR}/vipSegmentInheritanceVerify3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.11 ', '10.11.1 ', '10.11.2 ', '10.11.3 ', '10.11.4 ', '10.11.5 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
            {
                key: 'SCENARIO', label: '场景', type: 'select', required: true, default: 'upgrade',
                options: [
                    { value: 'upgrade', label: 'upgrade（VIP5→VIP10升级，活动100029↔100030，milestone累计继承，day1~day6；压缩版day1/dayFast2/dayFast3，12-10已跑day1，账号8806430008969/userId=118863）' },
                    { value: 'downgrade', label: 'downgrade（VIP10→VIP5降级，活动100029↔100030，验证继承是否对称生效，day1~day6；压缩版day1/dayFast2/dayFast3，12-10已跑day1，账号8806508009139/userId=118864）' },
                    { value: 'premium', label: 'premium（活动100029↔100030，充值加赠premium奖励线是否也继承，day1~day5；压缩版day1/dayFast2/dayFast3，12-10已跑day1，账号8806526009882/userId=118865）' },
                    { value: 'resign', label: 'resign（活动100029↔100030，漏签未补记录切VIP后能否继续补签，day1~day4；压缩版day1/dayFast2/dayFast3，12-10已跑day1，账号8806542000528/userId=118866）' },
                    { value: 'fullProgress', label: 'fullProgress（活动100029↔100030，进度已满+必然跨自然周的健壮性验证，不追求继承，day1~day8；没有压缩版，延后到上线后再测）' },
                    { value: 'existing', label: 'existing（VIP0→6，用100023↔100024这组真实存在的正式活动补充验证，不是专属新建活动；只有day1+dayFast2+dayFast3，无完整版day2~day8；day1不锁VIP(天然VIP0)，12-10已跑day1，账号8807726008069/userId=118867）' },
                ],
            },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'day1',
                options: [
                    { value: 'day1', label: 'day1（全部场景通用：upgrade/downgrade/premium/resign完整版选自然周周一开始、压缩版当天即可；existing当天即可；注册新账号，除existing外都锁定起始VIP，预期次日才真正生效，不签到）' },
                    { value: 'dayFast2', label: 'dayFast2（⚠️紧急压缩版，仅upgrade/downgrade/premium/resign/existing适用，fullProgress无此阶段：upgrade/downgrade/resign是VIP验证生效后签到day1(resign故意不签到留漏签)签到后立即锁定目标VIP；premium额外充值300触发门槛故意不领；existing是VIP0先尝试签到(预期门槛不够失败)→真实充值升VIP1→重试签到→再升级VIP到6）' },
                    { value: 'dayFast3', label: 'dayFast3（⚠️紧急压缩版核心验证，仅upgrade/downgrade/premium/resign/existing适用：核对1天签到进度是否继承/premium是否仍可领取/能否补签day1/existing是否路由到100024——milestone等深入场景不在此验证范围内，延后用完整版day2~day6补测）' },
                    { value: 'day2', label: 'day2（完整版，upgrade/downgrade/premium：签到day1；resign：故意不签到，留着day1漏签；fullProgress：签到第1天，核对VIP已变起始VIP）' },
                    { value: 'day3', label: 'day3（完整版，upgrade/downgrade：签到day2；premium：签到day2+充值300触发premium门槛故意不领；resign：签到day2(day1仍漏签未补)，签到后立即锁目标VIP；fullProgress：签到第2天）' },
                    { value: 'day4', label: 'day4（完整版，upgrade/downgrade：签到day3触发3天milestone故意不领，签到后立即锁目标VIP；premium：签到day3，签到后立即锁目标VIP；resign·核心验证：VIP应已变目标VIP，尝试补签day1；fullProgress：签到第3天，顺手充值1200冲最高档premium）' },
                    { value: 'day5', label: 'day5（完整版，upgrade/downgrade·核心验证：VIP应已变目标VIP，核对是否路由到目标活动+继承已签天数/milestone；premium·核心验证：核对premium是否仍能在目标活动领取；fullProgress：签到第4天；resign无此阶段）' },
                    { value: 'day6', label: 'day6（完整版，upgrade/downgrade可选：继续签到，核对5天milestone是否触发；fullProgress：签到第5天；premium/resign无此阶段）' },
                    { value: 'day7', label: 'day7（完整版，仅fullProgress：签满第7天，领完当周全部奖励，签到后立即锁目标VIP）' },
                    { value: 'day8', label: 'day8（完整版，仅fullProgress·核心验证：必然跨自然周，VIP应已变目标VIP，只验证目标活动能否正常签到，不对是否继承做断言）' },
                ],
            },
            { key: 'ACCOUNT', label: '账号(day2/dayFast2起必填，取当次SCENARIO对应day1日志里打印的手机号；12-10已跑的5个账号见上方SCENARIO选项说明)', type: 'text', default: '', required: false },
            { key: 'PASSWORD', label: '密码', type: 'text', default: 'qwer1234', required: false },
            { key: 'USER_ID', label: '用户ID(day2/dayFast2起必填，取当次SCENARIO对应day1日志里打印的userId；12-10已跑的5个账号见上方SCENARIO选项说明)', type: 'text', default: '', required: false },
        ],
    },
    {
        id: 'signin.batchVipTransitionSimulate3006',
        menu: ['activity', 'signin'],
        kind: 'verify',
        title: '3006批量VIP自然过渡继承模拟',
        description: '和上面vipSegmentInheritanceVerify3006.js是独立脚本，参数完全不同(GROUP而不是SCENARIO)。验证"VIP自然增长/降低，从老类型(100027/100028，充值-自定义周期不连续)活动过渡到新类型(100029/100030，免费+充值-按自然周)活动"这条真实用户路径的签到进度继承，比单账号精确构造更贴近3006商户真实的多活动VIP分段部署情况。三组：lowVip(5个账号，随机目标VIP3或4，真实充值+打码量精确卡位不冲过头)/highVip(5个账号，随机目标VIP11或12，真实门槛过大直接锁定)/vip5Base(4个账号，锁VIP5，不涉及老活动路径，纯粹补充100029真实数据样本)。⚠️2026-12-11修复重要遗漏：三组day1此前只做了"充值升VIP/锁定VIP"，完全没调签到/补签接口；已修复为day1也会调用runTodaySignOrResign(60%正常签到/40%故意漏签后满足条件[充值300+有效投注500]再补签，比例不可配置)+maybeClaimPremium(对已达标的premium档位各自独立50%概率随机领取)。lowVip/highVip组的时序是"先完成今天的签到/补签(此时VIP还是0/1，命中100023)，再把VIP升级到目标段"，顺序不能反——VIP一旦冲到3/4/11/12，当天就没有对应的100027/100028可签了(这两个老活动要到"次日"才生效)。⚠️vip5Base组的"锁VIP次日生效"假设已被推翻：实测锁定后约30秒内就真实生效，所以vip5Base的day1现在会直接确认VIP=5后完成当天的签到/补签，不再推迟到day2。day2(lowVip/highVip)现在是真实的"充值到门槛→轮询确认可领(最多3轮×30秒)→70%概率随机领取"完整流程(不再是单纯的探测性查询)，day2(vip5Base)是"今天第二次签到+随机领premium"。day3的dayIndex取值已修复为动态读GetWeeklyCheckInData.todayIndex(此前硬编码传2是bug，dayIndex代表自然周第几天不是账号累计签到次数)。⚠️执行这个脚本要留意两个已发现的真实陷阱：①老活动的充值加赠有"领取窗口"——充值真实落库后status短暂保持可领(实测30秒内还可以)，但拖到几分钟后再查会变成2且不会变回来，这跟新类型"次日重置"的概念不同，一旦错过没有补救机会，不是脚本bug；②传门槛金额(如200)充值会被前台渠道因"金额不达标"拒绝退到后台兜底路径，而后台manualRecharge.js在响应缺msgCode/code时会无条件判定假成功——脚本已改传Math.max(门槛,1500)走前台真实路径规避，没有改这个被多处复用的公共文件，是否修复这个公共bug待用户决定。⚠️关键限制：day2/day3依赖day1打印的##ACCT##标记行被手动追加到本地文件k6/tests/api/activity/signin/freeWeeklySuite/state/batchVipTransition3006.ndjson(k6脚本内部不能直接写文件，这是项目既有惯例)——这个文件不跟随git同步(.gitignore排除)，必须是同一台执行机器上day1→day2连续操作，scriptHub平台本身没有"编辑本地文件"的能力，不能自动完成这一步，执行者需要自己在day1跑完后手工追加。lowVip/highVip的day3这次仍未实现(脚本里直接报错提示"待明天实测后补充")，STAGE选项已如实标注。12-10晚已执行3组共14个账号day1，12-11追加day2执行结果(10个账号完整清单含1个异常账号的根因排查)，见"查看用例"10.11.6/10.11.7/10.11.8节。',
        scriptPath: `${SUITE_DIR}/batchVipTransitionSimulate3006.js`,
        testCasesPath: `${SUITE_DIR}/TESTCASES.md`,
        testCaseSections: ['10.11.6 ', '10.11.7 ', '10.11.8 '],
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'locked', value: '3006' },
            {
                key: 'GROUP', label: '账号组', type: 'select', required: true, default: 'lowVip',
                options: [
                    { value: 'lowVip', label: 'lowVip（5个账号，随机目标VIP3或4，精确卡位真实充值，day1~day2已实现，day3待明天实测100027结构后补充）' },
                    { value: 'highVip', label: 'highVip（5个账号，随机目标VIP11或12，真实门槛过大直接锁定，day1~day2已实现，day3待明天实测100028结构后补充）' },
                    { value: 'vip5Base', label: 'vip5Base（4个账号，锁VIP5，独立于老活动路径之外补充100029真实数据，day1~day3全部已实现，day3随机50/50正常签到或漏签后补签）' },
                ],
            },
            {
                key: 'STAGE', label: '阶段', type: 'select', required: true, default: 'day1',
                options: [
                    { value: 'day1', label: 'day1（全部组通用：先完成今天的签到或补签[随机60/40]+随机领premium，再把VIP精确控制到目标段位[vip5Base锁定后约30秒即生效，直接当天签到，不推迟到day2]；执行完把打印的##ACCT##行手动追加到state/batchVipTransition3006.ndjson）' },
                    { value: 'day2', label: 'day2（lowVip/highVip：对应老活动真实充值到门槛[传≥1500规避前台金额不达标]→轮询确认可领→70%概率随机领取，领取有时间窗口，错过不算失败；vip5Base：今天第二次签到+随机领premium）' },
                    { value: 'day3', label: 'day3（⚠️仅vip5Base组已实现：随机50/50正常签到今天或故意漏签后满足条件[动态取todayIndex]再补签；lowVip/highVip选day3会直接报错"待明天实测后补充"，这两组当前版本只支持到day2）' },
                ],
            },
        ],
    },
];
