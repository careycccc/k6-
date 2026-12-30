// 充值循环奖励(rechargeCycleReward)：实读盘点后发现没有专门的"创建活动"脚本，
// 本模块只有执行/造数和验证两段。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/rechargeCycleReward';

module.exports = [
    // ------------------------- 执行/造数 -------------------------
    {
        id: 'cycleReward.dailySeed',
        menu: ['activity', 'cycleReward'],
        kind: 'seed',
        title: '每日造数(按当天奖励记录人群)',
        description: '每天从当日奖励记录表拉人群，按比例登录/充值/领取免费与付费奖励；造数成功后默认自动跑活动报表验证。是cycleRewardSeed.day.js的Node包装器。',
        scriptPath: `${DIR}/cycleRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'day', label: '第几天(DAY=1时额外生效count/levels)', type: 'text', default: '1' },
            { key: 'count', label: '新增人数(仅DAY=1)', type: 'text', default: '15' },
            { key: 'levels', label: '森林分层层数(仅DAY=1)', type: 'text', default: '4' },
            { key: 'root', label: '根邀请码(仅DAY=1)', type: 'text', default: 'W5LU89N' },
            { key: 'noLogin', label: '不登录比例', type: 'text', default: '0.10' },
            { key: 'loginOnly', label: '仅登录不参与比例', type: 'text', default: '0.05' },
            { key: 'free', label: '免费档位领取比例', type: 'text', default: '0.85' },
            { key: 'paid', label: '付费档位达标比例', type: 'text', default: '0.75' },
            { key: 'paidClaim', label: '付费档位领取比例', type: 'text', default: '0.60' },
            { key: 'supMin', label: '每人下级数下限', type: 'text', default: '3' },
            { key: 'supMax', label: '每人下级数上限', type: 'text', default: '5' },
            { key: 'gap', label: '请求间隔秒(可选)', type: 'text' },
            { key: 'country', label: '国家码(可选)', type: 'text' },
            { key: 'overwrite', label: '覆盖写(留空=追加)', type: 'select', default: '', options: [{ value: '', label: '否(追加)' }, { value: 'true', label: '是(覆盖)' }] },
            { key: 'skip-time-guard', label: '跳过时间防护校验', type: 'select', default: '', options: [{ value: '', label: '否' }, { value: '1', label: '是' }] },
            { key: 'dry-run', label: '仅演练不落地', type: 'select', default: '', options: [{ value: '', label: '否' }, { value: '1', label: '是' }] },
            { key: 'no-report', label: '造数后不自动验报表', type: 'select', default: '', options: [{ value: '', label: '否(自动验)' }, { value: '1', label: '是(不验)' }] },
        ],
    },
    {
        id: 'cycleReward.byTeam',
        menu: ['activity', 'cycleReward'],
        kind: 'seed',
        title: '按团队造数(给定总代UID)',
        description: '给定总代UID，递归查其全部下级，按循环方案造数(登录+档位充值)。',
        scriptPath: `${DIR}/cycleRewardByTeam.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'ROOT_UID', label: '总代UID', type: 'text', required: true },
            { key: 'MAX_DEPTH', label: '递归最大深度(默认0=不限)', type: 'text', default: '0' },
            { key: 'SKIP_RATIO', label: '跳过(不参与)比例', type: 'text', default: '0' },
            { key: 'PAID_RATIO', label: '付费档位达标比例', type: 'text', default: '0.3' },
            { key: 'PASSWORD', label: '登录密码', type: 'text', default: 'qwer1234' },
            { key: 'USER_GAP', label: '每个会员处理间隔秒', type: 'text', default: '2' },
        ],
    },
    // ------------------------- 验证 -------------------------
    {
        id: 'cycleReward.report',
        menu: ['activity', 'cycleReward'],
        kind: 'verify',
        title: '活动报表核对',
        description: '按会员逐个查后台真实数据，与GetReportPageList报表接口逐字段对比(充值金额/领取彩金/留存率等)。是cycleRewardReport.js的Node包装器。',
        scriptPath: `${DIR}/cycleReportRunner.js`,
        execMode: 'node',
        argStyle: 'node-flag',
        params: [
            { key: 'start', label: '开始日期(YYYY-MM-DD)', type: 'date' },
            { key: 'end', label: '结束日期(YYYY-MM-DD)', type: 'date' },
            { key: 'days', label: '取昨天往前N天(与start/end二选一)', type: 'text' },
            { key: 'tenant', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'max', label: '单次翻页保护上限', type: 'text', default: '200' },
            { key: 'since', label: '报表上线日(早于此日不查)', type: 'date', default: '2026-10-08' },
            { key: 'no-save', label: '不写JSON快照', type: 'select', default: '', options: [{ value: '', label: '否(写快照)' }, { value: '1', label: '是(不写)' }] },
        ],
    },
    {
        id: 'cycleReward.verify',
        menu: ['activity', 'cycleReward'],
        kind: 'verify',
        title: '单日结算验证',
        description: 'D+1运行，核对rewardDate=D这一天的奖励记录(免费领取档位/付费达标/进度)是否正确。',
        scriptPath: `${DIR}/cycleRewardVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'REWARD_DATE', label: '奖励日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'TZ_OFFSET_MIN', label: '时区偏移分钟(可选，覆盖默认)', type: 'text' },
        ],
    },
    {
        id: 'cycleReward.multiDay',
        menu: ['activity', 'cycleReward'],
        kind: 'verify',
        title: '多天有奖励记录会员查找',
        description: '在指定日期范围内拉取活动记录，按会员统计出现的不同奖励日天数，筛出连续多天都有记录的会员。',
        scriptPath: `${DIR}/cycleRewardMultiDay.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'START_DATE', label: '开始日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'END_DATE', label: '结束日期(YYYY-MM-DD)', type: 'date', required: true },
            { key: 'MIN_DAYS', label: '最少出现天数', type: 'text', default: '2' },
        ],
    },
];
