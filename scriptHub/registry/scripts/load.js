/**
 * "压测(load)"类脚本注册表 —— 走异步执行(liveRunner)，有实时报告页/聚合对比，
 * 和 seed/verify 的同步执行(runner.js)是两条不同的流水线。
 *
 * 实查发现+修复记录：
 *   - normal-load/spike/stress/endurance 四个既有性能测试脚本曾经全部 import 一个"不存在"
 *     的模块 k6/data/loader/accountLoader.js，一跑就是 module not found。真实根因不是
 *     "脚本被删了"，是 .gitignore 里裸写的 data/ 规则误伤了 k6/data/ 这整个目录，导致它
 *     下面的任何文件永远无法被 git 追踪——已把 .gitignore 改成锚定根目录的 /data/，补上
 *     了 k6/data/loader/accountLoader.js + k6/data/csv/accounts.sample.csv 占位账号池，
 *     4 个脚本现在都能正常执行了，不再需要 runnable:false/unavailableReason。
 *   - httpbinLoadDemo.js 是本平台自带的、不依赖项目后端的压测效果演示脚本，用来真实验证
 *     实时报告/聚合对比功能（菜单里和业务脚本明确区分，归在"系统管理→平台自检"）。
 */

module.exports = [
    {
        id: 'load.httpbinDemo',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '压测效果演示(httpbin)',
        description: '本平台自带、不依赖项目后端的压测演示脚本：ramping-vus爬坡到指定并发，打公网httpbin.org验证实时报告/聚合对比功能。',
        scriptPath: 'scriptHub/demo/httpbinLoadDemo.js',
        runnable: true,
        params: [
            { key: 'MODE', label: '压测模式', type: 'select', default: 'concurrency', options: [
                { value: 'concurrency', label: '并发模式(concurrency，固定VU数)' },
                { value: 'qps', label: 'QPS模式(qps，固定每秒请求数)' },
            ] },
            { key: 'PEAK_VUS', label: '峰值并发数(仅并发模式生效)', type: 'text', default: '15', required: false },
            { key: 'PEAK_RPS', label: '峰值QPS(仅QPS模式生效)', type: 'text', default: '20', required: false },
        ],
    },
    {
        id: 'load.normalLoad',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '常规负载测试(normal-load)',
        description: '模拟日常稳定并发(登录80%+注册20%)，预热→正常负载→高峰→冷却四阶段。',
        scriptPath: 'k6/tests/performance/load/normal-load.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
        ],
    },
    {
        id: 'load.spike',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '峰值脉冲测试(spike)',
        description: '模拟突发流量脉冲，验证系统应对瞬时高并发的能力。',
        scriptPath: 'k6/tests/performance/load/spike.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'SPIKE_VUS', label: '峰值并发', type: 'text', default: '200' },
        ],
    },
    {
        id: 'load.stress',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '压力极限测试(stress)',
        description: '持续加压到系统上限，寻找性能拐点。',
        scriptPath: 'k6/tests/performance/stress/stress.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'MAX_VUS', label: '最大并发', type: 'text', default: '500' },
        ],
    },
    {
        id: 'load.endurance',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '长稳耐久测试(endurance)',
        description: '长时间保持中等负载，排查内存泄漏/性能衰减。',
        scriptPath: 'k6/tests/performance/endurance/endurance.test.js',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'SOAK_MODE', label: '时长模式', type: 'select', default: 'short', options: [{ value: 'short', label: 'short(30分钟)' }, { value: 'long', label: 'long(8小时)' }] },
        ],
    },
];
