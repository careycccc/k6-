/**
 * freeWeeklySuite 造数 Node 包装器（并行 spawn 4 个商户进程，负责落盘）
 *
 * 2026-12-03用户要求"执行命令要最简单，因为每天会固定执行这几个商户的数据"——照抄
 * `groupRechargeWithdrawReport/accountSeedRunner.js`已验证过的现成范式：k6沙箱无法
 * 写文件，且项目请求层在同进程内只能绑定一个商户，所以不是"一个k6进程起多个VU"，而是
 * "并行spawn 4个独立k6进程，每个进程各自传 -e TENANT_ID=xxx"——4个商户天然互不干扰。
 *
 * 落盘：每个商户一份独立的 state/accounts_<tenantId>.ndjson，用
 * libs/common/ndjsonStore.js 的 loadStore/upsertRecord/saveStore（按role合并，不是
 * 整份覆盖——某个角色这次失败/没跑到，不会把之前已经成功建好的其它角色记录冲掉，重跑
 * 单个商户/单个角色都安全）。
 *
 * 用法（在本目录内运行）：
 *   node seedAllMerchantsRunner.js
 *   node seedAllMerchantsRunner.js --tenants 3006,3007    # 只跑指定商户(比如只有这两个失败需要重跑)
 */
const { spawn } = require('child_process');
const path = require('path');
const { parseArgs } = require('../../../../../libs/node/args.js');
const { loadStore, upsertRecord, saveStore, extractTaggedRecord } = require('../../../../../libs/common/ndjsonStore.js');

const args = parseArgs(process.argv);
// 默认4个商户，和 accountRoles.js 里 ROLE_MATRIX 实际用到的 tenantId 保持一致。
const tenants = (args.tenants ? args.tenants.split(',') : ['3004', '3006', '3007', '3003']).map((s) => s.trim());

const SCRIPT = 'seedAccounts.js';
const scriptDir = __dirname;
const stateDir = path.join(scriptDir, 'state');

console.log(`\n🚀 freeWeeklySuite 造数  商户=${tenants.join(',')}`);

function runOneTenant(tenantId) {
    return new Promise((resolve) => {
        const k6Args = ['run', '--summary-mode=disabled', '-q', '-e', `TENANT_ID=${tenantId}`, SCRIPT];
        console.log(`💻 [${tenantId}] k6 ${k6Args.join(' ')}`);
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
        // 多进程并行输出到同一个终端，加租户前缀避免交错看混
        const prefix = `[${tenantId}] `;
        child.stderr.on('data', (d) => { process.stderr.write(prefix + d.toString().replace(/\n(?!$)/g, `\n${prefix}`)); scan(d); });
        child.stdout.on('data', (d) => { process.stdout.write(prefix + d.toString().replace(/\n(?!$)/g, `\n${prefix}`)); scan(d); });

        child.on('error', (err) => {
            console.error(`\n❌ [${tenantId}] 无法启动 k6：${err.message}`);
            resolve({ tenantId, code: -1, records: [] });
        });
        child.on('close', (code) => {
            if (buf) handleLine(buf);
            resolve({ tenantId, code, records });
        });
    });
}

(async () => {
    const results = await Promise.all(tenants.map(runOneTenant));

    console.log(`\n${'='.repeat(60)}`);
    console.log('造数完成，各商户结果：');
    for (const { tenantId, code, records } of results) {
        if (code !== 0) {
            console.error(`❌ [${tenantId}] k6 退出码 ${code}；已提取 ${records.length} 条记录，但不落盘（避免污染）。`);
            continue;
        }
        const stateFile = path.join(stateDir, `accounts_${tenantId}.ndjson`);
        const store = loadStore(stateFile, 'role'); // 先读旧表再合并，不是新Map覆盖——重跑单个角色不影响其它已成功的角色
        for (const record of records) upsertRecord(store, record, 'role');
        saveStore(stateFile, store);
        const successCount = Array.from(store.values()).filter((r) => r.success).length;
        console.log(`✅ [${tenantId}] ${stateFile} 共${store.size}个角色记录（成功${successCount}个）`);
    }
    console.log('='.repeat(60));
})();
