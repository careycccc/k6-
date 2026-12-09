// 下载APP奖励(downloadReward)：实读盘点后发现只有一个真实可执行入口
// (downloadRewardVerify.js)，downloadRewardApi.js是被它import的纯API封装层
// (无export default/options)，不单独注册。
//
// ⚠️ 特别说明：downloadRewardVerify.js不是普通的只读业务验证脚本——它的A/F/I组
// 会故意利用两处已确认的真实安全问题去驱动验证：
//   安全问题1：手动在/api/Home/Register或/api/Home/Login的payload里传
//   clientType:2(或1)，后端对该字段零校验，配合"无需充值"模式即可绕过真实
//   APP/PWA环境骗取下载奖励发放。
//   安全问题2：fingerprint字段是browserId的原样回显，没有真实浏览器指纹采集，
//   随机化browserId即可绕过浏览器指纹限流。
// 脚本会用这两处漏洞真实注册账号、真实登录、真实(人工/订单流程)充值去触发
// 发放判定，属于真实的业务副作用操作，不是安全扫描器那种"只探测不利用"。

const TENANT_OPTS = ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'];
const DIR = 'k6/tests/api/activity/downloadReward';

module.exports = [
    // ---验证---
    {
        id: 'downloadReward.verify',
        menu: ['activity', 'downloadReward'],
        kind: 'verify',
        title: '下载APP奖励完整接口验证(含安全问题复现)',
        description: '⚠️ 写操作+安全验证脚本：A~L共12组用例，真实注册手机号账号、真实登录(含手动注入clientType伪造客户端)、'
            + '人工充值/真实订单补单流程触发首充判定、随机化browserId绕过指纹限流、http.batch并发登录探测竞态漏洞。'
            + '会真实触发下载奖励发放(真实资金/配置变更)，并在I/A/F组故意利用"clientType零校验"和"fingerprint可伪造"两处'
            + '已确认的安全问题去验证规则是否真的被绕过——不是普通只读业务核对。全程还会修改后台DownloadPage配置项'
            + '(限流额度/开关)并在结束时尽量恢复。E组IP限流"额度内放行"部分依赖出口IP历史风控状态，未配代理可能验不出完整结论。',
        scriptPath: `${DIR}/downloadRewardVerify.js`,
        params: [
            { key: 'TENANT_ID', label: '租户ID', type: 'select', required: true, default: '3004', options: TENANT_OPTS },
            { key: 'HTTP_PROXY', label: 'HTTP代理(可选，用于换出口IP验证E组IP限流"额度内应放行")', type: 'text', default: '', required: false },
            { key: 'HTTPS_PROXY', label: 'HTTPS代理(同HTTP_PROXY，建议两个一起传)', type: 'text', default: '', required: false },
        ],
    },
];
