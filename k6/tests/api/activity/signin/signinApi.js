/**
 * 每日签到API模块
 */

import { httpClient } from '../../../../libs/http/client.js';
import { logger } from '../../../../libs/utils/logger.js';
import { getTimeRandom } from '../../../utils/utils.js';

const TAG = 'DailySignIn';

/**
 * 获取每日签到活动列表
 * @param {string} adminToken - 管理员token
 * @returns {object} 活动列表
 */
export function getDailyCheckInList(adminToken) {
    logger.info(`[${TAG}] 获取每日签到活动列表`);

    const api = '/api/DailyCheckIn/GetDailyCheckInList';
    const timeData = getTimeRandom();

    const payload = {
        pageNo: 1,
        pageSize: 20,
        orderBy: 'Desc',
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, {
            params: { tags: { type: TAG, name: `${TAG}_GetList` } }
        }, false);

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 获取活动列表失败: ${parsedBody?.msg || '未知错误'}`);
            return null;
        }

        logger.info(`[${TAG}] 获取到 ${parsedBody.data?.list?.length || 0} 个活动`);
        return parsedBody.data;

    } catch (error) {
        logger.error(`[${TAG}] 获取活动列表异常: ${error.message}`);
        return null;
    }
}

/**
 * 根据ID获取每日签到活动详情
 * @param {string} adminToken - 管理员token
 * @param {number} activityId - 活动ID
 * @returns {object} 活动详情
 */
export function getDailyCheckInInfoById(adminToken, activityId) {
    logger.info(`[${TAG}] 获取活动详情: activityId=${activityId}`);

    const api = '/api/DailyCheckIn/GetDailyCheckInInfoById';
    const timeData = getTimeRandom();

    const payload = {
        id: activityId,
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, {
            params: { tags: { type: TAG, name: `${TAG}_GetInfo` } }
        }, false);

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 获取活动详情失败: ${parsedBody?.msg || '未知错误'}`);
            return null;
        }

        return parsedBody.data;

    } catch (error) {
        logger.error(`[${TAG}] 获取活动详情异常: ${error.message}`);
        return null;
    }
}

/**
 * 手动领取每日签到奖励
 * @param {string} userToken - 用户token
 * @param {number} activityId - 活动ID
 * @param {number} rewardType - 奖励类型
 * @returns {object} 领取结果
 */
export function receiveDailyCheckInReward(userToken, activityId, rewardType = 0) {
    logger.info(`[${TAG}] 手动领取签到奖励: activityId=${activityId}, rewardType=${rewardType}`);

    const api = '/api/Activity/ReceiveDailyCheckInReward';
    const timeData = getTimeRandom();

    const payload = {
        activityId: activityId,
        rewardType: rewardType,
        language: timeData.language,
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(userToken);
        const response = httpClient.post(api, payload, {
            params: { tags: { type: TAG, name: `${TAG}_Receive` } }
        }, true);

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 领取奖励失败: ${parsedBody?.msg || '未知错误'}`);
            return {
                success: false,
                msg: parsedBody?.msg || '未知错误',
                msgCode: parsedBody?.msgCode
            };
        }

        logger.info(`[${TAG}] 领取奖励成功`);
        return {
            success: true,
            data: parsedBody.data
        };

    } catch (error) {
        logger.error(`[${TAG}] 领取奖励异常: ${error.message}`);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * 获取用户每日签到记录（奖励领取记录表）。
 * 2026-12-05确认：后台"奖励领取记录"tab本身支持不传userId查全部会员的记录（用内置浏览器
 * 实抓确认，不筛选时payload里完全没有userId这个key），用来做"活动报表"核对时需要这种
 * "查全部会员明细"的用法，不只是"查单个会员"。
 * **`activityId`参数已实测确认对这个接口无效**（这个tab的UI上也确实没有"活动ID"精确筛选框，
 * 只有"活动名称"模糊搜索——2026-12-05第一次实现时想当然地假设和GetDailyCheckInTotalReport
 * 一样支持activityId，结果查3个不同活动拿到了完全相同的记录，才发现这个参数被服务端忽略了）。
 * 需要"只要某个活动的记录"时，调用方自己对返回的`list`按`r.activityId`做本地过滤，不要再往
 * payload里塞activityId。
 * 为了不破坏现有调用方（套件里大量脚本都在用`getDailyCheckInUserList(adminToken, userId, start, end)`
 * 这个4参数形式），`userId`保持可选但位置不变。
 * @param {string} adminToken - 管理员token
 * @param {number|string|null|undefined} userId - 用户ID，不传/传null/undefined则不按会员筛选（查全部会员）
 * @param {string} [startDate] - 开始日期 (格式: YYYY-MM-DD HH:mm:ss)
 * @param {string} [endDate] - 结束日期 (格式: YYYY-MM-DD HH:mm:ss)
 * @param {object} [opts]
 * @param {number} [opts.pageNo=1]
 * @param {number} [opts.pageSize=20]
 * @returns {object} 签到记录，{list, summary:{userCountTotal, rewardAmountTotal}, pageNo, totalPage, totalCount}
 */
export function getDailyCheckInUserList(adminToken, userId, startDate, endDate, opts = {}) {
    logger.info(`[${TAG}] 获取签到记录: userId=${userId ?? '全部'}`);

    const api = '/api/DailyCheckIn/GetDailyCheckInUserList';
    const timeData = getTimeRandom();

    const payload = {
        startDate: startDate,
        endDate: endDate,
        pageNo: opts.pageNo || 1,
        pageSize: opts.pageSize || 20,
        orderBy: 'Desc',
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };
    if (userId !== undefined && userId !== null) {
        payload.userId = String(userId);
    }

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, {
            params: { tags: { type: TAG, name: `${TAG}_UserList` } }
        }, false);

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 获取签到记录失败: ${parsedBody?.msg || '未知错误'}`);
            return null;
        }

        return parsedBody.data;

    } catch (error) {
        logger.error(`[${TAG}] 获取签到记录异常: ${error.message}`);
        return null;
    }
}

/**
 * 获取每日签到"活动报表"（2026-12-05用内置浏览器实抓确认）。
 * 返回逐日逐活动的统计行(`list`)和不分日期/活动的合计行(`summary`)。
 * 新类型专属字段（老类型活动恒为0/'-'）：checkInUserCount/checkInAmount(今日签到，不含补签)、
 * resignUserCount/resignCount(补签人数/次数)、milestoneUserCount/milestoneAmount(累计签到奖励)、
 * premiumUserCount/premiumAmount(充值加赠，3004是多档位都可领模式——一人一天可能领多档，
 * premiumAmount是当天该活动全部充值加赠记录金额的合计，不是"只取最高一档"或"只算一笔"）。
 * @param {string} adminToken
 * @param {object} [opts]
 * @param {number|string} [opts.activityId] 不传则查该商户全部签到活动
 * @param {number} [opts.pageNo=1]
 * @param {number} [opts.pageSize=20]
 * @returns {object|null} {list, summary, pageNo, totalPage, totalCount}
 */
export function getDailyCheckInTotalReport(adminToken, opts = {}) {
    logger.info(`[${TAG}] 获取活动报表: activityId=${opts.activityId ?? '全部'}`);

    const api = '/api/DailyCheckIn/GetDailyCheckInTotalReport';
    const timeData = getTimeRandom();

    const payload = {
        pageNo: opts.pageNo || 1,
        pageSize: opts.pageSize || 20,
        orderBy: 'Desc',
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };
    if (opts.activityId !== undefined && opts.activityId !== null) {
        payload.activityId = String(opts.activityId);
    }

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, {
            params: { tags: { type: TAG, name: `${TAG}_TotalReport` } }
        }, false);

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 获取活动报表失败: ${parsedBody?.msg || '未知错误'}`);
            return null;
        }

        return parsedBody.data;

    } catch (error) {
        logger.error(`[${TAG}] 获取活动报表异常: ${error.message}`);
        return null;
    }
}
