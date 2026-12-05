/**
 * 每日签到「免费+充值-按自然周」新类型 —— 接口封装。
 *
 * 2026-12-02 用内置浏览器 + fetch/XHR hook 实抓确认：会员侧是4个全新接口，不是复用老的
 * GetDailyCheckInList那一套（活动ID在服务端内部按当前用户自动判断，前端不传activityId）：
 *   - GetWeeklyCheckInData  查当前活动状态（含days[]/milestones[]/premiumTiers[]/resign）
 *   - WeeklyCheckIn         今日正常签到（服务端自己判断"今天是第几天"，前端不传dayIndex）
 *   - WeeklyReSign          补签（必须传dayIndex，指定补哪一天）
 *   - ClaimWeeklyReward     领取奖励——累计签到奖励和每日充值加赠**共用同一个接口**，靠
 *                           rewardSource区分：3=milestone(累计签到)，4=premium(充值加赠)；
 *                           tierValue对应档位（milestone传天数门槛，premium传金额门槛）
 * 管理端读配置沿用现有signinApi.js的getDailyCheckInInfoById（这个猜对了，复用）。
 *
 * 账变记录里 rewardSource 是否也用这个数字枚举区分来源（直接关系到Q9），这4个会员接口本身
 * 没有暴露，需要另外查GetUserFinancialList实测确认。
 */

import { sleep } from 'k6';
import http from 'k6/http';
import { httpClient } from '../../../../../libs/http/client.js';
import { resolveApiRoute } from '../../../../../config/environment.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { getTimeRandom } from '../../../../utils/utils.js';

const TAG = 'WeeklySignIn';

/**
 * rewardSource枚举——2026-12-02先确认了ClaimWeeklyReward参数里milestone/premium两个值；
 * 2026-12-03用户直接抓了GetDailyCheckInUserList(领取记录表)的真实响应，补全另外3个值
 * （recharge/daily/daily-resign），全部5个值已彻底坐实，不再是推测（见TESTCASES.md七-7.4）。
 * 注意：RECHARGE_LEGACY/DAILY/DAILY_RESIGN这3个值只在"记录表"这张表里出现过，不是
 * ClaimWeeklyReward的合法入参（那个接口只接受MILESTONE/PREMIUM两种，daily走WeeklyCheckIn
 * 专属接口、不走ClaimWeeklyReward）。
 */
export const REWARD_SOURCE = {
    RECHARGE_LEGACY: 0, // 老类型充值签到，兼容兜底记录，新类型不会产生
    DAILY: 1, // 每日签到（正常手动签到，未补签），记录表里orderNo以W结尾，resignBy=0
    DAILY_RESIGN: 2, // 每日签到（通过补签拿到），记录表里orderNo同样以W结尾，但resignBy=1
    MILESTONE: 3, // 累计签到奖励，tierValue=天数门槛（如1/3/5/7），orderNo以M{天数}结尾
    PREMIUM: 4 // 每日充值加赠，tierValue=金额门槛（如300/500/1000/2000/4000），orderNo以P{金额}结尾
};

/** days[]/premiumTiers[] 里见过的 status 取值（2026-12-02实抓归纳，非官方文档） */
export const DAY_STATUS = {
    FUTURE: 0, // 未来天数，还没到
    AVAILABLE: 1, // 今天可签
    SIGNED: 3, // 今天已签（正常签到或补签后都会变成这个）
    MISSED_OR_NOT_MET: 4 // 已过天数未签(可Re-sign) —— 跟premiumTiers里"未达标/被最高档规则挡住"共用同一个值，
    // 不能只看status，premiumTiers还要配合todayRecharge/minRecharge自己判断
};

function parseBody(response) {
    if (!response) return null;
    try {
        return typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
    } catch (error) {
        logger.error(`[${TAG}] 响应体解析失败: ${error.message}`);
        return null;
    }
}

function callMemberApi(userToken, api, extraPayload, tagName) {
    const timeData = getTimeRandom();
    const payload = {
        ...extraPayload,
        language: timeData.language,
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(userToken);
        const response = httpClient.post(
            api,
            payload,
            { tags: { type: TAG, name: `${TAG}_${tagName}` } },
            true // isDesk=true：会员前台接口
        );
        const parsedBody = parseBody(response);

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(
                `[${TAG}] ${tagName}失败: msgCode=${parsedBody?.msgCode}, msg=${parsedBody?.msg || '未知错误'}`
            );
            return { success: false, msgCode: parsedBody?.msgCode, msg: parsedBody?.msg, raw: parsedBody };
        }

        return { success: true, data: parsedBody.data, raw: parsedBody };
    } catch (error) {
        logger.error(`[${TAG}] ${tagName}异常: ${error.message}`);
        return { success: false, error: error.message };
    }
}

/**
 * 查当前用户的「免费+充值-按自然周」活动状态（会员端，无需传activityId，服务端按VIP段自动匹配）。
 * @param {string} userToken 会员token
 * @returns {{success:boolean, data?:object}} data结构见文件头注释
 */
export function getWeeklyCheckInData(userToken) {
    return callMemberApi(userToken, '/api/Activity/GetWeeklyCheckInData', {}, 'GetData');
}

/**
 * 今日正常签到（服务端自己判断"今天是第几天"；若今天已签/VIP不足会在raw.msg里给出失败原因）。
 * @param {string} userToken 会员token
 * @returns {{success:boolean, data?:{userId,rewardAmount}}}
 */
export function weeklyCheckIn(userToken) {
    return callMemberApi(userToken, '/api/Activity/WeeklyCheckIn', {}, 'CheckIn');
}

/**
 * 补签指定的某一天（必须是本周内、今天之前漏签的天）。
 * 2026-12-02实测关键坑：补签消耗的是resign.rechargeProgress/validBetProgress这两个"一次性"
 * 进度条，补签成功后会清零，不是"今日累计充值/投注总额达标就能无限补"——每补一次要重新攒够
 * 门槛金额（见resign配置的rechargeAmount/validBetAmount）。
 * @param {string} userToken 会员token
 * @param {number} dayIndex 要补签的那天，1=周一...7=周日
 * @returns {{success:boolean, data?:{userId,rewardAmount}}}
 */
export function weeklyReSign(userToken, dayIndex) {
    return callMemberApi(userToken, '/api/Activity/WeeklyReSign', { dayIndex }, 'ReSign');
}

/**
 * 同一会员同一时刻并发发出多个会员端写请求（竞态用例）：用k6的http.batch一次性并行发出，签名/路由/
 * 请求头和httpClient.post完全同一套，只是不逐个等响应。这是写接口的竞态验证，并发手段本身就是
 * 被测对象，不受"查询接口别用http.batch"那条限制。
 * @param {string} userToken 会员token
 * @param {string} api 会员端接口路径
 * @param {object[]} payloadList 每个请求各自的业务参数(签名公共字段自动补)
 * @returns {Array<{success:boolean, msgCode?:number, msg?:string, data?:object}>} 与payloadList一一对应
 */
export function callMemberApiConcurrent(userToken, api, payloadList) {
    const route = resolveApiRoute(api, true, false);
    const headers = {
        ...httpClient.defaultHeaders,
        Authorization: `Bearer ${userToken}`,
        Domainurl: route.baseUrl,
        Referrer: route.baseUrl,
        ...route.extraHeaders
    };
    const requests = payloadList.map((extraPayload) => {
        const timeData = getTimeRandom();
        const signed = httpClient._signIfNeeded({
            ...extraPayload,
            language: timeData.language,
            random: timeData.random,
            signature: '',
            timestamp: timeData.timestamp
        });
        return {
            method: 'POST',
            url: route.url,
            body: JSON.stringify(signed),
            params: { headers, tags: { type: TAG, name: `${TAG}_Concurrent` } }
        };
    });
    const responses = http.batch(requests);
    return responses.map((response) => {
        const parsedBody = parseBody(response);
        const ok = !!parsedBody && parsedBody.msgCode === 0;
        return { success: ok, msgCode: parsedBody?.msgCode, msg: parsedBody?.msg, data: parsedBody?.data };
    });
}

/** SW-E24：同一时刻并发补签多天 */
export function weeklyReSignConcurrent(userToken, dayIndexes) {
    return callMemberApiConcurrent(userToken, '/api/Activity/WeeklyReSign', dayIndexes.map((dayIndex) => ({ dayIndex })))
        .map((r, i) => ({ dayIndex: dayIndexes[i], ...r }));
}

/** 同一时刻并发发count次今日签到 */
export function weeklyCheckInConcurrent(userToken, count) {
    return callMemberApiConcurrent(userToken, '/api/Activity/WeeklyCheckIn', Array.from({ length: count }, () => ({})));
}

/** 同一时刻并发领取多笔奖励，claims=[{rewardSource, tierValue}, ...]，可以是同一档重复也可以是不同档 */
export function claimWeeklyRewardConcurrent(userToken, claims) {
    return callMemberApiConcurrent(userToken, '/api/Activity/ClaimWeeklyReward', claims)
        .map((r, i) => ({ ...claims[i], ...r }));
}

/**
 * 前台账变流水(用户2026-11-16提供的抓包：/api/User/GetUserFinancialList，按createTime倒序)。
 * 每条：{id, orderNo, vendorCode, type, subType, amount, backAmount, createTime, remark}。
 * @returns {Array<object>} 查询失败返回[]
 */
export function getUserFinancialList(userToken, pageSize = 30) {
    const r = callMemberApi(userToken, '/api/User/GetUserFinancialList', { pageNo: 1, pageSize, startUnixTime: 0, endUnixTime: 0 }, 'FinancialList');
    return r.success ? (r.data?.list || []) : [];
}

/**
 * 取"某个时间点之后新增"的账变：先在动作前用getUserFinancialList拿到已有id集合(beforeIds)，
 * 动作后再查一次取差集——不靠本机时间对齐服务器createTime，避免时钟偏差。
 * 账变落库不一定是瞬时的，查不到就隔2秒重试，最多4次。
 */
export function getNewFinancialEntries(userToken, beforeIds, minCount = 1) {
    let fresh = [];
    for (let i = 0; i < 4; i++) {
        fresh = getUserFinancialList(userToken).filter((e) => !beforeIds.has(e.id));
        if (fresh.length >= minCount) return fresh;
        sleep(2);
    }
    return fresh;
}

/**
 * 领取累计签到奖励或每日充值加赠（同一个接口，靠rewardSource区分，见REWARD_SOURCE）。
 * @param {string} userToken 会员token
 * @param {number} rewardSource REWARD_SOURCE.MILESTONE(3) 或 REWARD_SOURCE.PREMIUM(4)
 * @param {number} tierValue milestone传天数门槛（如1/3/5/7），premium传金额门槛（如300/500/1000/2000/4000）
 * @returns {{success:boolean, data?:object}}
 */
export function claimWeeklyReward(userToken, rewardSource, tierValue) {
    return callMemberApi(userToken, '/api/Activity/ClaimWeeklyReward', { rewardSource, tierValue }, 'Claim');
}

/**
 * 2026-12-03用户确认的真实后端处理耗时：充值/投注到账后，不是立即反映到这个活动的
 * todayRecharge/resign进度条——VIP等级升级大约要等5分钟系统才会处理，投注类(比如
 * WinGo等5分钟结算的游戏)还要先等投注结算完才开始算这5分钟，加起来接近10分钟。
 * todayRecharge对"每日充值加赠"门槛的识别延迟实测比VIP短，但同样不是瞬时的——
 * 2026-12-03实跑freeWeeklySuite3006验证脚本时，充值成功后只sleep(2)秒就去查
 * todayRecharge，读到的还是0，此前一直被误判成"数据没生效"。只要不是VIP这种动辄
 * 5~10分钟的量级，轮询等待通常几十秒内就能等到，不要用一次性的短sleep然后直接判断失败。
 *
 * @param {string} userToken 会员token
 * @param {number} minAmount 期望todayRecharge达到的最小值
 * @param {number} [maxAttempts=6] 最多轮询次数
 * @param {number} [intervalSec=5] 每次轮询间隔(秒)
 * @returns {{success:boolean, data?:object}} 最后一次GetWeeklyCheckInData的结果(不保证已达标，调用方自己再判断一次)
 */
export function waitForTodayRecharge(userToken, minAmount, maxAttempts = 6, intervalSec = 5) {
    let last = null;
    for (let i = 1; i <= maxAttempts; i++) {
        last = getWeeklyCheckInData(userToken);
        const current = last?.data?.todayRecharge || 0;
        logger.info(`[${TAG}] 第${i}次轮询todayRecharge=${current}(期望>=${minAmount})`);
        if (current >= minAmount) return last;
        if (i < maxAttempts) sleep(intervalSec);
    }
    logger.warn(`[${TAG}] 轮询${maxAttempts}次(约${maxAttempts * intervalSec}秒)后todayRecharge仍未达到${minAmount}，可能需要更长同步时间，不代表接口有问题`);
    return last;
}

/**
 * "完整当日流程"助手——2026-12-03用户要求：很多角色的验证脚本只窄测自己负责的那一个维度
 * （比如resignByRecharge只测"充值触发补签消耗"，从不调用WeeklyCheckIn/ClaimWeeklyReward），
 * 充值/签到产生的副作用（比如同时跨过了充值加赠的5档门槛）从来没人去"收尾"，导致账号在
 * 前台/后台报表里全是"待领取"——用户亲自登录账号在前台看到这个情况后指出的问题。
 *
 * 这个函数把"一个真实用户今天该做的事"补齐：①今日签到(如果还没签且VIP达标) ②依次领取
 * 已达标的累计签到档位(没有互斥，Q6b已确认，能领的都领) ③按premiumClaimRule领取充值加赠
 * (ALL_TIERS全部达标档位都领；HIGHEST_ONLY只领最高已达档，避免被后端拒绝)。
 *
 * 是否调用这个函数由各verify脚本自己决定——`expiredForfeit`(过期作废对照)/`noOperation`
 * (完全不操作对照)这类角色的测试价值就是"不领"/"不操作"，不应该调这个函数，否则会破坏
 * 它们自己的测试目的。
 *
 * @param {string} userToken 会员token
 * @param {number} premiumClaimRule 对应活动的PREMIUM_CLAIM_RULE(1=只能领最高档, 2=都可领)
 * @param {string} [label] 日志标签，便于区分是哪个角色/哪条脚本调用的
 * @returns {{signedToday:boolean|null, milestonesClaimed:number[], premiumsClaimed:number[], errors:string[]}}
 */
export function runDailyRoutine(userToken, premiumClaimRule, label = 'DailyRoutine') {
    const summary = { signedToday: null, milestonesClaimed: [], premiumsClaimed: [], errors: [] };

    let current = getWeeklyCheckInData(userToken);
    if (!current.success) {
        summary.errors.push(`GetData失败: msgCode=${current.msgCode} msg=${current.msg}`);
        logger.warn(`[${TAG}][${label}] runDailyRoutine提前终止: ${summary.errors[0]}`);
        return summary;
    }

    const todayDay = (current.data.days || []).find((d) => d.dayIndex === current.data.todayIndex);
    if (todayDay && todayDay.status !== DAY_STATUS.SIGNED) {
        const signResult = weeklyCheckIn(userToken);
        summary.signedToday = signResult.success;
        if (!signResult.success) {
            summary.errors.push(`今日签到失败: ${signResult.msg || signResult.raw?.msg}`);
        }
        logger.info(`[${TAG}][${label}] 今日签到: success=${signResult.success}, rewardAmount=${signResult.data?.rewardAmount}, msg=${signResult.msg || signResult.raw?.msg}`);
    } else {
        summary.signedToday = todayDay ? todayDay.status === DAY_STATUS.SIGNED : null;
        logger.info(`[${TAG}][${label}] 今日已签过或没有"今天"这一天，跳过签到`);
    }

    // 签到后状态可能变了(signedDays+1可能刚好触发新档位)，重查一次再领累计签到奖励
    current = getWeeklyCheckInData(userToken);
    for (const milestone of (current.data?.milestones || [])) {
        if ((current.data?.signedDays || 0) < milestone.days) continue;
        const claimResult = claimWeeklyReward(userToken, REWARD_SOURCE.MILESTONE, milestone.days);
        if (claimResult.success) {
            summary.milestonesClaimed.push(milestone.days);
            logger.info(`[${TAG}][${label}] 领取累计${milestone.days}天档: rewardAmount=${claimResult.data?.rewardAmount}`);
        } else {
            // "已经领过"这类业务拒绝是正常的，只记录不当错误处理(不往summary.errors塞)
            logger.info(`[${TAG}][${label}] 累计${milestone.days}天档未领到(可能已领过): msgCode=${claimResult.msgCode} msg=${claimResult.msg}`);
        }
    }

    // 再查一次拿todayRecharge，按premiumClaimRule领充值加赠
    current = getWeeklyCheckInData(userToken);
    const todayRecharge = current.data?.todayRecharge || 0;
    const reachedTiers = (current.data?.premiumTiers || []).filter((t) => todayRecharge >= t.minRecharge);
    let tiersToClaim = reachedTiers;
    if (premiumClaimRule === 1 /* HIGHEST_ONLY */ && reachedTiers.length > 0) {
        tiersToClaim = [reachedTiers.reduce((a, b) => (a.minRecharge > b.minRecharge ? a : b))];
    }
    for (const tier of tiersToClaim) {
        const claimResult = claimWeeklyReward(userToken, REWARD_SOURCE.PREMIUM, tier.minRecharge);
        if (claimResult.success) {
            summary.premiumsClaimed.push(tier.minRecharge);
            logger.info(`[${TAG}][${label}] 领取充值加赠minRecharge=${tier.minRecharge}: rewardAmount=${claimResult.data?.rewardAmount}`);
        } else {
            logger.info(`[${TAG}][${label}] 充值加赠minRecharge=${tier.minRecharge}未领到(可能已领过/只能领最高档模式下被挡): msgCode=${claimResult.msgCode} msg=${claimResult.msg}`);
        }
    }

    logger.info(
        `[${TAG}][${label}] runDailyRoutine完成: signedToday=${summary.signedToday}, ` +
        `milestonesClaimed=${JSON.stringify(summary.milestonesClaimed)}, premiumsClaimed=${JSON.stringify(summary.premiumsClaimed)}`
    );
    return summary;
}

export { getDailyCheckInInfoById, getDailyCheckInUserList, getDailyCheckInTotalReport, getDailyCheckInList } from '../signinApi.js';
