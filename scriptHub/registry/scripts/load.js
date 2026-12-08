/**
 * "压测(load)"类脚本注册表 —— 走异步执行(liveRunner)，有实时报告页/聚合对比，
 * 和 seed/verify 的同步执行(runner.js)是两条不同的流水线。
 *
 * 实查发现（写进设计方案"二期"一节，这里的注释是同一份结论的落地）：
 *   - normal-load/spike/stress/endurance 四个既有性能测试脚本全部 import 了一个不存在的
 *     模块 k6/data/loader/accountLoader.js(仓库里根本没有 k6/data/ 目录)，现在一跑就是
 *     module not found。这是修 scriptHub 功能之外发现的历史遗留问题，本次不处理——如实
 *     标 runnable:false + unavailableReason，前端据此禁用执行按钮并展示原因，不假装它们
 *     能跑。等这个依赖以后被修好，把 runnable 改回 true 即可，不用改其他任何代码。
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
            { key: 'PEAK_VUS', label: '峰值并发数', type: 'text', default: '15', required: false },
        ],
    },
    {
        id: 'load.normalLoad',
        menu: ['system', 'selfcheck'],
        kind: 'load',
        title: '常规负载测试(normal-load)',
        description: '模拟日常稳定并发(登录80%+注册20%)，预热→正常负载→高峰→冷却四阶段。',
        scriptPath: 'k6/tests/performance/load/normal-load.test.js',
        runnable: false,
        unavailableReason: '脚本 import 了不存在的模块 k6/data/loader/accountLoader.js（仓库里没有 k6/data/ 目录），当前无法执行，属于历史遗留问题，不在本次范围内修复。',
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
        runnable: false,
        unavailableReason: '脚本 import 了不存在的模块 k6/data/loader/accountLoader.js（仓库里没有 k6/data/ 目录），当前无法执行，属于历史遗留问题，不在本次范围内修复。',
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
        runnable: false,
        unavailableReason: '脚本 import 了不存在的模块 k6/data/loader/accountLoader.js（仓库里没有 k6/data/ 目录），当前无法执行，属于历史遗留问题，不在本次范围内修复。',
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
        runnable: false,
        unavailableReason: '脚本 import 了不存在的模块 k6/data/loader/accountLoader.js（仓库里没有 k6/data/ 目录），当前无法执行，属于历史遗留问题，不在本次范围内修复。',
        params: [
            { key: 'TENANT', label: '租户ID', type: 'select', default: '3004', options: ['3001', '3002', '3003', '3004', '3005', '3006', '3007', '3101'] },
            { key: 'ENVIRONMENT', label: '环境', type: 'select', default: 'local', options: ['local', 'staging', 'production'] },
            { key: 'SOAK_MODE', label: '时长模式', type: 'select', default: 'short', options: [{ value: 'short', label: 'short(30分钟)' }, { value: 'long', label: 'long(8小时)' }] },
        ],
    },
];
