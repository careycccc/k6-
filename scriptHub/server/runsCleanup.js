/**
 * 「运行记录」保留上限 —— 用户要求：scriptHub/runs/ 最多保留 10 条，超过 10 条
 * 就把最早的一条删掉。和"报告管理"(reportsStore.js，长期追加不清理)是分开的两件事：
 * runs/ 下的是执行"过程"数据(tailLines/points.ndjson/raw-k6-output.ndjson 这些)，
 * 留太多没意义，复盘真正要看的结论已经在跑的时候就被转存进报告管理了；这里只负责
 * 控制 runs/ 目录本身的大小。
 *
 * 两种既有存储形态都要认：
 *   - 裸 <uuid>.json 文件(一期同步 runner.js 产出)
 *   - <uuid>/ 目录(二期异步 liveRunner.js 产出，里面的 meta.json 才是权威数据源)
 * 正在跑(status 是 running/stopping)的目录永远不清理——避免把"进程还在写文件、
 * 只是这一轮排到了第11名"的记录物理删掉，那样会导致进程后续写盘报错/数据丢失。
 * 这意味着"最多10条"在有运行中任务时可能被短暂突破，等它跑完触发下一次清理就
 * 会补回去，这是故意的取舍，不是 bug。
 */

const fs = require('fs');
const path = require('path');

const RUNS_DIR = path.join(__dirname, '..', 'runs');
const MAX_RUNS = 10;

function pruneOldRuns() {
    let entries;
    try {
        entries = fs.readdirSync(RUNS_DIR, { withFileTypes: true });
    } catch (e) {
        return;
    }

    const items = [];
    for (const ent of entries) {
        const full = path.join(RUNS_DIR, ent.name);
        if (ent.isFile() && ent.name.endsWith('.json')) {
            let startedAt;
            try {
                const data = JSON.parse(fs.readFileSync(full, 'utf-8'));
                startedAt = data.startedAt;
            } catch (e) {
                continue; // 读不出来就不参与清理判断，留着总比误删安全
            }
            if (!startedAt) continue;
            items.push({ startedAt, remove: () => fs.unlinkSync(full) });
        } else if (ent.isDirectory()) {
            const metaPath = path.join(full, 'meta.json');
            let meta;
            try {
                meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
            } catch (e) {
                continue;
            }
            if (meta.status === 'running' || meta.status === 'stopping') continue; // 正在跑的不清
            if (!meta.startedAt) continue;
            items.push({ startedAt: meta.startedAt, remove: () => fs.rmSync(full, { recursive: true, force: true }) });
        }
    }

    items.sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt)); // 新→旧
    const toRemove = items.slice(MAX_RUNS); // 排在第11名及以后的(都是较旧的)
    for (const it of toRemove) {
        try { it.remove(); } catch (e) { /* 单条清理失败不影响其它条 */ }
    }
}

module.exports = { pruneOldRuns, MAX_RUNS };
