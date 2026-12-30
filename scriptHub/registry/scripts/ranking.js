// 会员排行榜活动(ranking)：原来只有创建/配置类脚本，2026-12-29/30 新增 tiebreak
// (有效投注并列规则)验证方案的3个脚本，登记在同一个 menu 分类下，详见
// rankingTiebreak.testcases.md。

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
    // ------------------------- tiebreak(有效投注并列)规则验证，3个一套 -------------------------
    {
        id: 'ranking.tiebreakSeed',
        menu: ['activity', 'ranking'],
        kind: 'seed',
        title: 'tiebreak造数·20人(5老会员+15新注册)边界并列+前部并列+纯随机三组、批量充值后集中下注',
        description: '先查GetUserRankConfigList拿日榜真实配置(minValidBetAmount门槛+maxRank)，再拉OLD_COUNT个老会员改密码+新注册NEW_COUNT个会员，自动分成三组(人数优先级：边界并列组>前部并列组>纯随机组，人数不够时自动降级前部并列组对数)：①"边界并列组"(本次测试重点，有效投注固定=门槛值，默认人数=maxRank+2，制造争夺榜单边界名额的真实并列场景)；②"前部并列组"(FRONT_TIE_PAIRS对，每对2人有效投注相同但明显高于门槛值，不同对之间互不相同，覆盖前面名次如1~8名也可能出现并列的场景，优先级比边界组低)；③"纯随机组"(有效投注各不相同，占据剩余名次)。执行节奏分两阶段(12-30第三轮反馈改为"集中投注")：第一阶段批量充值(每人间隔RECHARGE_GAP_SEC秒)，全部充完统一等RECHARGE_SETTLE_SEC秒到账；第二阶段才开始下注，每人间隔压到GAP_SEC秒(默认3秒，很短)，让20笔下注在短时间窗口内密集发生，更贴近线上真实分布，也更可能让多人落进同一期彩票——如果后台"结算时间"字段(疑似calcTime)按期批量赋值，这批人连结算时间也会相同，正好触发"时间也相同按会员ID倒序"这条兜底规则，这是本次要验证的重点之一，脚本会自动统计并提示落入同一期的人数占比。用来验证日榜tiebreak规则(不只是最后一名，所有有效投注相同的排名都受影响；有效投注相同按结算时间早到晚入选、填满榜单人数；没有同额时排名和原来一致；时间也相同按会员ID字符串倒序)。跑完会打印一份"预计榜单"(本地按造数参数模拟排序结果)供实时核对用，并自动查一次实时榜逐条标注"预计rank vs 真实rank 是否一致"(如果大家落入同一期导致calcTime趋同，预计rank和真实rank对不上是正常现象，不是bug)。单VU单迭代顺序执行，不是压测；默认参数跑完约1~2分钟(比旧版GAP_SEC=90的35~40分钟快很多)。会把拉到的老会员密码统一改成FIXED_PWD(沿用项目既有的collect-users.js模式)。',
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
];
