/**
 * 在3007商户创建本次确定的"新类型-缺口覆盖"活动，分两步：
 *   第一步：故意把resign.maxTimes配成7（超出0-6范围）尝试保存，预期应被拒绝——这一步本身
 *     就是E21用例要验证的"保存校验拒绝超范围值"，不需要活动真的建成。
 *   第二步：确认第一步被拒绝后，改成合法值(maxTimes=1)+resign.condition=3（免费补签，不
 *     需要充值/投注任务）重新保存，落地的活动覆盖E03（免费补签）。
 *
 * 2026-12-03已知风险：3007商户上已经有一个activityType=3/targetType=0(全体会员)、
 * state=1(进行中)的活动（id=100014「前台联调-按自然周签到(june)」），按Q8"VIP范围不能
 * 重叠"的规则，这次新建(targetType=8指定VIP段)有可能被拦截——这个脚本会如实打印第二步
 * 的真实结果，如果确实被VIP重叠拦截，不会自作主张去关闭id=100014（那是开发联调的活动，
 * 关不关要先问用户），脚本会原样报告失败，交由人工决定下一步。
 *
 * 运行：k6 run -e TENANT_ID=3007 createFreeWeekly3007.js
 */
import { check } from 'k6';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { createFreeWeeklyActivity } from './createFreeWeeklySignin.js';

export const options = {
    scenarios: { create: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '2m' } }
};

const TENANT_ID = 3007;
const TAG = 'CreateFreeWeekly3007';

function formatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day} 00:00:00`;
}

const BASE_CFG = {
    activityName: '3007每日签到免费+充值-补签边界测试',
    targetDetail: '1,2,3,4,5,6,7,8,9,10', // 3007 VIP等级体系只到10，不含VIP11/12
    codingMultiple: 3,
    activityStartTime: formatDate(new Date()),
    days: [
        { vipLevel: 1, rewardAmount: 10 },
        { vipLevel: 1, rewardAmount: 12 },
        { vipLevel: 2, rewardAmount: 15 },
        { vipLevel: 1, rewardAmount: 13 },
        { vipLevel: 2, rewardAmount: 18 },
        { vipLevel: 3, rewardAmount: 25 },
        { vipLevel: 5, rewardAmount: 40 }
    ],
    milestoneRewards: [
        { days: 3, rewardAmount: 15 },
        { days: 5, rewardAmount: 30 },
        { days: 7, rewardAmount: 60 }
    ],
    premiumClaimRule: 2,
    premiumTiers: [
        { minRecharge: 300, rewardAmount: 20 },
        { minRecharge: 600, rewardAmount: 35 },
        { minRecharge: 1200, rewardAmount: 70 }
    ]
};

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error(`[${TAG}] 集团后台登录失败，终止`);
        return;
    }

    // 第一步：maxTimes=7，故意超范围，预期保存应被拒绝（E21）
    logger.info(`[${TAG}] ===== 第一步：maxTimes=7（故意超范围）尝试保存 =====`);
    const step1 = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        ...BASE_CFG,
        resign: {
            enabled: true, condition: 1, rechargeEnabled: true, rechargeAmount: 300,
            validBetEnabled: true, validBetAmount: 500, validBetLimitGame: [], maxTimes: 7
        }
    });
    console.log(`[Step1-maxTimes7] success=${step1.success} msg=${step1.msg} raw=${JSON.stringify(step1.raw)}`);
    check(step1, { [`[${TAG}] E21 maxTimes=7超出0-6范围，保存应该被拒绝`]: () => step1.success === false });

    if (step1.success) {
        logger.warn(`[${TAG}] ⚠️ maxTimes=7竟然保存成功了！E21这条"应被拒绝"的预期落空，activityId=${step1.activityId}，需要人工核实后端是不是真的没有0-6范围校验`);
    } else {
        logger.info(`[${TAG}] ✅ maxTimes=7如预期被拒绝: ${step1.msg}`);
    }

    // 第二步：改合法值(maxTimes=1)+condition=3(免费补签)，正式落地
    logger.info(`[${TAG}] ===== 第二步：maxTimes=1 + condition=3(免费补签) 正式创建 =====`);
    const step2 = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        ...BASE_CFG,
        resign: {
            enabled: true, condition: 3, rechargeEnabled: false, rechargeAmount: 0,
            validBetEnabled: false, validBetAmount: 0, validBetLimitGame: [], maxTimes: 1
        }
    });
    console.log(`[Step2-create] success=${step2.success} msg=${step2.msg} raw=${JSON.stringify(step2.raw)}`);
    check(step2, { [`[${TAG}] 第二步正式活动造数应能成功`]: () => step2.success === true });

    if (!step2.success) {
        logger.error(`[${TAG}] ❌ 第二步创建失败: ${step2.msg} —— 如果是VIP范围重叠相关报错，说明id=100014(前台联调活动)确实挡住了，需要人工决定是否关闭它，这个脚本不会自作主张去关`);
        return;
    }

    console.log(`[Step2-create] activityId=${step2.activityId}`);

    // 用列表接口找到刚创建的活动真实ID（Add接口不直接回传id，和3006那次一样）
    const listResp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInList', {
        pageNo: 1, pageSize: 10, orderBy: 'Desc'
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    const newest = (listResp.data?.list || []).find((a) => a.activityName === BASE_CFG.activityName && a.state === 0);
    if (!newest) {
        logger.error(`[${TAG}] 没能在列表里找到刚创建的活动，手动查一下`);
        return;
    }
    const activityId = newest.id;
    console.log(`[Step2-create] 实际activityId=${activityId}`);

    const enableResp = tenantRequest('/api/DailyCheckIn/UpdateDailyCheckInState', {
        id: activityId, state: 1
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    console.log(`[Enable] msgCode=${enableResp.msgCode} msg=${enableResp.msg}`);

    const detailResp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInInfoById', { id: activityId }, {
        token: adminToken, isDesk: false, tenantId: TENANT_ID
    });
    console.log(`[Verify] msgCode=${detailResp.msgCode} state=${detailResp.data?.state} targetDetail="${detailResp.data?.targetDetail}" weeklyConfig=${JSON.stringify(detailResp.data?.weeklyConfig)}`);
}
