/**
 * 首充分析扩展(STORY #2377) —— Day1 造数 Node 包装器
 *
 * k6 沙箱无法写文件，day1Seed.js 只负责 console.log('##ACCT##'+JSON.stringify(...))，
 * 这里 spawn 一个 k6 子进程、逐行扫描 stdout/stderr 提取 ##ACCT## 标记行，
 * 真正落盘到 state/accounts_<tenantId>.ndjson（照抄 accountSeedRunner.js 的范式）。
 *
 * 用法（在本目录内运行）：
 *   node day1SeedRunner.js --tenant 3004
 *   node day1SeedRunner.js --tenant 3004 --new-reg-count 40 --vip0-count 40
 */

const { spawn } = require('child_process');
const path = require('path');
const { parseArgs } = require('../../../../libs/node/args.js');
const { saveStore, extractTaggedRecord } = require('../../../../libs/common/ndjsonStore.js');

const args = parseArgs(process.argv);
const tenantId = args.tenant || args.tenantId;
if (!tenantId) {
    console.error('❌ 缺少 --tenant 参数，例如: node day1SeedRunner.js --tenant 3004');
    process.exit(1);
}

const SCRIPT = 'day1Seed.js';
const scriptDir = __dirname;
const stateDir = path.join(scriptDir, 'state');
const stateFile = path.join(stateDir, `accounts_${tenantId}.ndjson`);

const envs = { TENANT_ID: tenantId };
if (args['new-reg-count']) envs.NEW_REG_COUNT = args['new-reg-count'];
if (args['vip0-count']) envs.VIP0_COUNT = args['vip0-count'];
if (args['country-code']) envs.COUNTRY_CODE = args['country-code'];
if (args['invite-code']) envs.INVITE_CODE = args['invite-code'];
if (args['package-type']) envs.PACKAGE_TYPE = args['package-type'];

const eArgs = Object.entries(envs).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
const k6Args = ['run', '--summary-mode=disabled', '-q', ...eArgs, SCRIPT];

console.log(`\n🚀 Day1 造数（首充分析扩展） 租户=${tenantId}`);
console.log(`💻 k6 ${k6Args.join(' ')}`);

const child = spawn('k6', k6Args, { cwd: scriptDir, windowsHide: true });

const records = [];
let buf = '';
function handleLine(line) {
    const record = extractTaggedRecord(line, 'ACCT');
    if (record) records.push(record);
}
function scan(chunk) {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
    }
}
child.stdout.on('data', (d) => { process.stdout.write(d); scan(d); });
child.stderr.on('data', (d) => { process.stderr.write(d); scan(d); });

child.on('error', (err) => {
    console.error(`\n❌ 无法启动 k6：${err.message}`);
    process.exit(1);
});

child.on('close', (code) => {
    if (buf) handleLine(buf);

    if (code !== 0) {
        console.error(`\n❌ k6 退出码 ${code}；已提取 ${records.length} 条记录，但不落盘（避免污染）。`);
        process.exit(code);
        return;
    }

    const store = new Map();
    for (const record of records) {
        store.set(String(record.account), record);
    }
    saveStore(stateFile, store);

    const roleCount = { newReg: 0, vip0Old: 0 };
    for (const r of store.values()) {
        if (roleCount[r.role] !== undefined) roleCount[r.role]++;
    }
    console.log(`\n✅ ${stateFile} 共落盘 ${store.size} 个账号（newReg=${roleCount.newReg}, vip0Old=${roleCount.vip0Old}）`);
});
