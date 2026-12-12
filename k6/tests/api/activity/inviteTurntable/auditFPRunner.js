/**
 * 邀请转盘 · 出款自动审核 · "浏览器指纹"拒绝规则验证(需求2142 R7/R8) —— Node 包装器
 *
 * 固化6条用例(移植自同项目 Go 参照版 k6-go/pkg/activity/auditfpcase.go，
 * 2026-10-23在3004手工验证通过)：
 *   FP_self_reject / FP_subs_reject / FP_stranger_noeffect / FP_all_distinct_pass /
 *   FP_all_empty_pass（以上5条单段式，直接spawn一次k6） /
 *   FP_diff_ip_same_fp_pass（三段式：setup直连 → proxysubs走代理 → finish直连，
 *     k6本身不能在同一进程内切换出口IP，必须分三次独立进程跑，中间那次临时给
 *     子进程注入 HTTP_PROXY/HTTPS_PROXY 环境变量）。
 *
 * 这几条用例要求的后台"自动审核拒绝规则"开关状态各不相同，具体看每条用例打印的
 * backendSetup 提示，本脚本不会替你去后台切换。
 *
 * 用法：
 *   # 跑全部单段式用例(默认不含需要代理的那条，除非显式 --cases 指定或传了 --proxy)
 *   node auditFPRunner.js --tenant 3004
 *
 *   # 只跑其中一条
 *   node auditFPRunner.js --tenant 3004 --cases FP_self_reject
 *
 *   # 跑需要代理的那条(先确认本地代理工具在跑，比如v2rayN/Clash，拿到其本地HTTP代理监听地址)
 *   node auditFPRunner.js --tenant 3004 --cases FP_diff_ip_same_fp_pass --proxy http://127.0.0.1:10808
 *
 *   # 换租户时阈值可能不同(3004=2，3101UAT=3)，按后台"同浏览器指纹关联数>=X"实际配置传
 *   node auditFPRunner.js --tenant 3101 --fp-threshold 3
 *
 * 参数：
 *   --cases         逗号分隔的用例名，不传=跑全部单段式用例(不含代理那条，除非单独指定)
 *   --tenant        租户（默认 3004）
 *   --fp-threshold  后台"同浏览器指纹关联数>=X"配置的阈值（默认 2）
 *   --proxy         HTTP/HTTPS代理地址，FP_diff_ip_same_fp_pass专用（如 http://127.0.0.1:10808）
 *   --audit-wait    自动审核等待秒数（默认脚本内 300，比普通R1-R5用例更宽松）
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { parseArgs } = require('../../../../libs/node/args.js');

const args = parseArgs(process.argv);
const tenant = args.tenant || process.env.TENANT_ID || '3004';
const fpThreshold = args['fp-threshold'] || '2';
const proxy = args.proxy || '';
const auditWait = args['audit-wait'] || '';

const ALL_SINGLE_CASES = ['FP_self_reject', 'FP_subs_reject', 'FP_stranger_noeffect', 'FP_all_distinct_pass', 'FP_all_empty_pass'];
const PROXY_CASE = 'FP_diff_ip_same_fp_pass';

let cases;
if (args.cases) {
    cases = args.cases.split(',').map((s) => s.trim()).filter(Boolean);
} else {
    cases = [...ALL_SINGLE_CASES];
    if (proxy) cases.push(PROXY_CASE); // 没传--proxy就不默认跑这条，避免白等一次必然"直连"的无意义结果
}

const SCRIPT = 'auditFPVerify.js';
const scriptDir = __dirname;
const STATE_DIR = path.join(scriptDir, 'state');
const results = [];
const AUDIT_MARKER_RE = /##AUDITFP## ([A-Za-z0-9+/=]+)/;
const FPSTATE_MARKER_RE = /##FPSTATE## ([A-Za-z0-9+/=]+)/;

function ensureStateDir() {
    try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch (e) { /* 已存在忽略 */ }
}

/** spawn 一次 k6，返回 {auditResult, fpState}（都可能是 null，取决于这次跑出现了哪个marker） */
function runK6Once(envs, label) {
    return new Promise((resolve) => {
        const eArgs = Object.entries(envs).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
        const k6Args = ['run', '--summary-mode=disabled', '-q', ...eArgs, SCRIPT];
        console.log(`\n${'─'.repeat(70)}\n🚀 ${label}\n💻 k6 ${k6Args.join(' ')}\n${'─'.repeat(70)}`);

        const childEnv = Object.assign({}, process.env);
        if (envs.HTTP_PROXY) childEnv.HTTP_PROXY = envs.HTTP_PROXY;
        if (envs.HTTPS_PROXY) childEnv.HTTPS_PROXY = envs.HTTPS_PROXY;

        const child = spawn('k6', k6Args, { cwd: scriptDir, windowsHide: true, env: childEnv });
        let buf = '';
        let auditResult = null;
        let fpState = null;
        function handle(line) {
            const am = line.match(AUDIT_MARKER_RE);
            if (am) { try { auditResult = JSON.parse(Buffer.from(am[1], 'base64').toString('utf-8')); } catch (e) { console.error('##AUDITFP## marker 解析失败', e.message); } return; }
            const fm = line.match(FPSTATE_MARKER_RE);
            if (fm) { try { fpState = JSON.parse(Buffer.from(fm[1], 'base64').toString('utf-8')); } catch (e) { console.error('##FPSTATE## marker 解析失败', e.message); } return; }
            process.stderr.write(line + '\n');
        }
        function scan(c) { buf += c.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); } }
        child.stderr.on('data', scan);
        child.stdout.on('data', (d) => process.stdout.write(d));
        child.on('error', (e) => { console.error(`❌ 启动 k6 失败: ${e.message}`); resolve({ auditResult, fpState }); });
        child.on('close', () => { if (buf) handle(buf); resolve({ auditResult, fpState }); });
    });
}

async function runSingleCase(caseId) {
    const envs = { TENANT_ID: tenant, CASE: caseId, FP_THRESHOLD: fpThreshold };
    if (auditWait) envs.AUDIT_WAIT = auditWait;
    const { auditResult } = await runK6Once(envs, `CASE ${caseId}  租户 ${tenant}`);
    if (auditResult) results.push(auditResult);
    else results.push({ case: caseId, errNote: '未捕获到 ##AUDITFP## 结果行(可能是k6本身报错/提前退出)', match: false });
}

/** FP_diff_ip_same_fp_pass 三段式：setup(直连) → proxysubs(代理) → finish(直连) */
async function runProxyCase() {
    if (!proxy) {
        console.log(`\n⏭️  跳过 ${PROXY_CASE}：未传 --proxy，无法测试"不同出口IP"这个维度(不算失败，是环境依赖)`);
        results.push({ case: PROXY_CASE, skipped: true, skipReason: '未传 --proxy，缺代理环境' });
        return;
    }
    ensureStateDir();
    const stateFile = path.join(STATE_DIR, `auditFPProxy_${tenant}.json`);

    console.log(`\n${'═'.repeat(70)}\n🚀 CASE ${PROXY_CASE}  租户 ${tenant}（三段式，共3次独立k6进程）\n${'═'.repeat(70)}`);

    // ---- 阶段1 setup：直连 ----
    const setupEnvs = { TENANT_ID: tenant, CASE: PROXY_CASE, STAGE: 'setup', FP_THRESHOLD: fpThreshold };
    const { fpState } = await runK6Once(setupEnvs, `[1/3] setup(直连)`);
    if (!fpState || !fpState.agentPhone || !fpState.wheelInviteCode || !fpState.sharedFingerprint) {
        console.error('❌ setup阶段没有拿到完整的 ##FPSTATE##(agentPhone/wheelInviteCode/sharedFingerprint)，三段式中止');
        results.push({ case: PROXY_CASE, errNote: 'setup阶段state传递失败', match: false });
        return;
    }
    fs.writeFileSync(stateFile, JSON.stringify(fpState, null, 2), 'utf-8');
    console.log(`💾 state已落盘: ${stateFile}`);

    // ---- 阶段2 proxysubs：代理 ----
    const proxyEnvs = {
        TENANT_ID: tenant, CASE: PROXY_CASE, STAGE: 'proxysubs', FP_THRESHOLD: fpThreshold,
        WHEEL_INVITE_CODE: fpState.wheelInviteCode, SHARED_FP: fpState.sharedFingerprint,
        HTTP_PROXY: proxy, HTTPS_PROXY: proxy,
    };
    await runK6Once(proxyEnvs, `[2/3] proxysubs(代理=${proxy})`);

    // ---- 阶段3 finish：直连 ----
    const finishEnvs = { TENANT_ID: tenant, CASE: PROXY_CASE, STAGE: 'finish', FP_THRESHOLD: fpThreshold, AGENT_PHONE: fpState.agentPhone };
    if (auditWait) finishEnvs.AUDIT_WAIT = auditWait;
    const { auditResult } = await runK6Once(finishEnvs, `[3/3] finish(直连)`);
    if (auditResult) results.push(auditResult);
    else results.push({ case: PROXY_CASE, errNote: 'finish阶段未捕获到 ##AUDITFP## 结果行', match: false });
}

function ask(q) {
    return new Promise((resolve) => {
        process.stdout.write(q);
        process.stdin.resume();
        process.stdin.once('data', (d) => { process.stdin.pause(); resolve(d.toString().trim()); });
    });
}

(async () => {
    for (let i = 0; i < cases.length; i++) {
        if (cases.length > 1) {
            await ask(`\n⏸️  即将跑 ${cases[i]}，请先在后台按该用例要求切换"出款自动审核拒绝规则"开关，改好后按回车继续...`);
        }
        if (cases[i] === PROXY_CASE) {
            await runProxyCase();
        } else {
            await runSingleCase(cases[i]);
        }
    }
    printReport(results, tenant);
    process.exit(0);
})();

// ================= 报表 =================
function printReport(list, tenant) {
    const bar = '━'.repeat(110);
    console.log('\n\n' + bar);
    console.log(`  📋 邀请转盘出款自动审核·浏览器指纹拒绝规则验证(需求2142 R7/R8)报表    租户 ${tenant}`);
    console.log(bar);
    if (!list.length) { console.log('  ⚠️ 无结果'); console.log(bar); return; }

    const H = ['case', 'userId', '下级', '本人充值', '下级总和', '预期', '实际(宽容判定)', '拒绝原因', '符合'];
    const rows = list.map((r) => {
        if (r.skipped) return [r.case, '-', '-', '-', '-', '-', '⏭️跳过:' + r.skipReason, '-', '—'];
        return [
            r.case,
            r.userId == null ? '-' : String(r.userId),
            r.subCount == null ? '-' : String(r.subCount),
            r.selfRecharge == null ? '-' : String(r.selfRecharge),
            r.subRechargeSum == null ? '-' : String(r.subRechargeSum),
            r.expect || '-',
            r.errNote ? ('⚠️' + r.errNote) : `${r.actual}${r.lenient ? '(宽容判定)' : ''}`,
            (r.reason !== '' && r.reason != null) ? r.reason : '-',
            r.errNote ? '—' : (r.match ? '✅' : '❌'),
        ];
    });
    const widths = H.map((h, i) => Math.max(strW(h), ...rows.map((row) => strW(row[i]))));
    const line = (cols) => '  ' + cols.map((c, i) => padTo(c, widths[i])).join(' │ ');
    console.log(line(H));
    console.log('  ' + widths.map((w) => '─'.repeat(w)).join('─┼─'));
    rows.forEach((row) => console.log(line(row)));
    console.log(bar);
    const pass = list.filter((r) => !r.skipped && !r.errNote && r.match).length;
    const fail = list.filter((r) => !r.skipped && !r.errNote && !r.match).length;
    const err = list.filter((r) => !r.skipped && r.errNote).length;
    const skip = list.filter((r) => r.skipped).length;
    console.log(`  合计 ${list.length}：✅符合 ${pass} · ❌不符 ${fail} · ⚠️造数异常 ${err} · ⏭️跳过 ${skip}`);
    console.log(bar);
}
// 中文按 2 宽度对齐
function strW(s) { s = String(s); let w = 0; for (const ch of s) w += ch.charCodeAt(0) > 255 ? 2 : 1; return w; }
function padTo(s, w) { s = String(s); return s + ' '.repeat(Math.max(0, w - strW(s))); }
