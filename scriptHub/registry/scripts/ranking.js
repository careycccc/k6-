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
        title: 'tiebreak造数·20人(5老会员+15新注册)下相同金额注单',
        description: '拉OLD_COUNT个老会员改密码+新注册NEW_COUNT个会员，依次充值免打码后下完全相同本金的一笔注，每人下注间隔错开GAP_SEC秒，制造"有效投注完全相同、但结算时间依次错开"的并列样本，用来验证日榜tiebreak规则(有效投注相同按结算时间早到晚入选，时间也相同按会员ID字符串倒序)。单VU单迭代顺序执行，不是压测；默认参数跑完约35~40分钟，跑之前先确认今天GetUserRankRealTimeList的rankIssue已经换新一期。会把拉到的老会员密码统一改成FIXED_PWD(沿用项目既有的collect-users.js模式)。',
        scriptPath: `${DIR}/rankingTiebreak/seedTiebreakMembers.js`,
        testCasesPath: TIEBREAK_TESTCASES,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'OLD_COUNT', label: '老会员人数', type: 'text', default: '5' },
            { key: 'NEW_COUNT', label: '新注册会员人数', type: 'text', default: '15' },
            { key: 'BET_UNIT', label: '单注金额', type: 'text', default: '100' },
            { key: 'BET_MULTIPLE', label: '下注倍数(本金=单注金额×倍数)', type: 'text', default: '10' },
            { key: 'RECHARGE_AMOUNT', label: '每人充值金额', type: 'text', default: '2000' },
            { key: 'GAP_SEC', label: '每人下注间隔(秒)', type: 'text', default: '90' },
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
