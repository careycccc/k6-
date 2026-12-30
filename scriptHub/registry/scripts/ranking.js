// 会员排行榜活动(ranking)：原来只有创建/配置类脚本，2026-12-29/30 新增 tiebreak
// (有效投注并列规则)验证方案的4个脚本(第一阶段造数+2个只读审核脚本+第二阶段多轮造数)，
// 登记在同一个 menu 分类下，详见 rankingTiebreak.testcases.md。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/ranking';
const TIEBREAK_TESTCASES = 'k6/tests/api/activity/ranking/rankingTiebreak.testcases.md';

module.exports = [
    {
        id: 'ranking.create',
        menu: ['activity', 'ranking'],
        kind: 'create',
        title: '创建会员充值/投注排行榜',
        description: '查询现有会员排行榜配置(GetUserRankConfigList)后，批量Update排行设置(UpdateRankSetting)、用户排行配置(UpdateUserRankConfig)、奖金分配比例(UpdateUserBonusConfig)，并切换排行榜开关状态(UpdateUserRankState)使其生效，全部是对已有配置行的Update，属于写操作。',
        scriptPath: `${DIR}/createRanking_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    // ------------------------- tiebreak(有效投注并列)规则验证，4个一套 -------------------------
    {
        id: 'ranking.tiebreakSeed',
        menu: ['activity', 'ranking'],
        kind: 'seed',
        title: 'tiebreak造数·20人(5老会员+15新注册)边界并列+前部并列+纯随机三组、批量充值后集中下注',
        description: '先查GetUserRankConfigList拿日榜真实配置(minValidBetAmount门槛+maxRank)，再拉OLD_COUNT个老会员改密码+新注册NEW_COUNT个会员，自动分成三组(人数优先级：边界并列组>前部并列组>纯随机组，人数不够时自动降级前部并列组对数)：①"边界并列组"(本次测试重点，有效投注固定=门槛值，默认人数=maxRank+2，固定同一个游戏TrxWinGo_5M，故意制造"有效投注相同、结算时间也相同"的场景，用来验证"时间也相同按会员ID倒序"这条兜底规则)；②"前部并列组"(FRONT_TIE_PAIRS对，每对2人有效投注相同但明显高于门槛值，组内2人显式分配2个不同的游戏，保证"金额相同、结算时间自然分散"，才能验证"按结算时间早晚排序"这条主规则，不同对之间互不相同，覆盖前面名次如1~8名也可能出现并列的场景，优先级比边界组低)；③"纯随机组"(有效投注各不相同，游戏走打乱顺序遍历，占据剩余名次)。执行节奏分两阶段(12-30第三轮反馈改为"集中投注")：第一阶段批量充值(每人间隔RECHARGE_GAP_SEC秒)，全部充完统一等RECHARGE_SETTLE_SEC秒到账；第二阶段才开始下注，每人间隔压到GAP_SEC秒(默认3秒，很短)，让20笔下注在短时间窗口内密集发生，更贴近线上真实分布(12-30第四轮反馈修复：游戏选择不再按固定顺序遍历导致全员意外收敛到同一游戏，改为按分组区别对待，确保"前部并列组"真正能验证到结算时间早晚排序，不会意外退化成只能验证ID倒序)。用来验证日榜tiebreak规则(不只是最后一名，所有有效投注相同的排名都受影响；有效投注相同按结算时间早到晚入选、填满榜单人数；没有同额时排名和原来一致；时间也相同按会员ID字符串倒序)。跑完会打印一份"预计榜单"(本地按造数参数模拟排序结果)供实时核对用，并自动查一次实时榜逐条标注"预计rank vs 真实rank 是否一致"。单VU单迭代顺序执行，不是压测；默认参数跑完约1~2分钟(比旧版GAP_SEC=90的35~40分钟快很多)。会把拉到的老会员密码统一改成FIXED_PWD(沿用项目既有的collect-users.js模式)。',
        scriptPath: `${DIR}/rankingTiebreak/seedTiebreakMembers.js`,
        testCasesPath: TIEBREAK_TESTCASES,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'OLD_COUNT', label: '老会员人数', type: 'text', default: '5' },
            { key: 'NEW_COUNT', label: '新注册会员人数', type: 'text', default: '15' },
            { key: 'TIE_COUNT', label: '边界并列组人数(留空=自动按maxRank+2计算，本次测试重点)', type: 'text' },
            { key: 'FRONT_TIE_PAIRS', label: '前部并列组对数(每对2人，剩余人数不够会自动降级)', type: 'text', default: '2' },
            { key: 'FRONT_TIE_MULTIPLIER_MIN', label: '前部并列组随机范围下限倍数(相对minValidBetAmount)', type: 'text', default: '2' },
            { key: 'RANDOM_MULTIPLIER_MAX', label: '随机范围倍数上限(相对minValidBetAmount，纯随机组+前部并列组共用)', type: 'text', default: '10' },
            { key: 'RANDOM_STEP', label: '随机金额取整步长', type: 'text', default: '50' },
            { key: 'BET_UNIT', label: '下注单注基础金额(amount，本金=amount×betMultiple)', type: 'text', default: '100' },
            { key: 'BET_SAFE_RATIO', label: '反推本金用的保守换算系数(偏小留余量)', type: 'text', default: '0.95' },
            { key: 'EST_VALID_BET_RATIO', label: '预估"预计有效投注"展示值用的系数', type: 'text', default: '0.98' },
            { key: 'RECHARGE_AMOUNT', label: '每人充值金额下限', type: 'text', default: '2000' },
            { key: 'RECHARGE_GAP_SEC', label: '第一阶段批量充值时每人间隔(秒)', type: 'text', default: '0.5' },
            { key: 'RECHARGE_SETTLE_SEC', label: '批量充值做完后统一等待到账的秒数', type: 'text', default: '5' },
            { key: 'GAP_SEC', label: '第二阶段集中下注时每人间隔(秒，压到几秒=集中投注场景)', type: 'text', default: '3' },
            { key: 'FIXED_PWD', label: '统一密码(新会员/老会员改密码后都用这个)', type: 'text', default: 'qwer1234' },
        ],
    },
    {
        id: 'ranking.tiebreakSnapshot',
        menu: ['activity', 'ranking'],
        kind: 'verify',
        title: 'tiebreak统计·落地当天实时榜快照(纯Node，只读)',
        description: '请求后台GetUserRankRealTimeList(当天实时可查)，把整份日榜原样落地成本地JSON快照文件(带时间戳一份+latest一份)，供次日verifyAuditAgainstSnapshot比对用；并顺手扫出"有效投注完全相同"的并列组打印出来，方便现场肉眼核对。只读查询，不改任何配置/数据。是snapshotRealTimeRank.js的Node脚本，不走k6引擎。建议在tiebreak造数全部跑完、且已过了最后一笔注单结算时间之后再跑(比如等5~10分钟)，这一次快照就代表"当天最终结果"。',
        scriptPath: `${DIR}/rankingTiebreak/snapshotRealTimeRank.js`,
        testCasesPath: TIEBREAK_TESTCASES,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'RANK_TYPE', label: '榜单类型(1=日榜，本轮只测日榜)', type: 'text', default: '1' },
            { key: 'PAGE_SIZE', label: '每页条数', type: 'text', default: '200' },
        ],
    },
    {
        id: 'ranking.tiebreakVerify',
        menu: ['activity', 'ranking'],
        kind: 'verify',
        title: 'tiebreak验证·次日审核列表比对快照(纯Node，只读)',
        description: '查后台GetUserRankAuditList(次日才能查到前一天的结算审核记录)，和前一天ranking.tiebreakSnapshot落地的快照逐条比对每个userId对应的rank是否一致，输出PASS/MISMATCH结论+完整比对报告(落地JSON)。只看会员ID和名次是否对应上，这次不管奖金金额(reviewState=Pending时金额可能还没真正到账)。默认自动取快照里记录的日期去查审核记录，不用手动传日期(填了RANK_DATE才会覆盖)。是verifyAuditAgainstSnapshot.js的Node脚本，不走k6引擎。',
        scriptPath: `${DIR}/rankingTiebreak/verifyAuditAgainstSnapshot.js`,
        testCasesPath: TIEBREAK_TESTCASES,
        execMode: 'node',
        argStyle: 'node-env',
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'RANK_DATE', label: '要核对哪天的审核记录(留空=自动取快照日期)', type: 'text' },
            { key: 'RANK_TYPE', label: '榜单类型(1=日榜，本轮只测日榜)', type: 'text', default: '1' },
            { key: 'PAGE_SIZE', label: '每页条数', type: 'text', default: '200' },
        ],
    },
    {
        id: 'ranking.tiebreakMultiRound',
        menu: ['activity', 'ranking'],
        kind: 'seed',
        title: 'tiebreak第二阶段·复用第一轮20人补投多轮(多笔+并发+随机)，验证"多笔取最晚结算时间"规则',
        description: '承接ranking.tiebreakSeed第一轮(需先跑过一次，20人分组固定写死在脚本里，不动态查询，不能单独先跑)。第一轮每人只投1笔，规则"取该会员本期有效投注>0注单里最晚结算时间"在单笔场景下退化成了唯一值，没真正测到"多笔取最晚"这个点。本脚本不新增会员，复用第一轮已造好的20个会员(密码FIXED_PWD继承自第一轮)，每人再投EXTRA_ROUNDS轮(默认2轮，加第一轮共3轮)；第2轮起投注金额随机但范围与第一轮同档位保持一致(按[RATIO_MIN,RATIO_MAX]浮动，取整步长TARGET_STEP，不跳档)；每轮按2~4人一组切并发小组，组内真并发提交(runbet/betBatch.js，http.batch())；投注游戏类型从runbet/gameCapability.js缓存的真实capableGames随机挑选，但196档"第一批"核心并列组5人固定用同一游戏(TrxWinGo_5M)以保证组内结算时间尽量接近，是刻意的工程取舍，牺牲这5人的游戏随机性换取核心验证场景的可控性。多轮累加后980/686/490/294四档会自然拉开差距，不再需要刻意维持同档位并列；196档第一批5人每轮用组内完全相同的随机目标值，确保多轮累加后总额依然完全相等，保留"最后一名附近"的真实tiebreak并列场景；196档第二批(第一轮已出局的8人)继续独立随机投注，不强求并列。最后一轮投完后等待SETTLE_WAIT_SEC秒(默认420秒=7分钟，覆盖最长一期游戏的结算延迟)再查真实累计数据。本脚本本身不落地文件(k6沙箱限制)，完整控制台输出里有##MULTI_ROUND_RESULT##标记行(含每人多轮下注明细+最终真实查询到的累计有效投注/最晚结算时间)，建议跑的时候重定向另存一份日志(如 `*>&1 | Tee-Object multiround-log.txt`)供后续写报告用。单VU单迭代顺序执行，不是压测。',
        scriptPath: `${DIR}/rankingTiebreak/seedTiebreakMultiRound.js`,
        testCasesPath: TIEBREAK_TESTCASES,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'EXTRA_ROUNDS', label: '补几轮(不含已完成的第一轮)', type: 'text', default: '2' },
            { key: 'ROUND_START', label: '轮次编号起点(仅影响日志标注，不影响逻辑)', type: 'text', default: '2' },
            { key: 'RATIO_MIN', label: '本轮目标值相对原档位的随机下限倍数', type: 'text', default: '0.7' },
            { key: 'RATIO_MAX', label: '本轮目标值相对原档位的随机上限倍数', type: 'text', default: '1.3' },
            { key: 'TARGET_STEP', label: '目标值取整步长', type: 'text', default: '10' },
            { key: 'BET_UNIT', label: '下注接口单注基础金额', type: 'text', default: '100' },
            { key: 'BET_SAFE_RATIO', label: '反推本金时的保守换算系数', type: 'text', default: '0.95' },
            { key: 'GROUP_GAP_SEC', label: '并发小组之间的间隔秒数', type: 'text', default: '1' },
            { key: 'ROUND_GAP_SEC', label: '轮次之间的间隔秒数', type: 'text', default: '15' },
            { key: 'SETTLE_WAIT_SEC', label: '最后一轮投完后等待结算+查真实数据前的等待秒数(默认420秒=7分钟)', type: 'text', default: '420' },
            { key: 'FIXED_PWD', label: '20人当前的登录密码(继承自第一轮)', type: 'text', default: 'qwer1234' },
        ],
    },
];
