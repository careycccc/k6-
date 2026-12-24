/**
 * 在3006商户创建本次确定的"新类型-缺口覆盖"活动：
 *   premiumClaimRule=1（只能领最高档）+ resign.condition=2（全部达标）+
 *   resign.validBetLimitGame=[]（全体游戏，不限广商）+ resign.maxTimes=0（不限次数）
 * 一次活动覆盖D08/D09a、E05/E06/E17、E07、E08/E16 共4个缺口维度（见TESTCASES.md六-6.3）。
 *
 * targetDetail选VIP1-12（3006的VIP0已经被现成的老类型"自定义周期不连续"活动id=130占用，
 * 2026-12-03实查确认VIP1-12目前没有任何"进行中"活动占用，不会触发VIP范围重叠拦截）。
 *
 * 运行：k6 run -e TENANT_ID=3006 createFreeWeekly3006.js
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

const TENANT_ID = 3006;
const TAG = 'CreateFreeWeekly3006';

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error(`[${TAG}] 集团后台登录失败，终止`);
        return;
    }

    const now = new Date();
    const formatDate = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day} 00:00:00`;
    };

    const createResult = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        activityName: '3006每日签到免费+充值-全部达标不限次测试',
        targetDetail: '1,2,3,4,5,6,7,8,9,10,11,12',
        codingMultiple: 3,
        activityStartTime: formatDate(now),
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
        premiumClaimRule: 1,
        premiumTiers: [
            { minRecharge: 300, rewardAmount: 20 },
            { minRecharge: 600, rewardAmount: 35 },
            { minRecharge: 1200, rewardAmount: 70 }
        ],
        resign: {
            enabled: true,
            condition: 2,
            rechargeEnabled: true,
            rechargeAmount: 300,
            validBetEnabled: true,
            validBetAmount: 500,
            validBetLimitGame: [],
            maxTimes: 0
        }
    });

    check(createResult, { [`[${TAG}] 活动造数应能成功`]: () => createResult.success === true });
    if (!createResult.success) {
        logger.error(`[${TAG}] 创建失败，终止: ${createResult.msg}`);
        console.log(`[CreateResult] success=false msg=${createResult.msg} raw=${JSON.stringify(createResult.raw)}`);
        return;
    }

    const activityId = createResult.activityId;
    console.log(`[CreateResult] success=true activityId=${activityId}`);

    // 启用活动（state: 0未开始 -> 1进行中），参照老类型createSignin.js的现成做法
    const enableResp = tenantRequest('/api/DailyCheckIn/UpdateDailyCheckInState', {
        id: activityId, state: 1
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    console.log(`[CreateResult] 启用结果 msgCode=${enableResp.msgCode} msg=${enableResp.msg}`);

    // 立即回查，核对真实落库结构（尤其是validBetLimitGame=[]是否真的解释成"全体游戏"）
    const detailResp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInInfoById', { id: activityId }, {
        token: adminToken, isDesk: false, tenantId: TENANT_ID
    });
    console.log(`[CreateResult] 回查详情 msgCode=${detailResp.msgCode} data=${JSON.stringify(detailResp.data)}`);
}
