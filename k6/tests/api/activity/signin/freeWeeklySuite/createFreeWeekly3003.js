/**
 * 在3003商户创建本次确定的"新类型-缺口覆盖"活动，分两步（和3007的顺序相反——这次VIP重叠
 * 测试必须在"自己已有一个进行中活动"之后才能触发，所以先建正式活动，再拿自己去撞）：
 *   第一步：正式创建+启用一个新类型活动，用于后续G16~G19"关闭生效时间点"测试。
 *   第二步：故意用一个和第一步重叠的VIP段，尝试创建第二个活动，预期应被拒绝——这就是
 *     I04用例要验证的"VIP范围重叠应被拦截"，验证完直接丢弃（不需要这第二个活动真的建成）。
 *
 * 2026-12-03已知背景：3003商户目前没有任何"进行中"的老活动（见TESTCASES.md六-6.2b），
 * VIP12门槛异常值(12,000,000)不影响本次（day config不依赖VIP12）。
 *
 * 运行：k6 run -e TENANT_ID=3003 createFreeWeekly3003.js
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

const TENANT_ID = 3003;
const TAG = 'CreateFreeWeekly3003';

function formatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day} 00:00:00`;
}

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error(`[${TAG}] 集团后台登录失败，终止`);
        return;
    }

    // 第一步：正式创建，用于G16~G19关闭生效时间点测试
    logger.info(`[${TAG}] ===== 第一步：正式创建主活动（G16~G19用） =====`);
    const primary = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        activityName: '3003每日签到免费+充值-关闭时机测试',
        targetDetail: '1,2,3,4,5,6,7,8,9,10,11,12',
        codingMultiple: 3,
        activityStartTime: formatDate(new Date()),
        days: [
            { vipLevel: 1, rewardAmount: 10 },
            { vipLevel: 1, rewardAmount: 12 },
            { vipLevel: 2, rewardAmount: 15 },
            { vipLevel: 1, rewardAmount: 13 },
            { vipLevel: 2, rewardAmount: 18 },
            { vipLevel: 3, rewardAmount: 25 },
            { vipLevel: 3, rewardAmount: 35 }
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
        ],
        resign: {
            enabled: true, condition: 1, rechargeEnabled: true, rechargeAmount: 300,
            validBetEnabled: false, validBetAmount: 0, validBetLimitGame: [], maxTimes: 2
        }
    });
    console.log(`[Step1-create] success=${primary.success} msg=${primary.msg}`);
    check(primary, { [`[${TAG}] 主活动造数应能成功`]: () => primary.success === true });
    if (!primary.success) {
        logger.error(`[${TAG}] 主活动创建失败，终止: ${primary.msg}`);
        return;
    }

    const listResp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInList', {
        pageNo: 1, pageSize: 10, orderBy: 'Desc'
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    const created = (listResp.data?.list || []).find((a) => a.activityName === '3003每日签到免费+充值-关闭时机测试' && a.state === 0);
    if (!created) {
        logger.error(`[${TAG}] 没能在列表里找到刚创建的主活动，手动查一下`);
        return;
    }
    const primaryId = created.id;
    console.log(`[Step1-create] 实际activityId=${primaryId}`);

    const enableResp = tenantRequest('/api/DailyCheckIn/UpdateDailyCheckInState', {
        id: primaryId, state: 1
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    console.log(`[Enable] msgCode=${enableResp.msgCode} msg=${enableResp.msg}`);

    // 第二步：拿一个和主活动重叠的VIP段，故意撞一次，验证I04"应被拒绝"
    logger.info(`[${TAG}] ===== 第二步：故意用重叠VIP段(5,6,7)尝试创建第二个活动，验证I04 =====`);
    const overlap = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        activityName: '3003-I04重叠测试-应被拒绝',
        targetDetail: '5,6,7',
        codingMultiple: 3,
        activityStartTime: formatDate(new Date()),
        days: [
            { vipLevel: 5, rewardAmount: 10 }, { vipLevel: 5, rewardAmount: 10 },
            { vipLevel: 5, rewardAmount: 10 }, { vipLevel: 5, rewardAmount: 10 },
            { vipLevel: 5, rewardAmount: 10 }, { vipLevel: 5, rewardAmount: 10 },
            { vipLevel: 5, rewardAmount: 10 }
        ],
        milestoneRewards: [{ days: 7, rewardAmount: 10 }],
        premiumClaimRule: 2,
        premiumTiers: [{ minRecharge: 300, rewardAmount: 10 }],
        resign: {
            enabled: true, condition: 1, rechargeEnabled: true, rechargeAmount: 100,
            validBetEnabled: false, validBetAmount: 0, validBetLimitGame: [], maxTimes: 1
        }
    });
    console.log(`[Step2-overlap] success=${overlap.success} msg=${overlap.msg} raw=${JSON.stringify(overlap.raw)}`);
    check(overlap, { [`[${TAG}] I04 重叠VIP段创建第二个活动应该被拒绝`]: () => overlap.success === false });
    if (overlap.success) {
        logger.warn(`[${TAG}] ⚠️ 重叠VIP段竟然保存成功了！I04这条"应被拒绝"的预期落空，需要人工核实，并记得把这个多余的测试活动清理掉`);
    } else {
        logger.info(`[${TAG}] ✅ 重叠VIP段如预期被拒绝: ${overlap.msg}`);
    }

    // 回查主活动最终落库结构
    const detailResp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInInfoById', { id: primaryId }, {
        token: adminToken, isDesk: false, tenantId: TENANT_ID
    });
    console.log(`[Verify] msgCode=${detailResp.msgCode} id=${primaryId} state=${detailResp.data?.state} targetDetail="${detailResp.data?.targetDetail}" weeklyConfig=${JSON.stringify(detailResp.data?.weeklyConfig)}`);
}
