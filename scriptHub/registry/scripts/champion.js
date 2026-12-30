// 锦标赛(champion)：后台真实创建一场锦标赛活动(Champion/Add)，创建前先确保开关/倍数配置已打开。
// 实读盘点后发现只有创建类脚本，没有对应的只读验证脚本——如实只登记这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/champion';

module.exports = [
    {
        id: 'champion.create',
        menu: ['activity', 'champion'],
        kind: 'create',
        title: '创建锦标赛活动',
        description: '后台真实创建锦标赛：先查询并按需开启IsOpenChampion开关、设置ChampionCodingMultiple打码倍数(UpdateChampionSetting)，再上传图片，调用Champion/Add创建一场指定ARLottery/WinGo_30S游戏的锦标赛(含17档排名奖励)，属于写操作。若该游戏已有进行中的锦标赛会返回6026失败。',
        scriptPath: `${DIR}/createChampion_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
