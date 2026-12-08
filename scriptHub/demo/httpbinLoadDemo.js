/**
 * 本平台自带的压测效果演示脚本 —— 用于验证"实时报告/聚合对比"功能，不是业务测试脚本。
 *
 * 背景：实查发现仓库里现有的 4 个"性能测试"脚本
 * （k6/tests/performance/{load/normal-load,load/spike,stress/stress,endurance/endurance}.test.js）
 * 全部 import 了一个不存在的模块 k6/data/loader/accountLoader.js，现在跑不起来（详见
 * scriptHub 设计方案"二期"一节的记录）；而 k6/tests/api/script/*.js 实际是单VU单次的功能
 * 冒烟测试，不是真正可配置并发的压测脚本。为了能真实跑通并验证新增的压测报告/聚合对比
 * 功能（而不是画个界面就交差），这里新增一个不依赖项目后端/账号/CSV 数据文件的独立
 * demo：固定打公网 httpbin.org 的几个不同路径，用 ramping-vus 爬坡制造出真实的并发/
 * 耗时/错误率曲线。
 *
 * 用法：k6 run httpbinLoadDemo.js
 * 参数（均可选，带默认值）：
 *   PEAK_VUS  峰值并发数，默认 15
 *   DURATION  总时长（含爬坡+稳定+收尾），默认按阶段写死约 40~50 秒
 */

import http from 'k6/http';
import { check, sleep } from 'k6';

const PEAK_VUS = parseInt(__ENV.PEAK_VUS || '15', 10);

export const options = {
    scenarios: {
        demo: {
            executor: 'ramping-vus',
            startVUs: 1,
            stages: [
                { duration: '10s', target: PEAK_VUS },   // 爬坡
                { duration: '20s', target: PEAK_VUS },   // 稳定并发
                { duration: '10s', target: 0 },          // 收尾
            ],
            gracefulRampDown: '5s',
        },
    },
};

export default function () {
    // 三个不同路径 = 报告里三条不同的"接口(api_name)"曲线，便于验证按接口聚合的效果。
    const r1 = http.get('https://httpbin.org/get');
    check(r1, { 'GET /get 状态200': (res) => res.status === 200 });

    const r2 = http.get('https://httpbin.org/delay/1');
    check(r2, { 'GET /delay/1 状态200': (res) => res.status === 200 });

    // 故意打一个会偶发非 2xx 的路径(httpbin /status/500 固定500)，验证错误率/错误区展示。
    if (Math.random() < 0.15) {
        const r3 = http.get('https://httpbin.org/status/500');
        check(r3, { 'GET /status/500 状态200(预期部分会失败)': (res) => res.status === 200 });
    }

    sleep(Math.random() * 0.5 + 0.3);
}
