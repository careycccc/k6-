/**
 * 全项目"断言补充 + 结构化测试结果记录"改造的统一入口。
 *
 * 为什么要有这个文件：项目里 check()（k6 原生断言，产出汇总统计/thresholds）和
 * reportTestCase()（../libs/testcaseMarker.js，产出 scriptHub 的 testcases.ndjson
 * 结构化记录）本来是两个独立调用，大量脚本靠 console.log 打印"期望值 vs 实际值"
 * 让人去肉眼核对，根本没有产出任何机器可读的判定结果。assertCase() 把"算出一个
 * boolean + 喂给 check() + 喂给 reportTestCase()"这三步合成一次调用，减少每个脚本
 * 改造时的样板代码。
 *
 * ⚠️ 用之前必须想清楚的事（已有真实教训，见 freeWeeklySuite/activityReportVerify.js
 * 和 memory 记录 assertion-needs-independent-data-source）：
 *   passed 必须基于【独立数据源】算出的对比结果，不能是"自洽性检查"——比如一个比率
 *   本身就是用分子分母两个同源字段现算的，这两个字段如果本身都来自同一次接口调用的
 *   同一条记录，那么"验证这个比率等式成立"查不出任何业务问题（哪怕分子分母本身都是
 *   错的，等式照样成立）。真正有效的断言，要么对比两个独立接口/独立查询路径的数据，
 *   要么对比一个固定的业务规则常量。写 passed 表达式前先问一句：如果业务逻辑真的错
 *   了，这个表达式会不会变成 false？如果答案是"不会"，这就是一次假断言，不如老实用
 *   console.log 记录观察结果，不要伪装成 assertCase()。
 *
 * 用法：
 *   import { assertCase } from '../../../../libs/testAssert.js';
 *   assertCase({
 *       caseName: '充值工单重复提交-USDT',
 *       scenario: '对有Wait状态USDT充值记录的会员，用相同payload连续提交两次工单',
 *       expected: '第2次提交应被拒绝(msgCode=14013 同类型进行中)',
 *       actual: `第2次返回 code=${r2.code} msgCode=${r2.msgCode} msg=${r2.msg}`,
 *       memberId: ACCOUNT,
 *       passed: r2.msgCode === 14013,
 *   });
 *
 * 不是每个脚本都要强行套这个 API：
 *   - 纯造数脚本（create*.js 等）天然没有"业务对不对"的判定概念，只需要最基础的
 *     check() 断言"请求本身成功"（比如 msgCode===0），不用调 assertCase()。
 *   - 探索性验证、这次运行的数据确实判定不出对错的场景，passed 可以显式传 null
 *     （reportTestCase 的三态设计：true/false=已判定，null=未判定，前端不强行猜）。
 */
import { check } from 'k6';
import { reportTestCase } from './testcaseMarker.js';

export function assertCase(f) {
    f = f || {};
    const caseName = f.caseName !== undefined ? String(f.caseName) : '';
    const expected = f.expected !== undefined ? String(f.expected) : '';
    const passed = typeof f.passed === 'boolean' ? f.passed : null;

    // passed===null（未判定）不参与 check() 计数，避免污染 k6 汇总的 checks_succeeded 比例；
    // 结构化记录那边仍然原样落盘 null，前端按"未判定"展示。
    if (passed !== null) {
        check(null, {
            [`${caseName}: ${expected}`]: () => passed,
        });
    }

    reportTestCase({
        caseName,
        scenario: f.scenario,
        expected,
        actual: f.actual,
        memberId: f.memberId,
        passed,
    });

    return passed;
}
