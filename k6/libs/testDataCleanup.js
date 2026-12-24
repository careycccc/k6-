/**
 * 针对【无自由字段】业务对象（如 Champion 锦标赛：Add payload 只有游戏/金额/日期这类
 * 强类型字段，没有任何可写文本）的测试数据识别 helper——这类对象塞不进
 * testDataMarker.js 的标记前缀，只能靠"时间窗口 + 已知特征值组合"反推识别。
 *
 * 这套逻辑不是新发明的，是把之前站内信清理（Phase A，2026-12-23 实跑）时手工做过
 * 一遍的判断过程（"这次脚本运行是在 T0~T1 之间造的数据，且特征字段匹配我传入的
 * payload 特征值"）沉淀成可复用函数，避免每次要清理不同业务对象时重新发明一遍。
 *
 * ⚠️ 重要边界：这是"疑似"识别，不是精确标记，天然有误判风险（比如同一时间窗口内
 * 恰好有别人也创建了特征值相同的记录）。findLikelyTestRecords() 只负责筛出候选
 * 列表，不负责自动执行下线/删除——调用方必须自己核对候选列表再决定是否处理，批
 * 量下线前建议先 console.log 打印候选列表人工看一眼数量是否符合预期。
 *
 * 用法：
 *   import { findLikelyTestRecords } from '../../../../libs/testDataCleanup.js';
 *   const candidates = findLikelyTestRecords(allRecords, {
 *       createdAtField: 'createTime',   // 记录里表示创建时间的字段名
 *       windowStart: scriptStartTs,     // 脚本开始跑的时间戳(ms)，造数前记一下
 *       windowEnd: Date.now(),          // 造数后、核对前的时间戳(ms)
 *       matchFields: { vendorCode: 'ARLottery', gameCode: 'WinGo_30S' }, // 特征值组合
 *   });
 *   console.log(`[清理] 候选${candidates.length}条，预期约X条，核对无误后再调用下线接口`);
 *
 * createdAtField 对应的值既接受毫秒时间戳，也接受可被 Date 解析的字符串
 * （如后台常见的 "2026-12-23 10:00:00"）。
 */

export function findLikelyTestRecords(records, opts) {
    opts = opts || {};
    const { createdAtField, windowStart, windowEnd, matchFields } = opts;
    if (!Array.isArray(records)) return [];

    return records.filter((r) => {
        if (!r) return false;

        if (createdAtField && (windowStart !== undefined || windowEnd !== undefined)) {
            const raw = r[createdAtField];
            if (raw === undefined || raw === null) return false;
            const ts = typeof raw === 'number' ? raw : new Date(raw).getTime();
            if (Number.isNaN(ts)) return false;
            if (windowStart !== undefined && ts < windowStart) return false;
            if (windowEnd !== undefined && ts > windowEnd) return false;
        }

        if (matchFields) {
            for (const key of Object.keys(matchFields)) {
                if (r[key] !== matchFields[key]) return false;
            }
        }

        return true;
    });
}
