/**
 * k6 脚本侧的"用例级结果上报" —— 复用项目里已有的 ##TAG## base64json 标记协议
 * (同一套 MARKER_RE 正则，scriptHub/server/runner.js 和 liveRunner.js 早就在扫)，
 * 只是新增一个固定的 tag：TESTCASE。
 *
 * 为什么不用 Node 专属的方式(比如直接写文件)：这里走的是 console.log，k6 固定把它
 * 转发到 stderr(不管是不是 -q)；就算这个脚本是被 Node Runner 包装器(execMode:'node')
 * spawn 出来的子进程，Runner 自己也会把子进程 stderr 原样 process.stderr.write 透传
 * 出去 —— scriptHub 这边对子进程 stderr 的扫描是无条件的(不分 execMode)，所以哪怕隔
 * 着一层 Runner 包装，这行 marker 照样能被扫到，不需要改任何 Runner.js 文件，也不需要
 * 单独写一份 Node 版 helper。
 *
 * 用法：在验证脚本判定出"这一个用例"的结论后调一次：
 *   import { reportTestCase } from '../../../../libs/testcaseMarker.js';
 *   reportTestCase({
 *       caseName: '充值工单重复提交-USDT',
 *       scenario: '对有Wait状态USDT充值记录的会员，用相同payload连续提交两次工单',
 *       expected: '第2次提交应被拒绝(msgCode=14013 同类型进行中)',
 *       actual: `第2次返回 code=${r2.code} msgCode=${r2.msgCode} msg=${r2.msg}`,
 *       memberId: ACCOUNT,
 *       passed: r2.msgCode === 14013,
 *   });
 * 一次脚本运行可以调多次(比如同一个会员的 USDT/BankCard 两种工单各算一条用例)，
 * scriptHub 报告管理页面按"用例"而不是按"脚本运行"展示，一条 run 产出 N 条报告行。
 */
import encoding from 'k6/encoding';

export function reportTestCase(f) {
    f = f || {};
    const payload = {
        caseName: f.caseName !== undefined ? String(f.caseName) : '',
        scenario: f.scenario !== undefined ? String(f.scenario) : '',
        expected: f.expected !== undefined ? String(f.expected) : '',
        actual: f.actual !== undefined ? String(f.actual) : '',
        memberId: f.memberId !== undefined ? String(f.memberId) : '',
        // 三态：true/false=脚本已自行判定；null=没传(前端按"未判定"展示，不强行猜通过/失败)。
        passed: typeof f.passed === 'boolean' ? f.passed : null,
    };
    console.log(`##TESTCASE## ${encoding.b64encode(JSON.stringify(payload))}`);
}
