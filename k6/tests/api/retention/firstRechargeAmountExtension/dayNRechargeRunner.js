/**
 * 首充分析扩展(STORY #2377) —— DayN 复充 Node 包装器
 *
 * 跟 day1SeedRunner.js 的区别：这次不是从零建新Map覆盖写入，而是先
 * loadStore 读出 Day1(及之前DayN)已经落盘的完整名单，只对本次 dayNRecharge.js
 * 打印出的 ##ACCT## 记录(参与复充的那部分)做 upsertRecord 浅合并，未参与
 * 复充的账号原样保留——避免整表被覆盖丢失历史 dailyLog。
 *
 * 用法（在本目录内运行）：
 *   node dayNRechargeRunner.js --tenant 3004 --days-ago 1
 *   node dayNRechargeRunner.js --tenant 3004 --days-ago 2 --participation-rate 0.6
 */

const { spawn } = require('child_process');
const path = require('path');
const { parseArgs } = require('../../../../libs/node/args.js');
const { loadStore, upsertRecord, saveStore, extractTaggedRecord } = require('../../../../libs/common/ndjsonStore.js');

const args = parseArgs(process.argv);
const tenantId = args.tenant || args.tenantId;
if (!tenantId) {
    console.error('❌ 缺少 --tenant 参数，例如: node dayNRechargeRunner.js --tenant 3004 --days-ago 1');
    process.exit(1);
}

const SCRIPT = 'dayNRecharge.js';
const scriptDir = __dirname;
const stateDir = path.join(scriptDir, 'state');
const stateFile = path.join(stateDir, `accounts_${tenantId}.ndjson`);

const envs = { TENANT_ID: tenantId };
if (args['days-ago']) envs.DAYS_AGO = args['days-ago'];
if (args['participation-rate']) envs.PARTICIPATION_RATE = args['participation-rate'];

const eArgs = Object.entries(envs).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
const k6Args = ['run', '--summary-mode=disabled', '-q', ...eArgs, SCRIPT];

console.log(`\n🚀 DayN 复充（首充分析扩展） 租户=${tenantId}  DAYS_AGO=${envs.DAYS_AGO || '1(默认)'}`);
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
        console.error(`\n❌ k6 退出码 ${code}；已提取 ${records.length} 条复充更新记录，但不落盘（避免污染）。`);
        process.exit(code);
        return;
    }

    const store = loadStore(stateFile, 'account');
    if (store.size === 0) {
        console.warn(`⚠️ ${stateFile} 读取为空（可能首次运行时路径不对），仍会继续按本次records建新Map写入`);
    }
    for (const record of records) {
        upsertRecord(store, record, 'account');
    }
    saveStore(stateFile, store);

    console.log(`\n✅ ${stateFile} 已更新，本次参与复充并落盘 ${records.length} 条，总账号数 ${store.size}`);
});
