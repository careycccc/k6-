/**
 * 提现洪水压测 - Node 包装器
 * 跑 withdrawFlood.test.js，补上一个账号池前置步骤：账号池文件不存在时
 * (仅限用默认路径的情况)自动先跑 collect-users.js 采集，采集完再接着跑压测。
 *
 * ⚠️ 这是真实往后台发起大量提现订单(默认6000笔，只发起不审核)的破坏性压测，
 *    用于验证"后台在大量待审核提现订单下是否卡顿"，不是安全性验证，请确认
 *    在可以承受这个数据量的测试环境上执行。
 *
 * 用法（在 withdraw 目录运行）：
 *   # 默认参数(账号池用默认路径 ../activity/firebase/2.txt，不存在会自动采集200个账号)
 *   node withdrawFloodRunner.js --tenant 3004
 *   # 自定义规模/金额区间
 *   node withdrawFloodRunner.js --tenant 3004 --vus 20 --total 6000 --min-amount 100 --max-amount 600
 *   # 指定渠道账号池(首次自动采集时按此渠道过滤)
 *   node withdrawFloodRunner.js --tenant 3004 --pool-package-id 2
 *   # 已有账号池文件，直接用(不触发自动采集，不管文件里有多少行)
 *   node withdrawFloodRunner.js --tenant 3004 --pool-file ../activity/firebase/2.txt
 *
 * 参数：
 *   --tenant            租户ID（默认 3004）
 *   --vus               并发VU数（默认 20）
 *   --total             全局提现发起总数封顶（默认 6000）
 *   --min-amount        单笔提现下限（默认 100）
 *   --max-amount        单笔提现上限（默认 600）
 *   --stop-balance      余额低于此值换账号（默认 500）
 *   --topup-to          余额不足时上分补到此值（默认 15000）
 *   --gap               每笔提现间隔秒（默认 4）
 *   --max-duration      k6场景最大运行时长（默认 3h）
 *   --pool-file         账号池文件路径（可选；不传=用withdrawFlood.test.js自己的默认值
 *                       ../activity/firebase/2.txt，这是唯一会触发"自动采集"检查的路径；
 *                       显式传别的路径时只检查是否存在，不自动采集）
 *   --pool-target       账号池为空时自动采集的目标条数（默认 200）
 *   --pool-package-id   账号池为空时自动采集的渠道过滤（可选，不传=全部渠道）
 *
 * ⚠️ 账号池 vs 充值额要匹配(见 withdrawFlood.test.js 文件头注释)：池子/额度不足时
 *    耗尽的 VU 会空转，实际发起数 < TOTAL —— 报告会如实标出。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('../../../libs/node/args.js');

const args = parseArgs(process.argv);

const tenant = args.tenant || '3004';
const vus = args.vus || '20';
const total = args.total || '6000';
const minAmount = args['min-amount'] || '100';
const maxAmount = args['max-amount'] || '600';
const stopBalance = args['stop-balance'] || '500';
const topupTo = args['topup-to'] || '15000';
const gap = args.gap || '4';
const maxDuration = args['max-duration'] || '3h';
const poolFileArg = args['pool-file'] || '';
const poolTarget = args['pool-target'] || '200';
const poolPackageId = args['pool-package-id'] || '';

const scriptDir = __dirname;
const SCRIPT = 'withdrawFlood.test.js';
const DEFAULT_POOL_FILE = '../activity/firebase/2.txt';
const poolFileRelative = poolFileArg || DEFAULT_POOL_FILE;
const poolFileAbs = path.resolve(scriptDir, poolFileRelative);
const usingDefaultPoolFile = !poolFileArg; // 只有用默认路径才允许自动采集

/** 包装 spawn 成 Promise，透传 stdout/stderr，resolve(exitCode) */
function runChild(bin, spawnArgs, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, spawnArgs, { cwd, windowsHide: true });
        child.stdout.on('data', (d) => process.stdout.write(d));
        child.stderr.on('data', (d) => process.stderr.write(d));
        child.on('error', (err) => reject(err));
        child.on('close', (code) => resolve(code));
    });
}

function countPoolLines(file) {
    try {
        return fs.readFileSync(file, 'utf-8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).length;
    } catch (e) {
        return 0;
    }
}

async function ensurePool() {
    if (fs.existsSync(poolFileAbs)) {
        const n = countPoolLines(poolFileAbs);
        console.log(`[FloodRunner] ✅ 账号池已存在：${poolFileAbs}（${n} 行），直接使用，不自动重新采集`);
        if (n === 0) {
            console.warn(`[FloodRunner] ⚠️ 账号池文件存在但为空，withdrawFlood.test.js的setup()会直接报错退出`);
        }
        return;
    }

    if (!usingDefaultPoolFile) {
        console.error(`[FloodRunner] ❌ 指定的账号池文件不存在：${poolFileAbs}`);
        console.error(`[FloodRunner]    显式传了 --pool-file 时不会自动采集，请先手动生成这个文件，或改回默认路径让它自动采集`);
        process.exit(1);
    }

    console.log(`[FloodRunner] ℹ️ 账号池文件不存在：${poolFileAbs}`);
    console.log(`[FloodRunner] ℹ️ 使用的是默认路径，自动先跑 collect-users.js 采集 ${poolTarget} 个账号...`);

    const collectDir = path.resolve(scriptDir, '..', '..', '..', 'playwrith');
    const collectEnv = {
        ...process.env,
        TENANT: tenant,
        TARGET: poolTarget,
    };
    if (poolPackageId) collectEnv.PACKAGE_ID = poolPackageId;

    const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['collect-users.js'], {
            cwd: collectDir,
            windowsHide: true,
            env: collectEnv,
        });
        child.stdout.on('data', (d) => process.stdout.write(d));
        child.stderr.on('data', (d) => process.stderr.write(d));
        child.on('error', (err) => reject(err));
        child.on('close', (c) => resolve(c));
    });

    if (code !== 0) {
        console.error(`\n[FloodRunner] ❌ collect-users.js 采集失败(退出码${code})，无法继续压测`);
        process.exit(code || 1);
    }
    if (!fs.existsSync(poolFileAbs)) {
        console.error(`\n[FloodRunner] ❌ collect-users.js 跑完了但账号池文件仍不存在：${poolFileAbs}（可能租户没有符合条件的会员，或PACKAGE_ID过滤后为空）`);
        process.exit(1);
    }
    console.log(`[FloodRunner] ✅ 采集完成：${poolFileAbs}（${countPoolLines(poolFileAbs)} 行）\n`);
}

async function main() {
    console.log(`\n🚀 提现洪水压测  租户=${tenant}`);
    console.log(`   并发=${vus}  目标发起=${total}  金额=[${minAmount},${maxAmount}]  间隔=${gap}s  最大时长=${maxDuration}`);
    console.log(`⚠️  这会往后台真实发起最多 ${total} 笔提现订单(只发起不审核)，用于测后台在大量待审核订单下是否卡顿，请确认当前环境能承受`);

    await ensurePool();

    const envs = {
        TENANT: tenant,
        VUS: vus,
        TOTAL: total,
        MIN_AMOUNT: minAmount,
        MAX_AMOUNT: maxAmount,
        STOP_BALANCE: stopBalance,
        TOPUP_TO: topupTo,
        GAP: gap,
        MAX_DURATION: maxDuration,
    };
    if (poolFileArg) envs.POOL_FILE = poolFileArg;

    const eArgs = Object.entries(envs).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    const k6Args = ['run', '--summary-mode=disabled', '-q', ...eArgs, SCRIPT];

    console.log(`\n💻 k6 ${k6Args.join(' ')}   (cwd=${scriptDir})\n`);

    const floodLines = [];
    const child = spawn('k6', k6Args, { cwd: scriptDir, windowsHide: true });

    let buf = '';
    function scan(chunk) {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i);
            if (line.includes('[Flood]')) floodLines.push(line);
            buf = buf.slice(i + 1);
        }
    }
    child.stderr.on('data', (d) => { process.stderr.write(d); scan(d); });
    child.stdout.on('data', (d) => { process.stdout.write(d); scan(d); });

    child.on('error', (err) => {
        console.error(`\n❌ 无法启动 k6：${err.message}（请确认 k6 已在 PATH 中）`);
        process.exit(1);
    });

    child.on('close', (code) => {
        if (buf && buf.includes('[Flood]')) floodLines.push(buf);

        if (code !== 0) {
            console.error(`\n❌ k6 退出码 ${code}；不落档。`);
            process.exit(code);
        }

        const report = floodLines.length > 0
            ? floodLines.join('\n')
            : `(未捕获到[Flood]汇总行，可能脚本提前异常退出，但k6退出码为0；租户=${tenant} 目标发起=${total}）`;
        const f = path.join(scriptDir, 'withdraw_flood_result.txt');
        fs.writeFileSync(f, `租户：${tenant}    时间：${new Date().toISOString()}\n\n${report}\n`, 'utf-8');
        console.log(`\n✅ 结果已写入 ${f}`);
    });
}

main().catch((err) => {
    console.error(`\n❌ FloodRunner 异常：${err.message}`);
    process.exit(1);
});
