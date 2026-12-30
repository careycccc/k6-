// 新版返佣活动(newagent)：实读盘点后发现有两个独立的入口脚本，
// 分别对应代理返佣配置、代理返佣排行榜配置两个独立的后台接口组，
// 都只有创建/配置类脚本，没有对应的只读验证脚本。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/newagent';

module.exports = [
    {
        id: 'newagent.create',
        menu: ['activity', 'newagent'],
        kind: 'create',
        title: '创建新版返佣活动(代理配置)',
        description: '批量更新AgentL3代理返佣相关配置：有效充值/投注金额为0时兜底设为100、自动审核排行奖励与自动领取佣金开关(UpdateConfig)、3个外链渠道(Telegram/WhatsApp/Instagram)的图片与跳转链接(SubmitAgentExternalLink)、邀请奖励档位金额(UpdateInviteTaskConfig)、团队返佣等级4档比例(UpdateRebateLevelRate)，全部是对后台已有配置行的Update，属于写操作。',
        scriptPath: `${DIR}/createNewagent_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
    {
        id: 'newagent.createRank',
        menu: ['activity', 'newagent'],
        kind: 'create',
        title: '创建新版返佣排行榜配置',
        description: '配置代理返佣排行榜：先查询现有排行榜配置(GetAgentRankConfigList)取ID后Update排行设置(UpdateAgentRankConfig，含奖池比例/有效投注金额/打码倍数/明日生效时间)，再更新奖金分配比例(UpdateAgentBonusConfig)，最后把排行榜开关先关再开一次(UpdateAgentRankState)使其生效，属于写操作，是与"创建新版返佣活动"互相独立的另一个后台接口入口。',
        scriptPath: `${DIR}/createNewagentRank_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
