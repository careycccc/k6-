/**
 * 识别"疑似是自动化测试造的"锦标赛活动记录——只读，不做任何删除/下线动作。
 *
 * 背景：Champion/Add payload 没有任何自由文本字段（见 ../../../../libs/testDataMarker.js
 * 顶部注释），没法像站内信那样打一个 title 标记；代码库里也没有找到 Champion 的删除/
 * 下线接口（只有 GetPageList/GetChampionSetting/UpdateChampionSetting/Add），所以识别出
 * 来的候选记录需要人工去后台处理，这个脚本只负责"把候选列表列出来"这一步。
 *
 * 默认只按 vendorCode+gameCode 特征值组合筛选，不额外加时间窗口——GetPageList 返回体
 * 里是否有真正的"记录创建时间"字段未经确认过，startDate/endDate 是活动【生效期】不是
 * 【创建时间】，不能拿来当创建时间窗口用。如果确实需要按时间窗口二次收窄，显式传
 * CHAMPION_WINDOW_FIELD 指定 GetPageList 返回体里字段名，不要凭空猜一个。
 *
 * ⚠️ 已用事实证伪的错误假设（2026-12-23 实测踩过，别再犯）：曾以为 6026"该游戏已有
 * 活动"这条业务规则会保证同一 vendorCode+gameCode 同一时间不会有两条活动并存，所以
 * createChampion_dispatch.js 重复跑了一次用来验证 check() 改动，结果没有撞上 6026，
 * 而是真的新建出了第2条完全重复的记录（id=600019 和 600021 同时存在，同
 * vendorCode/gameCode/日期范围）。真实判定规则是什么、按什么条件拦截仍然未知——
 * 这意味着 createChampion_dispatch.js【不是幂等的】，重复执行会产生重复测试数据，
 * 实跑前必须先用本脚本核对一遍当前候选列表，跑完后也要再核对一遍确认没有产生新的。
 *
 * 用法：
 *   k6 run -e TENANT_ID=3007 -e CHAMPION_VENDOR_CODE=ARLottery -e CHAMPION_GAME_CODE=WinGo_30S \
 *     tests/api/activity/champion/identifyChampionTestData.js
 */
import { tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { sendQueryRequest } from '../../common/request.js';
import { findLikelyTestRecords } from '../../../../libs/testDataCleanup.js';
import { logger } from '../../../../libs/utils/logger.js';

const TENANT_ID = __ENV.TENANT_ID || __ENV.TENANT || '3007';
const VENDOR_CODE = __ENV.CHAMPION_VENDOR_CODE || 'ARLottery';
const GAME_CODE = __ENV.CHAMPION_GAME_CODE || 'WinGo_30S';
const WINDOW_FIELD = __ENV.CHAMPION_WINDOW_FIELD; // 显式指定才启用时间窗口过滤，不自动猜字段名
const WINDOW_START = __ENV.CHAMPION_WINDOW_START ? new Date(__ENV.CHAMPION_WINDOW_START).getTime() : undefined;
const WINDOW_END = __ENV.CHAMPION_WINDOW_END ? new Date(__ENV.CHAMPION_WINDOW_END).getTime() : undefined;

export const options = {
    scenarios: { identify_champion_test_data: { executor: 'per-vu-iterations', vus: 1, iterations: 1 } },
};

export default function () {
    const token = tenantAdminLogin(TENANT_ID, true);
    const result = sendQueryRequest({ pageSize: 50, pageIndex: 1 }, '/api/Champion/GetPageList', 'identifyChampionTestData', false, token, true);
    const list = (result && result.data && result.data.list) || (result && result.list) || [];

    logger.info(`[identifyChampionTestData] 租户${TENANT_ID} 锦标赛活动共${list.length}条`);

    const candidates = findLikelyTestRecords(list, {
        createdAtField: WINDOW_FIELD,
        windowStart: WINDOW_START,
        windowEnd: WINDOW_END,
        matchFields: { vendorCode: VENDOR_CODE, gameCode: GAME_CODE },
    });

    if (candidates.length === 0) {
        logger.info(`[identifyChampionTestData] 没有命中候选(vendorCode=${VENDOR_CODE} gameCode=${GAME_CODE})，可能已被清理或从未造过`);
        return;
    }

    logger.info(`[identifyChampionTestData] ⚠️ 命中${candidates.length}条候选，疑似测试数据，需人工去后台核对/处理：`);
    candidates.forEach((it) => {
        logger.info(`  id=${it.id} vendorCode=${it.vendorCode} gameCode=${it.gameCode} ${it.startDate}~${it.endDate}`);
    });
}
