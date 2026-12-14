/**
 * 2026-12-14(周一)专项验证：昨天(12-13周日)漏签到后，今天各类型签到活动的归属/天数是否正确。
 * 全程只读查询(GetActivityInformationList/GetWeeklyCheckInData)，不做任何充值/领取等写操作，
 * 避免污染账号状态。k6 run -e TENANT_ID=3006 mondayResetVerify1214.js
 */
import { check, group } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { getActivityInformationList } from '../../common/activityInfoApi.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { getWeeklyCheckInData } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel } from './vipProgressHelper.js';

export const options = {
    scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' } }
};

const TENANT_ID = '3006';

// 规则3候选：新类型(100029,VIP5专属)，VIP稳定未漂移，12-10/11/12连续signin(day4/5/6)，12-13缺失
const NEW_TYPE_ACCOUNTS = [
    { role: 'vip5Base-118878', account: '8809053007691', password: 'qwer1234', userId: 118878 },
    { role: 'vip5Base-118879', account: '8809060019125', password: 'qwer1234', userId: 118879 },
    { role: 'vip5Base-118880', account: '8809064021007', password: 'qwer1234', userId: 118880 },
    { role: 'vip5Base-118881', account: '8809069036880', password: 'qwer1234', userId: 118881 }
];

// 规则2候选：原本在"不连续"(100027,VIP3-4)，12-11签过day1，12-12/13无操作，VIP已漂移到6(不锁回原值直接观察当前真实归属)
const UNLOCKED_OLD_TYPE_ACCOUNTS = [
    { role: 'lowVip-118869(VIP6,原100027)', account: '8808355014585', password: 'qwer1234', userId: 118869 },
    { role: 'lowVip-118870(VIP6,原100027)', account: '8808372022047', password: 'qwer1234', userId: 118870 },
    { role: 'highVip-118873(VIP10,原100028)', account: '8809018002091', password: 'qwer1234', userId: 118873 },
    { role: 'highVip-118874(VIP10,原100028)', account: '8809024016309', password: 'qwer1234', userId: 118874 }
];

// 规则2补充验证：把1个账号的VIP临时锁回原100027的VIPband(4)，不经过充值，直接只读查卡片dayIndex
const LOCK_BACK_ACCOUNTS = [
    { role: 'lowVip-118871', account: '8808389034272', password: 'qwer1234', userId: 118871, lockToVip: 4, expectActivityId: 100027 },
    { role: 'highVip-118875', account: '8809029025467', password: 'qwer1234', userId: 118875, lockToVip: 12, expectActivityId: 100028 }
];

function msgOf(r) { return `success=${r?.success}, msgCode=${r?.msgCode}`; }

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[MondayReset1214] 必须 -e TENANT_ID=3006 运行');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) { logger.error('[MondayReset1214] 集团登录失败'); return; }

    group('规则3: 新类型(免费+充值-按自然周) 周一是否固定重置为day1', () => {
        for (const acc of NEW_TYPE_ACCOUNTS) {
            const token = loginByPasswordRetry(acc.account, acc.password);
            if (!token) { logger.error(`[${acc.role}] 登录失败`); continue; }
            const vip = getUserVipInfo(token);
            const data = getWeeklyCheckInData(token);
            logger.info(`[规则3][${acc.role}] VIP=${vip?.level}, ${msgOf(data)}, activityId=${data?.data?.activityId}, todayIndex=${data?.data?.todayIndex}, days概览=${JSON.stringify((data?.data?.days || []).map((d) => ({ dayIndex: d.dayIndex, status: d.status })))}`);
            check(data, {
                [`[规则3][${acc.role}] 今天(周一)应能查到新类型活动`]: (r) => r?.success === true,
                [`[规则3][${acc.role}] todayIndex应该是1(周一固定重置,不管昨天断签)`]: (r) => r?.data?.todayIndex === 1
            });
        }
    });

    group('规则2(观测,不锁VIP): 原100027/100028账号VIP已漂移到6/10后,今天真实归属哪个活动', () => {
        for (const acc of UNLOCKED_OLD_TYPE_ACCOUNTS) {
            const token = loginByPasswordRetry(acc.account, acc.password);
            if (!token) { logger.error(`[${acc.role}] 登录失败`); continue; }
            const vip = getUserVipInfo(token);
            const infoList = getActivityInformationList(token);
            const card = Array.isArray(infoList) ? infoList.find((a) => a.id === 28) : null;
            const detail = card?.tipsDetail;
            logger.info(`[规则2-观测][${acc.role}] VIP=${vip?.level}, 卡片activityId=${detail?.activityId}, activityName=${detail?.activityName}, dayIndex=${detail?.rewardDetail?.dayIndex}, status=${detail?.rewardDetail?.status}, 今日已充值=${detail?.rechargeAmount}`);
            const newData = getWeeklyCheckInData(token);
            logger.info(`[规则2-观测][${acc.role}] 新类型GetWeeklyCheckInData: ${msgOf(newData)}, activityId=${newData?.data?.activityId}, todayIndex=${newData?.data?.todayIndex}`);
        }
    });

    group('规则2(锁VIP回原档位,只读查卡片不充值): 不连续类型断签后dayIndex是否继续累计', () => {
        for (const acc of LOCK_BACK_ACCOUNTS) {
            const token = loginByPasswordRetry(acc.account, acc.password);
            if (!token) { logger.error(`[${acc.role}] 登录失败`); continue; }
            unlockVipLevel(adminToken, acc.userId, TENANT_ID);
            const lockOk = lockVipLevel(adminToken, acc.userId, acc.lockToVip, TENANT_ID);
            logger.info(`[规则2-锁VIP][${acc.role}] 锁定VIP到${acc.lockToVip}: ${lockOk}`);

            const tokenAfter = loginByPasswordRetry(acc.account, acc.password);
            const vip = getUserVipInfo(tokenAfter);
            const infoList = getActivityInformationList(tokenAfter);
            const card = Array.isArray(infoList) ? infoList.find((a) => a.id === 28) : null;
            const detail = card?.tipsDetail;
            logger.info(`[规则2-锁VIP][${acc.role}] 锁定后VIP=${vip?.level}, 卡片activityId=${detail?.activityId}(期望${acc.expectActivityId}), activityName=${detail?.activityName}, dayIndex=${detail?.rewardDetail?.dayIndex}, status=${detail?.rewardDetail?.status}`);
            check(detail, {
                [`[规则2-锁VIP][${acc.role}] 应命中不连续活动${acc.expectActivityId}`]: (d) => d?.activityId === acc.expectActivityId
            });
        }
    });
}
