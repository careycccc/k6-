/**
 * 移植自 RunnerGo 的聚合算法（纯函数，无 IO、无状态，便于单独验证）。
 *
 * 来源与对应关系（设计方案里有完整引用，这里只留一句话提醒）：
 *   - percentile()         对应 collector-open/internal/pkg/dal/kao/result.go 的 TimeLineCalculate
 *   - aggregateWindow()    对应 collector-open 每 2 秒 ticker 里"按接口分组现算"的那段逻辑
 *   - mergeRunningTotals() 对应 RunnerGo 的 Total*(永不清零) 累加器，区别于 Stage*(每窗口清零)
 *
 * 对这类通用 HTTP 压测脚本，RunnerGo 原本区分的 tps/stps(事务) 和 rps/srps(请求) 在语义上
 * 重合——这里直接 tps=rps、stps=srps，是写在这里的明确简化，不是隐藏默认值。
 */

const MAX_SAMPLES_PER_API = 20000; // 单接口保留的原始耗时样本上限，避免长跑脚本把内存吃爆

/**
 * 把一批 k6 `--out json` 解析出的 http_req_duration Point（{data:{value,tags}}）
 * 按 tags.name 分组，并判定每条请求是否成功（优先看 expected_response 标签，没有就看
 * status 首位）。原先只在 liveRunner.js 内部用，这里提成共享实现，runner.js(一期同步
 * 执行) 和 liveRunner.js(二期异步压测) 都调同一份，不留两份拷贝。
 */
function groupPointsByApi(points) {
    const byApi = {};
    for (const p of points) {
        const tags = p.data.tags || {};
        const name = tags.name || tags.url || '(未知接口)';
        if (!byApi[name]) byApi[name] = [];
        let success;
        if (tags.expected_response !== undefined) {
            success = tags.expected_response === 'true' || tags.expected_response === true;
        } else {
            success = /^2/.test(String(tags.status || ''));
        }
        byApi[name].push({ value: p.data.value, success });
    }
    return byApi;
}

/**
 * 对已排序的数组按比例取下标（原样移植 TimeLineCalculate：line>0 且 <100 才计算）。
 */
function percentile(sortedArr, line) {
    if (!sortedArr || sortedArr.length === 0) return 0;
    if (line <= 0 || line >= 100) return sortedArr[sortedArr.length - 1];
    const idx = Math.floor((line / 100) * sortedArr.length);
    return sortedArr[Math.min(idx, sortedArr.length - 1)];
}

function round(n, digits = 2) {
    if (typeof n !== 'number' || Number.isNaN(n)) return 0;
    const f = Math.pow(10, digits);
    return Math.round(n * f) / f;
}

/**
 * 把这一个 2 秒窗口内收集到的请求点（已按 api_name 分好组）算成 RunnerGo 同款字段。
 * @param {Object<string, Array<{value:number, success:boolean}>>} byApi
 * @param {number} windowSeconds 本窗口实际时长（秒），通常是 2，最后一个不足 2 秒的窗口用实际值
 * @returns {Object<string, object>} 每个 api_name 一份这一窗口的聚合结果(Stage口径)
 */
function aggregateWindow(byApi, windowSeconds) {
    const out = {};
    for (const apiName of Object.keys(byApi)) {
        const reqs = byApi[apiName];
        if (reqs.length === 0) continue;
        const durations = reqs.map((r) => r.value).sort((a, b) => a - b);
        const successCount = reqs.filter((r) => r.success).length;
        const total = reqs.length;
        const sum = durations.reduce((a, b) => a + b, 0);
        const rps = windowSeconds > 0 ? round(total / windowSeconds) : 0;
        const srps = windowSeconds > 0 ? round(successCount / windowSeconds) : 0;
        out[apiName] = {
            total,
            success: successCount,
            avg: round(sum / total),
            max: round(durations[durations.length - 1]),
            min: round(durations[0]),
            p50: round(percentile(durations, 50)),
            p90: round(percentile(durations, 90)),
            p95: round(percentile(durations, 95)),
            p99: round(percentile(durations, 99)),
            rps,
            srps,
            tps: rps,
            stps: srps,
            errorRate: round(((total - successCount) / total) * 100),
        };
    }
    return out;
}

/**
 * 把一个窗口的聚合结果合并进"Total*"累加器（永不清零，供报告顶部聚合表用）。
 * @param {Object} totals 既有累加器(第一次传 {} 即可)，会被就地修改并返回
 * @param {Object<string, Array<{value:number, success:boolean}>>} byApi 本窗口的原始请求点
 */
function mergeRunningTotals(totals, byApi) {
    for (const apiName of Object.keys(byApi)) {
        const reqs = byApi[apiName];
        if (reqs.length === 0) continue;
        if (!totals[apiName]) {
            totals[apiName] = { total: 0, success: 0, sum: 0, max: 0, min: Infinity, samples: [] };
        }
        const t = totals[apiName];
        for (const r of reqs) {
            t.total += 1;
            if (r.success) t.success += 1;
            t.sum += r.value;
            if (r.value > t.max) t.max = r.value;
            if (r.value < t.min) t.min = r.value;
            t.samples.push(r.value);
        }
        if (t.samples.length > MAX_SAMPLES_PER_API) {
            // 封顶：丢弃最早的样本，只保留最近的，百分位会略微失真但避免内存无限增长
            t.samples.splice(0, t.samples.length - MAX_SAMPLES_PER_API);
        }
    }
    return totals;
}

/**
 * 把 Total* 累加器格式化成报告顶部"聚合表"的一行（给 columns1/column2 用的最终口径，
 * 不是某一个窗口的口径）。
 */
function formatTotalsTable(totals, elapsedSeconds) {
    const rows = [];
    for (const apiName of Object.keys(totals)) {
        const t = totals[apiName];
        if (t.total === 0) continue;
        const sorted = [...t.samples].sort((a, b) => a - b);
        const rps = elapsedSeconds > 0 ? round(t.total / elapsedSeconds) : 0;
        const srps = elapsedSeconds > 0 ? round(t.success / elapsedSeconds) : 0;
        rows.push({
            apiName,
            totalRequestNum: t.total,
            totalRequestTime: round(t.sum),
            maxRequestTime: round(t.max),
            minRequestTime: round(t.min === Infinity ? 0 : t.min),
            avgRequestTime: round(t.sum / t.total),
            p90: round(percentile(sorted, 90)),
            p95: round(percentile(sorted, 95)),
            p99: round(percentile(sorted, 99)),
            rps,
            srps,
            tps: rps,
            stps: srps,
            errorRate: round(((t.total - t.success) / t.total) * 100),
        });
    }
    return rows;
}

module.exports = { percentile, aggregateWindow, mergeRunningTotals, formatTotalsTable, groupPointsByApi, round };
