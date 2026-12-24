/**
 * 为"同类型跨VIP段进度继承"验证专门新建两个干净的「免费+充值-按自然周」活动，
 * 不碰3006现有的100023(VIP0,本周全部门槛≥1导致VIP0签不了)/100024(VIP6-7)——
 * 避免干扰共享测试环境里其它可能正在用这两个活动的测试。
 *
 * 2026-12-10实查3006当前全部"进行中"活动覆盖的VIP：0(100023,新类型)/1,2(100025,老类型)/
 * 3,4(100027,老类型)/6,7(100024,新类型)/8,9(100026,老类型)/11,12(100028,老类型)——
 * **VIP5和VIP10目前没有任何活动占用**，用这两段建专属测试活动，不会触发"参与对象重叠"
 * 校验失败。
 *
 * 每日VIP门槛直接设成目标VIP本身(VIP5活动7天都填5，VIP10活动7天都填10)，这样账号一旦
 * 被锁定到目标VIP，当天立刻能签，不用再等额外的VIP余量。
 *
 * k6 run -e TENANT_ID=3006 createInheritanceTestActivities3006.js
 */
import { check } from 'k6';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { createFreeWeeklyActivity } from './createFreeWeeklySignin.js';

export const options = { scenarios: { create: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '2m' } } };

const TENANT_ID = 3006;
const TAG = 'CreateInheritanceTest';

function formatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day} 00:00:00`;
}

function buildAndEnable(adminToken, name, vip) {
    const now = new Date();
    const createResult = createFreeWeeklyActivity(adminToken, TENANT_ID, {
        activityName: name,
        targetDetail: String(vip),
        codingMultiple: 2,
        activityStartTime: formatDate(now),
        days: Array.from({ length: 7 }, (_, i) => ({ vipLevel: vip, rewardAmount: 10 + i })),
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
            // condition=0(免费补签)实测报"补签条件无效"——直接照抄100023/100024已验证可用的
            // 真实配置(condition=2全部达标+两个条件都启用)，本次测试不依赖补签功能本身，
            // 能建成功、不挡路即可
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

    check(createResult, { [`[${TAG}] 继承验证专属活动造数应能成功`]: () => createResult.success === true });
    if (!createResult.success) {
        logger.error(`[${TAG}] ${name} 创建失败: ${createResult.msg}`);
        console.log(`[CreateResult] name=${name} success=false msg=${createResult.msg} raw=${JSON.stringify(createResult.raw)}`);
        return null;
    }

    const activityId = createResult.activityId;
    console.log(`[CreateResult] name=${name} success=true activityId=${activityId}`);

    const enableResp = tenantRequest('/api/DailyCheckIn/UpdateDailyCheckInState', { id: activityId, state: 1 }, {
        token: adminToken, isDesk: false, tenantId: TENANT_ID
    });
    console.log(`[CreateResult] name=${name} 启用结果 msgCode=${enableResp.msgCode} msg=${enableResp.msg}`);

    return activityId;
}

export default function () {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error(`[${TAG}] 集团后台登录失败，终止`);
        return;
    }

    const vip5Id = buildAndEnable(adminToken, '继承验证-VIP5专属(临时)', 5);
    const vip10Id = buildAndEnable(adminToken, '继承验证-VIP10专属(临时)', 10);

    console.log(`[CreateResult] ⭐汇总⭐ VIP5活动id=${vip5Id}, VIP10活动id=${vip10Id}`);
}
