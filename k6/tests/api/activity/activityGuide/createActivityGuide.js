import { logger } from '../../../../libs/utils/logger.js';
import { sendQueryRequest, sendRequest } from '../../common/request.js';
import { check, sleep } from 'k6'

/**
 * ⚠️⚠️⚠️ 高风险警告（2026-12-23质量改造批次补充，非新增风险——这是已知事实首次
 * 写进代码注释）：
 * 本脚本的 /api/ActivityGuide/UpdateGuideConfig、/UpdateGuideConfigState 都是
 * "先查出已有的'充值视频观看'引导活动记录id，再覆盖字段"模式，不是新建。
 * 运行会直接覆盖该租户已有的引导活动配置（description/videoUrl/rewardAmount等
 * 展示给会员的字段），没有任何备份机制，覆盖后无法回滚（和 systemActive 批次
 * 的 createSystemActive.js 同类风险，见那边的注释）。
 * 因为是覆盖已有记录，绝不能对 description/name/videoUrl 等字段加测试数据标记
 * （见 libs/testDataMarker.js 顶部注释第2类场景）。
 */

export const createActivityGuideTag = 'createActivityGuide';

/**
 * 创建引导活动
 * @param {*} data 
 * @returns {Object} 创建结果
 * 
 * 返回格式说明：
 * - success: true  表示活动创建成功
 * - success: false 表示跳过该活动，不进行创建
 */
export function createActivityGuide(data) {
    logger.info(`[${createActivityGuideTag}] 开始创建引导活动`);

    try {
        const token = data.token;

        if (!token) {
            logger.error(`[${createActivityGuideTag}] Token 不存在，无法创建引导活动`);
            return {
                success: false,
                tag: createActivityGuideTag,
                message: 'Token 不存在，跳过引导活动创建'
            };
        }

        // 查询引导活动
        const queryResult = queryActivityGuide(data);
        if (!queryResult.success) {
            return queryResult;
        }

        // 更新引导活动配置
        const api = "/api/ActivityGuide/UpdateGuideConfig";
        const payload = {
            "codingMultiple": 1,
            "description": "引导用户观看充值教程视频，根据观看时长发放奖励",
            "guideActivityType": 0,
            "id": queryResult.id,
            "isRepeatTriggered": false,
            "name": "充值视频观看",
            "rewardAmount": 25,   // 观看后送的金额
            "videoUrl": "https://apk.jandroveximunda.com/XpTwTQf7/rec888fduew/1dsew78432hds2.mp4",
            "viewDuration": 10, // 观看时长，单位秒
        };

        const result = sendRequest(payload, api, createActivityGuideTag, false, token, true);
        const ok = !!result;
        // 覆盖式写操作(查现有id再覆盖字段)，预期应该成功，补基础健康检查
        check(result, { [`[${createActivityGuideTag}] 更新引导活动配置应成功(覆盖式写操作)`]: () => ok });

        if (ok) {
            logger.info(`[${createActivityGuideTag}] 引导活动更新成功`);
            sleep(1);
            // 启用引导活动
            enableActivityGuide(data, queryResult.id);
            return {
                success: true,
                tag: createActivityGuideTag,
                message: '引导活动创建成功'
            };
        } else {
            logger.error(`[${createActivityGuideTag}] 引导活动更新失败`);
            return {
                success: false,
                tag: createActivityGuideTag,
                message: '引导活动更新失败'
            };
        }
    } catch (error) {
        const errorMsg = error && error.message ? error.message : String(error);
        logger.error(`[${createActivityGuideTag}] 创建引导活动时发生错误: ${errorMsg}`);
        return {
            success: false,
            tag: createActivityGuideTag,
            message: `创建引导活动失败: ${errorMsg}`
        };
    }


}


/**
 * 查询引导活动
 * @param {*} data 
 * @returns {Object} 查询结果，包含 success 和 id
 */
export function queryActivityGuide(data) {
    const api = "/api/ActivityGuide/GetGuideConfigPageList";
    const token = data.token;
    const payload = {};

    try {
        const result = sendQueryRequest(payload, api, createActivityGuideTag, false, token, true);

        // 这个脚本的唯一目的就是找到"充值视频观看"这条固定记录再覆盖，不存在
        // "查不到是正常业务态"的语境(不同于userIdHelper那种查不到账号的正常边界
        // 情况)，"列表为空"和"列表有数据但没有目标记录"都是同一件事(没查到预期
        // 配置)的两种表现，统一用一个check名字，让成功/失败分支共享同一条check
        // 才能让k6正确统计通过率(只在某个分支单独加check会让pass rate失真)
        if (!result || !result.list || result.list.length === 0) {
            logger.error(`[${createActivityGuideTag}] 查询引导活动列表为空`);
            check(null, { [`[${createActivityGuideTag}] 应能查到"充值视频观看"引导活动`]: () => false });
            return {
                success: false,
                tag: createActivityGuideTag,
                message: '查询引导活动列表为空'
            };
        }

        // 查找充值视频观看的引导活动
        const targetActivity = result.list.find(item =>
            item.name === "充值视频观看" || item.guideActivityTypeName === "视频观看"
        );
        check(targetActivity || null, { [`[${createActivityGuideTag}] 应能查到"充值视频观看"引导活动`]: () => !!targetActivity });

        if (targetActivity) {
            logger.info(`[${createActivityGuideTag}] 找到引导活动，ID: ${targetActivity.id}`);
            return {
                success: true,
                tag: createActivityGuideTag,
                message: '查询引导活动成功',
                id: targetActivity.id
            };
        } else {
            logger.error(`[${createActivityGuideTag}] 未找到充值视频观看的引导活动`);
            return {
                success: false,
                tag: createActivityGuideTag,
                message: '查询引导活动列表没有找到充值视频观看的引导活动'
            };
        }
    } catch (error) {
        const errorMsg = error && error.message ? error.message : String(error);
        logger.error(`[${createActivityGuideTag}] 查询引导活动时发生错误: ${errorMsg}`);
        return {
            success: false,
            tag: createActivityGuideTag,
            message: `查询引导活动失败: ${errorMsg}`
        };
    }
}

/**
 * 启用引导活动
 * @param {number} id 活动的id 
 */
export function enableActivityGuide(data, id) {
    const api = "/api/ActivityGuide/UpdateGuideConfigState"
    const token = data.token;
    const payload = {
        "id": id,
        "state": 1,
    }
    const result = sendRequest(payload, api, createActivityGuideTag, false, token, true);
    const ok = !!result;
    // 同样是覆盖式写操作(UpdateGuideConfigState)，预期应该成功，补基础健康检查
    check(result, { [`[${createActivityGuideTag}] 启用引导活动应成功(覆盖式写操作)`]: () => ok });
    if (!ok) {
        // 注：原代码这里是 `${result.msg}`，result已经是falsy(undefined/null)时
        // 访问.msg会再抛一次TypeError，顺手修正为不依赖result本身的固定文案
        return {
            success: false,
            tag: createActivityGuideTag,
            message: '启用引导活动失败'
        };
    }
    return {
        success: true,
        tag: createActivityGuideTag,
        message: '启用引导活动成功'
    }
}
