// 会员准入限制测试适配器(memberLimitAdapter)：实读盘点后发现这个目录本身
// 是一套可复用的测试框架(adapter.js/api.js/supplier.js/memberLimitPayloadBuilder.js
// 都是纯库文件，无export default/options，供其它活动的验证脚本import复用，
// 比如 partnerBonus/runPartnerBonusLimit.test.js 就是基于这套框架写的真实
// 验证脚本，已经单独注册在 partnerBonus.js 里)。
// 目录下唯一的独立可执行入口 exampleUsage.js 只是"如何使用这套框架"的API用法
// 示例——里面的 ACTIVITY_ID=1001、/api/DailyCheckIn/SaveConfig 接口、"假设以
// 签到活动为例"等都是占位/示例性质的代码注释，不针对任何真实已配置好的活动，
// 跑起来很可能因为活动ID不存在或接口不匹配而报错或得到无意义结果——不是一个
// 真实的业务验证脚本，这里如实注册但在description里标注清楚。

const DIR = 'k6/tests/api/activity/memberLimitAdapter';

module.exports = [
    // ---验证---
    {
        id: 'memberLimitAdapter.exampleUsage',
        menu: ['activity', 'memberLimitAdapter'],
        kind: 'verify',
        title: '会员准入限制测试框架用法示例(非真实业务验证)',
        description: '⚠️ 这是会员准入限制测试适配器框架(runMemberLimitAdapter)的API用法示例脚本，不是针对某个具体'
            + '活动的真实验证——脚本里的ACTIVITY_ID=1001、/api/DailyCheckIn/SaveConfig接口都是示例性占位代码'
            + '(注释写"假设以签到活动为例"/"替换为真实的更新接口")，不对应任何已验证可用的真实活动配置。真正基于'
            + '这套框架写的可用验证脚本是 partnerBonus.limitTest(合伙人奖励准入限制)。本脚本仍会真实执行管理员登录+'
            + '按分配账号自动登录+尝试调用签到领取接口等写操作，但因为目标活动ID是占位值，预期大概率报错或得到无'
            + '意义结果，仅用于查看框架调用方式，不建议当作业务验证使用。完全不读取任何__ENV参数(实读确认zero __ENV'
            + '引用)，固定跑项目默认商户配置。',
        scriptPath: `${DIR}/exampleUsage.js`,
        params: [],
    },
];
