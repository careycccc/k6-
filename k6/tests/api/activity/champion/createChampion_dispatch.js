/**
 * ⚠️ 非幂等：重复执行不保证被 6026"该游戏已有活动"拦截。2026-12-23 实测过——已存在
 * 一条 ARLottery/WinGo_30S 排期活动(id=600019)的情况下再跑一次本脚本，没有撞 6026，
 * 而是真的新建出了第2条完全重复的记录(id=600021)。真实拦截条件未知（可能只拦截"当前
 * 正在进行中"而不拦截"未来排期"）。实跑前后都应该用 identifyChampionTestData.js
 * 核对候选列表，避免像这次一样产生重复测试数据。
 */
import { createChampion } from './createChampion.js';
import { logger } from '../../../../libs/utils/logger.js';
import { AdminLogin } from '../../login/adminlogin.test.js';

export default function () {
    // K6 requires a default function. We wrap the existing createChampion logic.
    // Get admin token using AdminLogin function
    const token = AdminLogin(true);

    if (!token) {
        logger.error(`[createChampion_dispatch] 后台登录失败，无法创建活动`);
        return;
    }

    logger.info(`[createChampion_dispatch] Executing createChampion flow for platform: ${__ENV.TENANT_ID || 'default'}`);

    const result = createChampion({ token: token });

    logger.info(`[createChampion_dispatch] Result: ${JSON.stringify(result)}`);
}
