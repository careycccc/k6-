/**
 * 「报告管理」—— 用例级(不是脚本级)的验证结果归档，供复盘/后台查看用。
 *
 * 和 scriptHub/runs/(运行记录，最多留 10 条、超了删最早的，见 runsCleanup.js)是两回事：
 * 一次脚本运行(run)可能产出 0~N 条用例报告(比如一个会员的 USDT/BankCard 两种工单
 * 各算一条)；报告本身不受运行记录"最多10条"的限制，长期追加保留，专门给"事后复盘、
 * 在后台查某次具体验证的期望/实际/会员id"这个场景用。
 *
 * 存储：单个 ndjson 文件，一行一条用例报告，只追加不原地修改——避免"数据库"级别的
 * 复杂度，和项目里其它 store(plansStore.js) 的"纯文件、不用数据库"风格一致。
 *
 * 一条用例报告的来源：脚本里调用 k6/libs/testcaseMarker.js 的 reportTestCase()，
 * 打一行 "##TESTCASE## <base64json>"；scriptHub 现成的 markers 扫描逻辑(runner.js/
 * liveRunner.js 的 MARKER_RE)会原样收进 st.markers，等脚本跑完由调用方(runner.js/
 * liveRunner.js 的收尾阶段)把 tag==='TESTCASE' 的那些 marker 转换成报告行，调
 * appendTestCases() 落盘——这个文件本身不关心脚本是怎么跑起来的。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');
const REPORTS_FILE = path.join(REPORTS_DIR, 'testcases.ndjson');

function ensureDir() {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

/**
 * 把一次脚本运行里捕获到的 markers 数组，筛出 tag==='TESTCASE' 的部分，
 * 转换成完整的报告行并追加落盘。其余 tag 的 marker(比如 ##WO##/##NEWPAY## 这些
 * 既有的业务标记)不受影响，该怎么展示还怎么展示，这里只认 TESTCASE 这一个 tag。
 *
 * @param {Array<{tag:string, data?:object, raw?:string, decodeError?:string}>} markers
 * @param {object} runMeta { runId, scriptId, title, kind, startedAt }
 * @returns {number} 本次新写入的条数(没有 TESTCASE marker 就是 0，调用方不需要特殊处理)
 */
function appendTestCasesFromMarkers(markers, runMeta) {
    if (!Array.isArray(markers) || markers.length === 0) return 0;
    const testcaseMarkers = markers.filter((m) => m && m.tag === 'TESTCASE' && m.data);
    if (testcaseMarkers.length === 0) return 0;

    ensureDir();
    const now = new Date().toISOString();
    const lines = testcaseMarkers.map((m) => {
        const d = m.data || {};
        const row = {
            id: crypto.randomUUID(),
            runId: runMeta.runId,
            scriptId: runMeta.scriptId,
            scriptTitle: runMeta.title,
            kind: runMeta.kind,
            caseName: d.caseName || '',
            scenario: d.scenario || '',
            expected: d.expected || '',
            actual: d.actual || '',
            memberId: d.memberId || '',
            passed: typeof d.passed === 'boolean' ? d.passed : null,
            runStartedAt: runMeta.startedAt || null,
            createdAt: now,
        };
        return JSON.stringify(row);
    });
    fs.appendFileSync(REPORTS_FILE, lines.join('\n') + '\n');
    return lines.length;
}

/** 列出全部用例报告，按 createdAt 倒序(最新的排最前面)。坏行跳过，不影响其它行。 */
function listTestCases() {
    let text;
    try {
        text = fs.readFileSync(REPORTS_FILE, 'utf-8');
    } catch (e) {
        return [];
    }
    const rows = [];
    for (const line of text.split('\n')) {
        if (!line) continue;
        try {
            rows.push(JSON.parse(line));
        } catch (e) { /* 单行坏数据跳过 */ }
    }
    rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return rows;
}

module.exports = { appendTestCasesFromMarkers, listTestCases, REPORTS_DIR, REPORTS_FILE };
