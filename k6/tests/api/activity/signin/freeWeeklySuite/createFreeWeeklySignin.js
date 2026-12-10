/**
 * 创建「免费+充值-按自然周」新类型每日签到活动（activityType=3），管理端API。
 *
 * 2026-12-03：项目里此前没有任何脚本创建过这个新类型（3004的100016是开发/产品手工在后台
 * 建的，不是k6脚本创建的），这是第一次用脚本创建。管理端详情接口`GetDailyCheckInInfoById`
 * 对100016的真实回包已经把这个类型的保存结构摸清楚（见TESTCASES.md七-7.2/6.3）：
 *   - 顶层`rewardDetail[]`：每日签到奖励，每项`{dayIndex, rewardType:0, rewardAmount, vipLevel}`
 *     （`rechargeAmount`字段仍要传但新类型下不起作用，统一填0，是老类型字段的残留占位）。
 *   - 顶层`weeklyConfig{}`：其余3类奖励——
 *     `milestoneRewards[]`（累计签到`{days,rewardAmount}`）、
 *     `premiumClaimRule`（1=只能领最高档，2=都可领）、
 *     `premiumTiers[]`（充值加赠`{minRecharge,rewardAmount}`）、
 *     `resign{enabled,condition,rechargeEnabled,rechargeAmount,validBetEnabled,
 *      validBetAmount,validBetLimitGame[],maxTimes}`。
 *   - `activityType:3`，`targetType:8`+`targetDetail:"逗号分隔VIP等级"`，
 *     `activityEndTime`用"2099-12-31 00:00:00"哨兵年份表示长期有效，`picturesUrl`新类型
 *     下留空即可（SW-A02已确认这几个字段新类型不校验）。
 *   - `validBetLimitGame`的"全体游戏(不限广商)"编码：**空数组`[]`**——这个字段在新类型的
 *     真实样本(100016)里只出现过"指定游戏白名单"这一种取值，没有直接证据；这里参照项目里
 *     同形状字段`AgentL3InviteBetLimitGame`（见`k6/tests/api/agentL3/inviteCondition/api.js`
 *     第18行注释"[]=全体游戏，否则JSON字符串"）这个**已验证过的同项目同形状字段约定**类推，
 *     创建后务必用`GetDailyCheckInInfoById`回查+前台`GetWeeklyCheckInData`的`isLimitGame`
 *     字段核对是否真的生效为"不限"，不能假设类推一定对。
 */
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { getActiveLangs } from '../../../../../config/languageConfig.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { getDailyCheckInList } from '../signinApi.js';

const TAG = 'CreateFreeWeekly';

/**
 * @param {string} adminToken 后台管理员token（集团或商户自己的，需要有DailyCheckIn模块权限）
 * @param {number|string} tenantId 目标商户
 * @param {object} cfg
 * @param {string} cfg.activityName 活动名称（中文，会作为zh翻译兜底）
 * @param {string} cfg.targetDetail 逗号分隔VIP等级，如"1,2,3,4,5,6,7,8,9,10,11,12"
 * @param {number} cfg.codingMultiple 打码倍数
 * @param {Array<{vipLevel:number, rewardAmount:number}>} cfg.days 固定7项，周一~周日
 * @param {Array<{days:number, rewardAmount:number}>} cfg.milestoneRewards 累计签到档位
 * @param {1|2} cfg.premiumClaimRule 充值加赠领取规则
 * @param {Array<{minRecharge:number, rewardAmount:number}>} cfg.premiumTiers 充值加赠档位
 * @param {object} cfg.resign 补签配置（enabled/condition/rechargeEnabled/rechargeAmount/
 *   validBetEnabled/validBetAmount/validBetLimitGame/maxTimes）
 * @param {string} [cfg.descriptionText] 简单说明文案，各语言复用同一段文字（测试用，不追求
 *   翻译准确性，只要非空满足保存校验）
 * @returns {{success:boolean, activityId?:number, msg?:string, raw?:object}}
 */
export function createFreeWeeklyActivity(adminToken, tenantId, cfg) {
    if (!cfg.days || cfg.days.length !== 7) {
        throw new Error(`[${TAG}] cfg.days必须是固定7项（周一~周日），实际传了${cfg.days?.length}项`);
    }

    const rewardDetail = cfg.days.map((d, idx) => ({
        dayIndex: idx + 1,
        rechargeAmount: 0,
        rewardType: 0,
        rewardAmount: d.rewardAmount,
        vipLevel: d.vipLevel
    }));

    const weeklyConfig = {
        milestoneRewards: cfg.milestoneRewards,
        premiumClaimRule: cfg.premiumClaimRule,
        premiumTiers: cfg.premiumTiers,
        resign: cfg.resign
    };

    const descText = cfg.descriptionText || cfg.activityName;
    const translations = getActiveLangs().map((lang) => ({
        language: lang,
        name: lang === 'zh' ? cfg.activityName : `${cfg.activityName} (${lang})`,
        description: `<p>${descText}</p>`
    }));

    const payload = {
        activityName: cfg.activityName,
        statisticsType: 2,
        activityType: 3,
        activityStartTime: cfg.activityStartTime,
        activityEndTime: '2099-12-31 00:00:00',
        isCycle: true,
        cycleCheckInDays: 7,
        targetType: 8,
        picturesUrl: '',
        targetDetail: cfg.targetDetail,
        codingMultiple: cfg.codingMultiple,
        rewardDetail,
        weeklyConfig,
        translations
    };

    logger.info(`[${TAG}] 商户${tenantId} 准备创建新类型活动"${cfg.activityName}"，targetDetail="${cfg.targetDetail}"`);
    logger.info(`[${TAG}] 完整payload: ${JSON.stringify(payload)}`);

    const resp = tenantRequest('/api/DailyCheckIn/Add', payload, {
        token: adminToken, isDesk: false, tenantId
    });

    if (!resp || resp.msgCode !== 0) {
        logger.error(`[${TAG}] 创建失败: msgCode=${resp?.msgCode} msg=${resp?.msg}`);
        return { success: false, msg: resp?.msg, raw: resp?.raw };
    }

    logger.info(`[${TAG}] 创建成功，原始返回data=${JSON.stringify(resp.data)}`);

    // 2026-12-10实测确认：Add接口的data只是布尔值true(不含新建的id)，之前这里的
    // `resp.data?.id ?? resp.data`取不到真实id——改成按活动名称反查活动列表拿到真实id，
    // 不再假设Add接口会把id回传在响应体里
    let activityId = typeof resp.data === 'number' ? resp.data : resp.data?.id;
    if (!activityId) {
        const list = getDailyCheckInList(adminToken);
        const match = (list?.list || []).find((it) => it.activityName === cfg.activityName);
        activityId = match?.id ?? null;
        if (activityId) {
            logger.info(`[${TAG}] 按活动名称"${cfg.activityName}"反查到真实id=${activityId}`);
        } else {
            logger.warn(`[${TAG}] Add接口未直接返回id，按名称反查活动列表也没找到，调用方需要自己再查一次`);
        }
    }

    return { success: true, activityId, raw: resp.raw };
}
