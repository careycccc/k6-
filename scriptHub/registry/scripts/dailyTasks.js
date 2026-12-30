// 每日每周任务活动(dailyTasks)：实读盘点后发现只有创建类脚本，
// 没有对应的只读验证脚本——dailyTasks.test.js 是查询报表的库文件
// (queryDailyTasks/GetDayWeekTaskReportPageList 等，无 export default，
// 不是独立可执行入口)，不登记为条目；如实只登记创建类这一条。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3008', '3101'];
const DIR = 'k6/tests/api/activity/dailyTasks';

module.exports = [
    {
        id: 'dailyTasks.create',
        menu: ['activity', 'dailyTasks'],
        kind: 'create',
        title: '创建每日每周任务活动',
        description: '后台登录后真实创建2个任务（每日充值+投注组合任务、每周邀请任务），上传任务图标图片，并为每个任务配置累计奖励档位，属于写操作。',
        scriptPath: `${DIR}/createDailyTasks_dispatch.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
        ],
    },
];
