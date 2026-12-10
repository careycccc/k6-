/**
 * freeWeeklySuite —— 验证"同一类型(免费+充值-按自然周)内，VIP段切换到另一个同类型活动时，
 * 签到/累计进度是否需要继承"。
 *
 * **需求来源(2026-12-10用户口头澄清)**：之前讨论的"跨类型(新类型↔老类型)切换丢失进度不用管"
 * 不适用于这个场景——这次是**同类型，仅VIP段配置不同的两个活动之间切换**（比如VIP6-7活动
 * 签了3天、有累计进度，升级到VIP9-10段后参与的依旧是"免费+充值-按自然周"这个类型，这种
 * 情况下进度**需要继承**：从第4天继续签，累计奖励进度也要带过去）。
 *
 * **3006商户实际配置核查(2026-12-10查实)**：目前3006真正启用(activityStatus=1)的
 * "免费+充值-按自然周"(type=3)活动是100023(VIP0)/100024(VIP6-7)，不是用户举例时说的
 * VIP9-10；而且实测发现**100023本周(12-07~12-13)全部7天的VIP门槛都≥1，纯VIP0账号这周
 * 连补签都签不了**(看起来是配置遗留问题，不是本次测试引入的)。
 *
 * 用户2026-12-10决定：不碰这两个正式/共享活动(避免干扰其它测试者、也避免"进行中"活动
 * 能不能编辑的不确定性)，改为专门新建两个干净的活动验证同一条规则——见
 * `createInheritanceTestActivities3006.js`：
 *   - activityId=100029「继承验证-VIP5专属(临时)」 VIP5，7天门槛都填5(锁定到VIP5当天即可签)
 *   - activityId=100030「继承验证-VIP10专属(临时)」 VIP10，7天门槛都填10
 * (VIP5/VIP10是当时3006所有"进行中"活动里唯一没被占用的两段，不会触发参与对象重叠校验)
 * 如果以后真实的100023/100024配置被修好，思路完全一样，把下面两个常量换回真实活动即可。
 *
 * **VIP控制方式(2026-12-10用户给出的实操经验)**：
 *   - 第1天：新注册账号天然VIP0，本脚本第1步就用`lockVipSafely`直接锁到起始VIP(5)，
 *     不走真实充值(3006多数等级充值门槛≈打码量门槛，真实冲更麻烦)。
 *   - **关键坑**：`lockVipLevel`锁定后**必须紧跟着调用`unlockVipLevel`解锁**(项目既有
 *     结论：锁定→解锁后VIP数值会**永久停留在锁定值**，不会自动恢复，这正是本脚本需要的
 *     效果)；如果账号当前已经处于"锁定中"状态，直接再调一次`lockVipLevel`接口会报错——
 *     **必须先`unlockVipLevel`解锁一次，再重新`lockVipLevel`**，不能连续锁两次。本脚本
 *     每次调用锁定前都先尝试解锁一次兜底，避免这个报错。
 *   - 锁定当天不会立即生效，要**次日**才会真正把VIP等级数值改成锁定的那一档(项目既有
 *     结论，详见`vipProgressHelper.js`的`lockVipLevel`注释)。
 *
 * **验证节奏(逐天跑，STAGE依次推进)**：
 *   k6 run -e TENANT_ID=3006 -e STAGE=day1 vipSegmentInheritanceVerify3006.js
 *     —— 今天：注册新账号，锁定VIP=5(今天锁，预期次日才真正生效，所以今天先只注册+锁定，
 *        不尝试签到)。**跑完把日志里打印的account/password/userId抄到下面ACCOUNT/USER_ID
 *        常量里**，后续STAGE都要用同一个账号。
 *   -e STAGE=day2  —— 次日：VIP应已变成5，在活动100029签到第1天。
 *   -e STAGE=day3  —— 次日：活动100029签到第2天。
 *   -e STAGE=day4  —— 次日：活动100029签到第3天(应触发3天累计里程碑milestone，**故意不
 *        领取**，留着验证"待领取记录是否能继承到新活动")；签到成功后立即把VIP锁定到10
 *        (次日才生效，提前今天触发，day5正好能看到切换)。
 *   -e STAGE=day5  —— 次日(核心验证)：VIP应已变成10；查GetWeeklyCheckInData应解析到
 *        活动100030(不再是100029)；核心断言：今日是否显示"第4天"(继承)而非"第1天"
 *        (重开)；前面那笔3天里程碑是否仍能在新活动里查到/领取(尝试claimWeeklyReward)。
 *   -e STAGE=day6  —— 可选，继续观察：在100030活动签到，核对累计天数是按"继承的3天+1=4"
 *        延续计数，还是按"新活动自己独立计数+1=2"计数，交叉印证day5的结论。
 */

import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { getDailyCheckInUserList, getDailyCheckInInfoById } from '../signinApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, claimWeeklyReward, REWARD_SOURCE } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel } from './vipProgressHelper.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' } } };

const TENANT_ID = '3006';
const STAGE = __ENV.STAGE || 'day1';

// ⚠️ STAGE=day1跑完后，把日志里打印的真实account/password/userId抄到这里(或用-e传入)，
// 后续day2及之后都复用同一个账号
const ACCOUNT = __ENV.ACCOUNT || null;
const PASSWORD = __ENV.PASSWORD || 'qwer1234';
const USER_ID = __ENV.USER_ID ? Number(__ENV.USER_ID) : null;

const ORIGIN_ACTIVITY_ID = 100029; // 继承验证-VIP5专属(临时)
const DEST_ACTIVITY_ID = 100030; // 继承验证-VIP10专属(临时)
const ORIGIN_VIP = 5;
const TARGET_VIP = 10;

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function dumpWeekly(token, label) {
    const data = getWeeklyCheckInData(token);
    logger.info(`[${label}] GetWeeklyCheckInData: ${msgOf(data)}`);
    if (data?.success) {
        const days = data.data?.days || [];
        const signedDays = days.filter((d) => d.status === 3).map((d) => d.dayIndex);
        logger.info(`[${label}] days[]已签天数=${JSON.stringify(signedDays)}`);
        logger.info(`[${label}] milestones=${JSON.stringify(data.data?.milestones)}`);
        logger.info(`[${label}] resign=${JSON.stringify(data.data?.resign)}`);
    }
    return data;
}

function dumpRecordTable(adminToken, userId, label) {
    const result = getDailyCheckInUserList(adminToken, userId);
    const list = result?.list || [];
    logger.info(`[${label}] 后台记录表共${list.length}条`);
    for (const r of list) {
        logger.info(`[${label}]   activityId=${r.activityId} dayIndex=${r.dayIndex} rewardSource=${r.rewardSource} tierValue=${r.tierValue} receiveMode=${r.receiveMode} checkInDate=${r.checkInDate}`);
    }
    return list;
}

/** 锁定前先尝试解锁一次兜底(用户2026-12-10提醒：已处于锁定状态时直接再锁会报错) */
function lockVipSafely(adminToken, userId, targetVip) {
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    sleep(1);
    const ok = lockVipLevel(adminToken, userId, targetVip, TENANT_ID, false);
    sleep(1);
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    return ok;
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[VipSegmentInheritance] 必须 -e TENANT_ID=3006 运行');
        return;
    }
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    if (STAGE === 'day1') {
        group(`Day1: 注册新账号，锁定VIP=${ORIGIN_VIP}(今天锁，预期次日才真正生效)`, () => {
            const account = registerPhoneAccount(TENANT_ID, PASSWORD);
            if (!account) { logger.error('[Day1] 注册失败'); return; }
            // registerPhoneAccount返回{username,password,platform,token,...}，没有account/userId这两个字段名
            // (手机号在username里；注册时已附带可直接用的会员token，不需要再loginByPasswordRetry)
            const token = account.token;
            const userInfo = getFrontUserInfo(token);
            const userId = userInfo?.userId;
            logger.info(`[Day1] ⭐注册成功，请把下面这行抄到脚本ACCOUNT/USER_ID常量里(或-e传入)⭐ account=${account.username}, password=${PASSWORD}, userId=${userId}`);

            const vip = getUserVipInfo(token);
            logger.info(`[Day1] 注册后VIP=${vip?.level}(预期0)`);
            check(vip, { 'Day1 新注册账号应天然是VIP0': (v) => v?.level === 0 });

            logger.info(`[Day1] 开始把VIP锁定到${ORIGIN_VIP}`);
            const ok = lockVipSafely(adminToken, userId, ORIGIN_VIP);
            logger.info(`[Day1] 锁定VIP=${ORIGIN_VIP}操作: ${ok ? '已发起(锁定+立即解锁)' : '失败'}`);
            check(ok, { [`Day1 锁定VIP=${ORIGIN_VIP}操作应成功发起`]: (v) => v === true });

            dumpRecordTable(adminToken, userId, 'Day1');
        });
        return;
    }

    if (!ACCOUNT || !USER_ID) {
        logger.error('[VipSegmentInheritance] day2及之后必须通过 -e ACCOUNT= -e USER_ID= 传入day1注册的账号(或改脚本里的常量)');
        return;
    }
    const token = loginByPasswordRetry(ACCOUNT, PASSWORD);
    if (!token) { logger.error('[VipSegmentInheritance] 登录失败'); return; }

    if (STAGE === 'day2') {
        group(`Day2: VIP应已变${ORIGIN_VIP}，活动${ORIGIN_ACTIVITY_ID}签到第1天`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[Day2] 当前VIP=${vip?.level}(预期${ORIGIN_VIP})`);
            check(vip, { [`Day2 VIP应已变为${ORIGIN_VIP}`]: (v) => v?.level === ORIGIN_VIP });

            const before = dumpWeekly(token, 'Day2-签到前');
            check(before, { [`Day2 VIP${ORIGIN_VIP}应命中活动${ORIGIN_ACTIVITY_ID}`]: (d) => d.success === true });

            const sign = weeklyCheckIn(token);
            logger.info(`[Day2] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { 'Day2 今日签到应成功': (r) => r.success === true });

            dumpWeekly(token, 'Day2-签到后');
            dumpRecordTable(adminToken, USER_ID, 'Day2');
        });
        return;
    }

    if (STAGE === 'day3') {
        group(`Day3: 活动${ORIGIN_ACTIVITY_ID}签到第2天`, () => {
            dumpWeekly(token, 'Day3-签到前');
            const sign = weeklyCheckIn(token);
            logger.info(`[Day3] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { 'Day3 今日签到应成功': (r) => r.success === true });
            dumpWeekly(token, 'Day3-签到后');
            dumpRecordTable(adminToken, USER_ID, 'Day3');
        });
        return;
    }

    if (STAGE === 'day4') {
        group(`Day4: 活动${ORIGIN_ACTIVITY_ID}签到第3天(应触发3天里程碑，故意不领)，签到后立即锁定VIP=${TARGET_VIP}`, () => {
            dumpWeekly(token, 'Day4-签到前');
            const sign = weeklyCheckIn(token);
            logger.info(`[Day4] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { 'Day4 今日签到应成功': (r) => r.success === true });

            const after = dumpWeekly(token, 'Day4-签到后');
            const m3 = after?.data?.milestones?.find((m) => m.days === 3);
            logger.info(`[Day4] 3天里程碑状态(应为1=待领取,故意不领): ${JSON.stringify(m3)}`);
            check(m3, { 'Day4 3天累计里程碑应已达成待领取(status=1)': (m) => m?.status === 1 });

            dumpRecordTable(adminToken, USER_ID, 'Day4-签到后');

            logger.info(`[Day4] 开始把VIP锁定到${TARGET_VIP}(今天锁，预期明天才真正生效)`);
            const ok = lockVipSafely(adminToken, USER_ID, TARGET_VIP);
            logger.info(`[Day4] 锁定VIP=${TARGET_VIP}操作: ${ok ? '已发起(锁定+立即解锁)' : '失败'}`);
            check(ok, { [`Day4 锁定VIP=${TARGET_VIP}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'day5') {
        group(`Day5(核心验证): VIP应已变成${TARGET_VIP}，核对是否路由到${DEST_ACTIVITY_ID}且继承进度`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[Day5] 当前VIP=${vip?.level}(预期${TARGET_VIP}，锁定应已在隔天生效)`);
            check(vip, { [`Day5 VIP应已变为${TARGET_VIP}`]: (v) => v?.level === TARGET_VIP });

            const data = dumpWeekly(token, 'Day5-切换后');
            check(data, { [`Day5 VIP${TARGET_VIP}应命中活动${DEST_ACTIVITY_ID}`]: (d) => d.success === true });

            const days = data?.data?.days || [];
            const signedDays = days.filter((d) => d.status === 3).map((d) => d.dayIndex);
            logger.info(`[Day5] ⭐核心观察⭐ 新活动${DEST_ACTIVITY_ID}里已签天数=${JSON.stringify(signedDays)}(继承预期应含1,2,3；不继承则为空)`);
            check(signedDays, {
                'Day5 核心断言-若继承则day1/2/3应已标记已签(本次观察性断言，失败即代表没有继承)': (s) => s.includes(1) && s.includes(2) && s.includes(3)
            });

            const m3 = data?.data?.milestones?.find((m) => m.days === 3);
            logger.info(`[Day5] ⭐核心观察⭐ 新活动里3天里程碑状态=${JSON.stringify(m3)}(继承预期status仍是1=待领取；不继承则是0=未达成)`);
            check(m3, {
                'Day5 核心断言-若继承则3天里程碑应仍是待领取(本次观察性断言)': (m) => m?.status === 1
            });

            if (m3?.status === 1) {
                const claim = claimWeeklyReward(token, REWARD_SOURCE.MILESTONE, 3);
                logger.info(`[Day5] 尝试领取旧活动产生的3天里程碑奖励: ${msgOf(claim)}`);
                check(claim, { 'Day5 旧活动产生的3天里程碑奖励应能在新活动里成功领取(继承)': (r) => r.success === true });
            } else {
                logger.warn('[Day5] 3天里程碑状态不是待领取，跳过领取尝试(已记录上面的观察结果，不是失败)');
            }

            dumpRecordTable(adminToken, USER_ID, 'Day5');
            const detailDest = getDailyCheckInInfoById(adminToken, DEST_ACTIVITY_ID);
            logger.info(`[Day5] 活动${DEST_ACTIVITY_ID}配置(核对VIP段/奖励档位): targetDetail=${JSON.stringify(detailDest?.targetDetail)}`);
        });
        return;
    }

    if (STAGE === 'day6') {
        group(`Day6(可选继续观察): 在${DEST_ACTIVITY_ID}签到，核对累计天数延续计数还是独立计数`, () => {
            const before = dumpWeekly(token, 'Day6-签到前');
            const sign = weeklyCheckIn(token);
            logger.info(`[Day6] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { 'Day6 今日签到应成功': (r) => r.success === true });

            const after = dumpWeekly(token, 'Day6-签到后');
            const m5 = after?.data?.milestones?.find((m) => m.days === 5);
            logger.info(`[Day6] ⭐核心观察⭐ 5天里程碑状态=${JSON.stringify(m5)}(若继承，这次签到应恰好凑满5天触发；若不继承，此刻累计只有2天，不会触发)`);
            check(m5, {
                'Day6 核心断言-若继承则5天里程碑应被触发(本次观察性断言)': (m) => m?.status === 1 || m?.status === 2
            });

            dumpRecordTable(adminToken, USER_ID, 'Day6');
        });
        return;
    }

    logger.error(`[VipSegmentInheritance] 未知STAGE=${STAGE}`);
}
