/**
 * 「机器管理」—— 对标 RunnerGo 的机器管理/机器池，但当前没有多台真实机器，退化成
 * 本机多进程并行版：把"压测计划"的总并发数拆成 N 份，本机同时 spawn N 个 k6
 * 子进程各自跑一份，指标按时间窗口合并成一份报表(见 distributedRunner.js)。
 * 这里只负责两件事：持久化"并行度(workerCount)"这一个全局配置、读本机实时资源快照。
 *
 * 架构上留了后续"真有多台机器"时的扩展余地：machine 列表天然可以从"只有本机
 * 一条"扩展成"多条，每条带自己的 host/资源"，但那是真有机器时再做的事，现在
 * 不为了假设的未来过度设计，先只实现当前真实场景。
 */

const os = require('os');
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, '..', 'registry', 'machinePool.json');

function round(n, digits = 2) {
    const f = Math.pow(10, digits);
    return Math.round(n * f) / f;
}

/** 本机 CPU 核心数——并行度的硬上限，超过核心数开 worker 只会互相抢占，不会更快。 */
function maxWorkers() {
    return Math.max(1, os.cpus().length);
}

function getConfig() {
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    } catch (e) {
        return { workerCount: 1 }; // 读不到配置文件 = 没配置过，默认不并行，不改变现有脚本的行为
    }
    const n = Math.max(1, Math.min(maxWorkers(), Math.floor(Number(raw.workerCount) || 1)));
    return { workerCount: n };
}

function saveConfig(workerCount) {
    const n = Math.max(1, Math.min(maxWorkers(), Math.floor(Number(workerCount) || 1)));
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ workerCount: n }, null, 2));
    return { workerCount: n };
}

/**
 * 本机实时资源快照。Windows 下 os.loadavg() 固定返回 [0,0,0](Node 官方文档写明的平台限制，
 * 不是没采集到)，如实标注 unsupported，不假装有数据。
 */
function getSnapshot() {
    const cpus = os.cpus();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const platform = os.platform();
    return {
        hostname: os.hostname(),
        platform,
        cpuCount: cpus.length,
        cpuModel: (cpus[0] && cpus[0].model) || '',
        totalMemGB: round(totalMem / 1024 / 1024 / 1024),
        freeMemGB: round(freeMem / 1024 / 1024 / 1024),
        usedMemPercent: round(((totalMem - freeMem) / totalMem) * 100),
        loadAvgSupported: platform !== 'win32',
        loadAvg: os.loadavg(),
        maxWorkers: maxWorkers(),
        workerCount: getConfig().workerCount,
    };
}

module.exports = { getConfig, saveConfig, getSnapshot, maxWorkers };
