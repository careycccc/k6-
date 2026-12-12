/**
 * freeWeeklySuite —— 验证"同一类型(免费+充值-按自然周)内，VIP段切换到另一个同类型活动时，
 * 签到/累计进度是否需要继承"。
 *
 * **需求来源(2026-12-10用户口头澄清)**：之前讨论的"跨类型(新类型↔老类型)切换丢失进度不用管"
 * 不适用于这个场景——这次是**同类型，仅VIP段配置不同的两个活动之间切换**（比如VIP6-7活动
 * 签了3天、有累计进度，升级到VIP9-10段后参与的依旧是"免费+充值-按自然周"这个类型，这种
 * 情况下进度**需要继承**：从第4天继续签，累计奖励进度也要带过去）。
 *
 * **3006商户专属测试活动**：不碰共享的100023(VIP0，本周门槛配置有遗留缺陷)/100024(VIP6-7)，
 * 用`createInheritanceTestActivities3006.js`新建的两个干净活动：
 *   - activityId=100029「继承验证-VIP5专属(临时)」 VIP5，7天门槛都填5
 *   - activityId=100030「继承验证-VIP10专属(临时)」 VIP10，7天门槛都填10
 *
 * ============================================================================
 * **2026-12-10用户复核后新增5场景设计**（原脚本只有"upgrade"一个场景，用户指出覆盖不全）：
 * ============================================================================
 *
 * 1. `upgrade`     VIP5→VIP10升级，核心验证milestone累计继承（原有场景，已修正节奏/断言）
 * 2. `downgrade`   VIP10→VIP5**降级**，验证继承逻辑是否对称生效（原脚本完全没覆盖降级方向）
 * 3. `premium`     验证"充值加赠(premium)"这条独立奖励线是否也继承（原脚本只测了milestone，
 *                  没碰premium——这是weeklyConfig下独立的奖励维度，不能假设和milestone共用同一套继承逻辑）
 * 4. `resign`      验证"漏签未补(resign)"记录切换VIP后能否继续补签（原脚本没有任何漏签/补签场景）
 * 5. `fullProgress` 验证"进度已满(签满7天+全部奖励已领完)"再切换VIP是否会报错/数据异常——
 *                  **这个场景的验证目标和前4个不同**：它天然要跨自然周才能验证切换后的状态
 *                  （见下面"⚠️ P0修复"的解释），所以不追求"继承"，只验证健壮性（不报错、新活动
 *                  能正常签到）
 *
 * ============================================================================
 * ⚠️ P0修复：必须让Day1~DayN完全落在同一个自然周窗口内，不能跨越下一个周一00:00
 * ============================================================================
 * TESTCASES.md已实测确认（SW-I07/SW-A03/第18/63行）：**每周一00:00自动重新开始，累计签到
 * 天数清零，上一周未完成的补签/未领取奖励全部作废清零**——这是已验证的既定规则，不是本次
 * 要验证的东西。
 *
 * 原脚本的节奏是12-10(周四)注册day1，一路推到12-14(周一)做day5核心验证——**day4=12-13(周日)，
 * day5=12-14(周一)刚好跨自然周边界**。这意味着不管VIP切不切换、继承逻辑写得对不对，day5查到
 * 的`days[]`/milestone状态都会被"周一00:00清零"这条**另一条**已确认规则污染，脚本会把"自然周
 * 重置导致的清零"误判成"VIP切换不继承"的证据，结论完全不可靠。
 *
 * **修复**：upgrade/downgrade/premium/resign这4个场景的day1必须选在**自然周的周一**当天开始，
 * 确保全部天数落在同一周内（周一到周日7天足够塞完day1~day6任何一个场景的节奏）。fullProgress
 * 场景因为本身要"签满7天"，день8(验证切换效果)必然落入下一周，这是该场景结构性决定的，已经
 * 把验证目标从"继承性"改为"健壮性"，不受这条限制。
 *
 * 实际日期占位：下面STAGE里写的"day1(周一)"等，执行时按当下最近的周一起算，不要在非周一这天
 * 开始跑upgrade/downgrade/premium/resign这4个场景的day1。
 *
 * ============================================================================
 * **VIP控制方式(2026-12-10用户给出的实操经验)**：
 * ============================================================================
 *   - 新注册账号天然VIP0，本脚本第1步就用`lockVipSafely`直接锁到起始VIP，不走真实充值。
 *   - **关键坑**：`lockVipLevel`锁定后**必须紧跟着调用`unlockVipLevel`解锁**(锁定→解锁后
 *     VIP数值会**永久停留在锁定值**，不会自动恢复)；如果账号当前已经处于"锁定中"状态，直接
 *     再调一次`lockVipLevel`接口会报错——必须先`unlockVipLevel`解锁一次，再重新`lockVipLevel`。
 *     `lockVipSafely`每次调用锁定前都先尝试解锁一次兜底，避免这个报错。
 *   - 锁定当天不会立即生效，要**次日**才会真正把VIP等级数值改成锁定的那一档。
 *
 * ============================================================================
 * ⚠️ 2026-12-10当晚紧急追加：周六下午就要上线，来不及等下一个周一，改用"3天压缩版"
 * ============================================================================
 * 用户明确要求"从现在开始继承验证"，但周六下午就要上线——按上面P0修复的保守方案(等下周一
 * 开始，走完整5~6天流程)根本来不及。**压缩方案**：upgrade/downgrade/premium/resign这4个
 * 场景新增`dayFast2`/`dayFast3`两个STAGE，把原本5天的流程压成3天(day1今天12-10周四 →
 * dayFast2明天12-11周五 → dayFast3后天12-12周六，核心验证)——**这3天完全落在周四~周六
 * 之间，不会跨越任何一个周一00:00**，天然避开P0问题，不需要等到下周一。
 *
 * **代价（必须如实告知用户）**：压缩版只验证"至少1天签到进度是否继承"这个最基础的核心
 * 问题，原day2~day6里"3天累计milestone是否继承"这类需要更长窗口的深入验证点**验证不了**
 * （3天窗口里只够签1天，milestone(3/5/7天档)根本触发不了）——这部分深入验证，以及
 * downgrade/premium/resign各自更完整的流程，等上线后有更从容的自然周窗口时再用原有的
 * day2~day6/day5补测，不是不测，是推迟。
 *
 * 原有的day2~day6分支代码**保留不变**（完整版，上线后有空再用来补测milestone等深入场景），
 * dayFast2/dayFast3是新增的独立快速通道，两套互不冲突。
 *
 * ============================================================================
 * **运行方式**：-e TENANT_ID=3006 -e SCENARIO=<upgrade|downgrade|premium|resign|fullProgress> -e STAGE=dayN
 * ============================================================================
 *   day1不需要传ACCOUNT/USER_ID（会注册新账号并打印出来）；**跑完把日志里打印的
 *   account/password/userId抄到下面对应SCENARIO的ACCOUNT/USER_ID环境变量里**，后续dayN
 *   及之后都要传同一个账号。5个场景各自独立账号，不要混用。
 *
 *   k6 run -e TENANT_ID=3006 -e SCENARIO=upgrade -e STAGE=day1 vipSegmentInheritanceVerify3006.js
 *   k6 run -e TENANT_ID=3006 -e SCENARIO=upgrade -e STAGE=dayFast2 -e ACCOUNT=xxx -e USER_ID=xxx vipSegmentInheritanceVerify3006.js
 *   k6 run -e TENANT_ID=3006 -e SCENARIO=upgrade -e STAGE=dayFast3 -e ACCOUNT=xxx -e USER_ID=xxx vipSegmentInheritanceVerify3006.js
 *
 * **压缩版(dayFast2/dayFast3)节奏，upgrade/downgrade/premium/resign通用**：
 *   - upgrade/downgrade:  dayFast2(VIP验证生效+签到day1+签到后立即锁定targetVIP) →
 *                         dayFast3核心(VIP应变target，核对days[]是否含1(1天进度继承)+反查
 *                         记录表无重复计数)
 *   - premium:            dayFast2(VIP验证生效+签到day1+充值300触发premium门槛故意不领+
 *                         签到后立即锁定targetVIP) → dayFast3核心(VIP应变target，核对
 *                         premium(300档)是否仍可领取)
 *   - resign:             dayFast2(VIP验证生效+**故意不签到**+立即锁定targetVIP) →
 *                         dayFast3核心(VIP应变target，尝试补签day1看是否成功)
 *
 * **完整版(day2~day6，保留给上线后有更充裕自然周窗口时用，day1必须选在周一开始，见上面P0)**：
 *   - upgrade:      day1(注册锁VIP5) → day2/3(签到day1/2) → day4(签到day3触发3天milestone，
 *                    故意不领，签到后锁VIP10) → day5核心(VIP应变10，查是否路由到100030+继承
 *                    days[1,2,3]+milestone[3]仍待领+尝试claim+反查记录表无重复计数)
 *                    → day6可选(继续签到，核对5天milestone是否触发)
 *   - downgrade:     与upgrade完全对称，只是起始VIP10/目标VIP5，验证降级方向是否同样继承
 *   - premium:       day1(注册锁VIP5) → day2(签到day1) → day3(签到day2+充值300触发premium
 *                    待领取，故意不领) → day4(签到day3，签到后锁VIP10) → day5核心(VIP应变10，
 *                    核对premium(300档)是否仍能在100030查到/领取)
 *   - resign:        day1(注册锁VIP5) → day2(VIP变5，**故意不签到**，留着day1漏签)
 *                    → day3(签到day2，day1仍漏签未补，签到后锁VIP10) → day4核心(VIP应变10，
 *                    尝试weeklyReSign补签day1，看是否成功)
 *   - fullProgress:  day1(注册锁VIP5) → day2~day6(连续签到+用runDailyRoutine把能领的都领掉)
 *                    → day7(签满第7天，领完当周全部奖励，签到后锁VIP10) → day8核心(**必然跨
 *                    自然周**，VIP应变10，只验证100030能否正常签到，不追求继承)——**这个场景
 *                    结构上需要7天窗口，没有压缩版，来不及在周六上线前完成，只能延后到上线
 *                    后用正常自然周窗口补测**
 */

import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { getDailyCheckInUserList, getDailyCheckInInfoById } from '../signinApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, weeklyReSign, claimWeeklyReward, runDailyRoutine, REWARD_SOURCE } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel, ensureVipLevel, getVipLevelConfig, satisfyResignCondition } from './vipProgressHelper.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' } } };

const TENANT_ID = '3006';
const SCENARIO = __ENV.SCENARIO || 'upgrade';
const STAGE = __ENV.STAGE || 'day1';

// ⚠️ day1跑完后，把日志里打印的真实account/password/userId抄到这里(或用-e传入)，
// 后续day2及之后都复用同一个账号。5个SCENARIO各自独立账号，不要混用。
const ACCOUNT = __ENV.ACCOUNT || null;
const PASSWORD = __ENV.PASSWORD || 'qwer1234';
const USER_ID = __ENV.USER_ID ? Number(__ENV.USER_ID) : null;

const ACTIVITY_VIP5 = 100029; // 继承验证-VIP5专属(临时)
const ACTIVITY_VIP10 = 100030; // 继承验证-VIP10专属(临时)

const SCENARIOS = {
    upgrade: { originVip: 5, targetVip: 10, label: 'VIP5→VIP10升级(milestone累计继承)' },
    downgrade: { originVip: 10, targetVip: 5, label: 'VIP10→VIP5降级(对称性验证)' },
    premium: { originVip: 5, targetVip: 10, label: '充值加赠(premium)继承' },
    resign: { originVip: 5, targetVip: 10, label: '漏签未补(resign)记录继承' },
    fullProgress: { originVip: 5, targetVip: 10, label: '进度已满+跨自然周健壮性(非继承性验证)' },
    existing: { originVip: 0, targetVip: 6, label: '100023(VIP0)→100024(VIP6-7)真实活动继承验证(非专属新建活动)' }
};

// 2026-12-10用户纠正：判断"是否同类型"必须按后台"活动类型"列的文字，不是按VIP段/活动ID顺序
// ——100023/100024/100029/100030都是"免费+充值-按自然周"，100027/100028是"充值-自定义周期
// 不连续"，100025/100026是"充值-(按月)每日连续"，后两组都是不同类型，不在这次继承验证范围内。
// `existing`场景用的是100023/100024这组"老早就存在的正式活动"(不是我们专门新建的干净活动)，
// 和upgrade/downgrade/premium/resign这4个用100029/100030的场景验证的是同一条规则，
// 作为对真实配置场景的补充验证。
const EXISTING_ORIGIN_ACTIVITY_ID = 100023; // 免费+充值vip0
const EXISTING_TARGET_ACTIVITY_ID = 100024; // 免费+充值vip6-7

function activityIdOf(vip) {
    return vip === 5 ? ACTIVITY_VIP5 : ACTIVITY_VIP10;
}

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
        logger.info(`[${label}] premiumTiers=${JSON.stringify(data.data?.premiumTiers)}`);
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

/**
 * P1修复：核对"不应该同一天在两个activityId下各记一条"——不对"记录最终挂在哪个activityId下"
 * 做武断假设(真正继承可能是"记录仍挂origin活动但聚合读取"，也可能是"记录被迁移到target活动
 * 下"，这是实现细节，不应该强行断言哪种对)，只做最基本的数据完整性检查：同一个dayIndex+
 * rewardSource组合，不应该同时出现在origin和target两个activityId下(那样就是被重复发放/重复
 * 计数了，会直接污染活动报表统计)。
 */
function checkNoDuplicateAcrossActivities(list, originActivityId, targetActivityId, label) {
    const originKeys = new Set(
        list.filter((r) => r.activityId === originActivityId).map((r) => `${r.dayIndex}-${r.rewardSource}-${r.tierValue}`)
    );
    const targetKeys = list.filter((r) => r.activityId === targetActivityId).map((r) => `${r.dayIndex}-${r.rewardSource}-${r.tierValue}`);
    const duplicated = targetKeys.filter((k) => originKeys.has(k));
    logger.info(`[${label}] 重复计数核查: origin活动${originActivityId}记录${originKeys.size}条, target活动${targetActivityId}记录${targetKeys.length}条, 重复key=${JSON.stringify(duplicated)}`);
    check(duplicated, { [`${label} 不应该在origin和target活动下对同一天/同一奖励各记一条(排除继承实现方式的重复计数)`]: (d) => d.length === 0 });
}

/** 锁定前先尝试解锁一次兜底(已处于锁定状态时直接再锁会报错) */
function lockVipSafely(adminToken, userId, targetVip) {
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    sleep(1);
    const ok = lockVipLevel(adminToken, userId, targetVip, TENANT_ID, false);
    sleep(1);
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    return ok;
}

/**
 * 2026-12-10用户要求：`existing`场景优先走真实充值+打码量升级VIP，等最多5分钟(5次轮询，
 * 每次60秒)确认，仍未生效再用后台锁定兜底——不要像其它场景那样一开始就直接锁定。
 * `maxRealRechargeAmount`：真实充值门槛超过这个值就不现实(比如VIP6=10000/VIP7=20000这种
 * 大额门槛)，直接跳过真实充值这一步，走锁定。
 */
function ensureVipOrLockFallback(adminToken, token, userId, targetVip, maxRealRechargeAmount, label) {
    const before = getUserVipInfo(token);
    if (before?.level >= targetVip) {
        logger.info(`[${label}] 当前VIP=${before.level}已达标，无需操作`);
        return true;
    }

    const liveConfig = getVipLevelConfig(adminToken, TENANT_ID);
    const levelConfig = liveConfig?.find((c) => c.level === targetVip);
    const rechargeThreshold = levelConfig?.recharges;

    if (rechargeThreshold !== undefined && rechargeThreshold <= maxRealRechargeAmount) {
        logger.info(`[${label}] VIP${targetVip}真实充值门槛=${rechargeThreshold}(≤${maxRealRechargeAmount})，走真实充值+打码量`);
        const result = ensureVipLevel({
            userToken: token, adminToken, userId, tenantId: TENANT_ID, targetVipLevel: targetVip, forceTenant: false
        });
        logger.info(`[${label}] ensureVipLevel结果: success=${result?.success}, finalLevel=${result?.finalLevel}`);

        for (let i = 1; i <= 5; i++) {
            const vip = getUserVipInfo(token);
            logger.info(`[${label}] 第${i}次轮询VIP=${vip?.level}(期望>=${targetVip})`);
            if (vip?.level >= targetVip) {
                logger.info(`[${label}] ✅ 真实充值/打码量已生效，VIP=${vip.level}`);
                return true;
            }
            if (i < 5) sleep(60);
        }
        logger.warn(`[${label}] ⚠️ 真实充值等待5分钟仍未生效，改用后台锁定兜底`);
    } else {
        logger.info(`[${label}] VIP${targetVip}真实充值门槛=${rechargeThreshold}(>${maxRealRechargeAmount}，不现实)，直接走后台锁定`);
    }

    const ok = lockVipSafely(adminToken, userId, targetVip);
    sleep(2);
    const after = getUserVipInfo(token);
    logger.info(`[${label}] 锁定兜底后VIP=${after?.level}(锁定当天不会立即生效，预期次日才真正体现)`);
    return ok;
}

/** 检查从今天起windowDays天内(含今天)是否会跨越一个周一00:00(自然周重置点)——压缩版用3天，完整版用7天 */
function checkWindowSafety(label, windowDays) {
    const today = new Date();
    const mondayOffsets = [];
    for (let i = 0; i < windowDays; i++) {
        const d = new Date(today);
        d.setDate(d.getDate() + i);
        if (d.getDay() === 1) mondayOffsets.push(i);
    }
    // 第0天(今天)如果就是周一，是"从周一开始"的正常情形，不算跨越；只有i>0的周一才是"中途跨越"
    const crossedMondays = mondayOffsets.filter((i) => i > 0);
    if (crossedMondays.length > 0) {
        logger.warn(`[${label}] ⚠️ 本次${windowDays}天窗口会在第${crossedMondays.map((i) => i + 1).join(',')}天撞上周一00:00自然周重置点，核心验证结论可能被"自然周重置清零"污染，不可靠`);
    } else {
        logger.info(`[${label}] ✅ 本次${windowDays}天窗口(今天起)不会跨越任何一个周一00:00，可以放心推进`);
    }
}

function registerAndLock(adminToken, originVip, label) {
    const account = registerPhoneAccount(TENANT_ID, PASSWORD);
    if (!account) { logger.error(`[${label}] 注册失败`); return; }
    const token = account.token;
    const userInfo = getFrontUserInfo(token);
    const userId = userInfo?.userId;
    logger.info(`[${label}] ⭐注册成功，请把下面这行抄到脚本ACCOUNT/USER_ID常量里(或-e传入)⭐ account=${account.username}, password=${PASSWORD}, userId=${userId}`);

    // 2026-12-10紧急压缩版用3天窗口，完整版用7天窗口——调用方自己决定接下来走哪条路径，
    // 这里两个窗口长度都检查一遍，日志里都能看到
    checkWindowSafety(label, 3);
    checkWindowSafety(label, 7);

    const vip = getUserVipInfo(token);
    logger.info(`[${label}] 注册后VIP=${vip?.level}(预期0)`);
    check(vip, { [`${label} 新注册账号应天然是VIP0`]: (v) => v?.level === 0 });

    logger.info(`[${label}] 开始把VIP锁定到${originVip}`);
    const ok = lockVipSafely(adminToken, userId, originVip);
    logger.info(`[${label}] 锁定VIP=${originVip}操作: ${ok ? '已发起(锁定+立即解锁)' : '失败'}`);
    check(ok, { [`${label} 锁定VIP=${originVip}操作应成功发起`]: (v) => v === true });

    dumpRecordTable(adminToken, userId, label);
}

function runUpgradeOrDowngrade(adminToken, token, cfg, originActivityId, targetActivityId, labelPrefix) {
    if (STAGE === 'dayFast2') {
        group(`${labelPrefix}DayFast2(压缩版): VIP应已变${cfg.originVip}，签到day1后立即锁定VIP=${cfg.targetVip}`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[${labelPrefix}DayFast2] 当前VIP=${vip?.level}(预期${cfg.originVip})`);
            check(vip, { [`${labelPrefix}DayFast2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });

            const before = dumpWeekly(token, `${labelPrefix}DayFast2-签到前`);
            check(before, { [`${labelPrefix}DayFast2 GetData应成功(命中某个有效活动，接口不暴露activityId无法直接验证)`]: (d) => d.success === true });

            const sign = weeklyCheckIn(token);
            logger.info(`[${labelPrefix}DayFast2] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${labelPrefix}DayFast2 今日签到应成功`]: (r) => r.success === true });
            dumpWeekly(token, `${labelPrefix}DayFast2-签到后`);
            dumpRecordTable(adminToken, USER_ID, `${labelPrefix}DayFast2`);

            logger.info(`[${labelPrefix}DayFast2] 压缩版：开始把VIP锁定到${cfg.targetVip}(今天锁，预期明天才真正生效)`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            logger.info(`[${labelPrefix}DayFast2] 锁定VIP=${cfg.targetVip}操作: ${ok ? '已发起(锁定+立即解锁)' : '失败'}`);
            check(ok, { [`${labelPrefix}DayFast2 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'dayFast3') {
        group(`${labelPrefix}DayFast3(压缩版核心验证): VIP应已变成${cfg.targetVip}，核对1天签到进度是否继承(milestone等深入场景延后)`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[${labelPrefix}DayFast3] 当前VIP=${vip?.level}(预期${cfg.targetVip}，锁定应已在隔天生效)`);
            check(vip, { [`${labelPrefix}DayFast3 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${labelPrefix}DayFast3-切换后`);
            check(data, { [`${labelPrefix}DayFast3 GetData应成功(命中某个有效活动，接口不暴露activityId无法直接验证)`]: (d) => d.success === true });

            const days = data?.data?.days || [];
            const signedDays = days.filter((d) => d.status === 3).map((d) => d.dayIndex);
            // 2026-12-11修正：dayIndex是"自然周第几天"(周一=1)不是"账号累计签到次数"——dayFast2
            // 是"昨天"签的，不能写死检查1，要用"今天的todayIndex-1"反推dayFast2那天真实的dayIndex
            // (已验证这3天窗口不跨周一，这个算术安全)
            const todayIndex = data?.data?.todayIndex;
            const expectedDayIndex = todayIndex ? todayIndex - 1 : 1;
            logger.info(`[${labelPrefix}DayFast3] ⭐核心观察⭐ 新活动${targetActivityId}里已签天数=${JSON.stringify(signedDays)}(今天todayIndex=${todayIndex}，dayFast2那天对应dayIndex=${expectedDayIndex}，继承预期应含${expectedDayIndex}；不继承则为空)`);
            check(signedDays, {
                [`${labelPrefix}DayFast3 核心断言-若继承则dayFast2那天(dayIndex=${expectedDayIndex})应已标记已签(本次观察性断言，失败即代表没有继承)`]: (s) => s.includes(expectedDayIndex)
            });

            const records = dumpRecordTable(adminToken, USER_ID, `${labelPrefix}DayFast3`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${labelPrefix}DayFast3`);

            logger.info(`[${labelPrefix}DayFast3] 说明：这是紧急压缩版，只验证了1天签到进度是否继承；milestone(3/5/7天累计)等更深入的验证点，等上线后有更充裕自然周窗口时用完整版day2~day6补测`);
        });
        return;
    }

    if (STAGE === 'day2') {
        group(`${labelPrefix}Day2: VIP应已变${cfg.originVip}，活动${originActivityId}签到第1天`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[${labelPrefix}Day2] 当前VIP=${vip?.level}(预期${cfg.originVip})`);
            check(vip, { [`${labelPrefix}Day2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });

            const before = dumpWeekly(token, `${labelPrefix}Day2-签到前`);
            // P1修复：接口不回传activityId，服务端按VIP自动路由，这里只能断言GetData成功
            // (侧面说明命中了某个有效活动)，不能断言命中的具体是哪个activityId
            check(before, { [`${labelPrefix}Day2 GetData应成功(命中某个有效活动，接口不暴露activityId无法直接验证)`]: (d) => d.success === true });

            const sign = weeklyCheckIn(token);
            logger.info(`[${labelPrefix}Day2] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${labelPrefix}Day2 今日签到应成功`]: (r) => r.success === true });

            dumpWeekly(token, `${labelPrefix}Day2-签到后`);
            dumpRecordTable(adminToken, USER_ID, `${labelPrefix}Day2`);
        });
        return;
    }

    if (STAGE === 'day3') {
        group(`${labelPrefix}Day3: 活动${originActivityId}签到第2天`, () => {
            dumpWeekly(token, `${labelPrefix}Day3-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${labelPrefix}Day3] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${labelPrefix}Day3 今日签到应成功`]: (r) => r.success === true });
            dumpWeekly(token, `${labelPrefix}Day3-签到后`);
            dumpRecordTable(adminToken, USER_ID, `${labelPrefix}Day3`);
        });
        return;
    }

    if (STAGE === 'day4') {
        group(`${labelPrefix}Day4: 活动${originActivityId}签到第3天(应触发3天里程碑，故意不领)，签到后立即锁定VIP=${cfg.targetVip}`, () => {
            dumpWeekly(token, `${labelPrefix}Day4-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${labelPrefix}Day4] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${labelPrefix}Day4 今日签到应成功`]: (r) => r.success === true });

            const after = dumpWeekly(token, `${labelPrefix}Day4-签到后`);
            const m3 = after?.data?.milestones?.find((m) => m.days === 3);
            logger.info(`[${labelPrefix}Day4] 3天里程碑状态(应为1=待领取,故意不领): ${JSON.stringify(m3)}`);
            check(m3, { [`${labelPrefix}Day4 3天累计里程碑应已达成待领取(status=1)`]: (m) => m?.status === 1 });

            dumpRecordTable(adminToken, USER_ID, `${labelPrefix}Day4-签到后`);

            logger.info(`[${labelPrefix}Day4] 开始把VIP锁定到${cfg.targetVip}(今天锁，预期明天才真正生效)`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            logger.info(`[${labelPrefix}Day4] 锁定VIP=${cfg.targetVip}操作: ${ok ? '已发起(锁定+立即解锁)' : '失败'}`);
            check(ok, { [`${labelPrefix}Day4 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'day5') {
        group(`${labelPrefix}Day5(核心验证): VIP应已变成${cfg.targetVip}，核对是否路由到${targetActivityId}且继承进度`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[${labelPrefix}Day5] 当前VIP=${vip?.level}(预期${cfg.targetVip}，锁定应已在隔天生效)`);
            check(vip, { [`${labelPrefix}Day5 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${labelPrefix}Day5-切换后`);
            check(data, { [`${labelPrefix}Day5 GetData应成功(命中某个有效活动，接口不暴露activityId无法直接验证)`]: (d) => d.success === true });

            const days = data?.data?.days || [];
            const signedDays = days.filter((d) => d.status === 3).map((d) => d.dayIndex);
            logger.info(`[${labelPrefix}Day5] ⭐核心观察⭐ 新活动${targetActivityId}里已签天数=${JSON.stringify(signedDays)}(继承预期应含1,2,3；不继承则为空)`);
            check(signedDays, {
                [`${labelPrefix}Day5 核心断言-若继承则day1/2/3应已标记已签(本次观察性断言，失败即代表没有继承)`]: (s) => s.includes(1) && s.includes(2) && s.includes(3)
            });

            const m3 = data?.data?.milestones?.find((m) => m.days === 3);
            logger.info(`[${labelPrefix}Day5] ⭐核心观察⭐ 新活动里3天里程碑状态=${JSON.stringify(m3)}(继承预期status仍是1=待领取；不继承则是0=未达成)`);
            check(m3, {
                [`${labelPrefix}Day5 核心断言-若继承则3天里程碑应仍是待领取(本次观察性断言)`]: (m) => m?.status === 1
            });

            if (m3?.status === 1) {
                const claim = claimWeeklyReward(token, REWARD_SOURCE.MILESTONE, 3);
                logger.info(`[${labelPrefix}Day5] 尝试领取旧活动产生的3天里程碑奖励: ${msgOf(claim)}`);
                check(claim, { [`${labelPrefix}Day5 旧活动产生的3天里程碑奖励应能在新活动里成功领取(继承)`]: (r) => r.success === true });
            } else {
                logger.warn(`[${labelPrefix}Day5] 3天里程碑状态不是待领取，跳过领取尝试(已记录上面的观察结果，不是失败)`);
            }

            const records = dumpRecordTable(adminToken, USER_ID, `${labelPrefix}Day5`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${labelPrefix}Day5`);

            const detailDest = getDailyCheckInInfoById(adminToken, targetActivityId);
            logger.info(`[${labelPrefix}Day5] 活动${targetActivityId}配置(核对VIP段/奖励档位): targetDetail=${JSON.stringify(detailDest?.targetDetail)}`);
        });
        return;
    }

    if (STAGE === 'day6') {
        group(`${labelPrefix}Day6(可选继续观察): 在${targetActivityId}签到，核对累计天数延续计数还是独立计数`, () => {
            dumpWeekly(token, `${labelPrefix}Day6-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${labelPrefix}Day6] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${labelPrefix}Day6 今日签到应成功`]: (r) => r.success === true });

            const after = dumpWeekly(token, `${labelPrefix}Day6-签到后`);
            const m5 = after?.data?.milestones?.find((m) => m.days === 5);
            logger.info(`[${labelPrefix}Day6] ⭐核心观察⭐ 5天里程碑状态=${JSON.stringify(m5)}(若继承，这次签到应恰好凑满5天触发；若不继承，此刻累计只有2天，不会触发)`);
            check(m5, {
                [`${labelPrefix}Day6 核心断言-若继承则5天里程碑应被触发(本次观察性断言)`]: (m) => m?.status === 1 || m?.status === 2
            });

            dumpRecordTable(adminToken, USER_ID, `${labelPrefix}Day6`);
        });
        return;
    }

    logger.error(`[${labelPrefix}] 未知STAGE=${STAGE}`);
}

function runPremium(adminToken, token, cfg, originActivityId, targetActivityId) {
    const LP = '[Premium]';

    if (STAGE === 'dayFast2') {
        group(`${LP}DayFast2(压缩版): VIP应已变${cfg.originVip}，签到day1+充值300触发premium门槛(故意不领)后立即锁VIP=${cfg.targetVip}`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}DayFast2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });

            dumpWeekly(token, `${LP}DayFast2-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}DayFast2] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${LP}DayFast2 今日签到应成功`]: (r) => r.success === true });

            logger.info(`[${LP}DayFast2] 开始充值300触发premium最低档`);
            const rechargeResult = hybridRecharge({
                userToken: token, adminToken, userId: USER_ID, amount: 300,
                frontendFirst: true, remark: 'freeWeeklySuite-premium继承验证(压缩版)', forceTenant: false
            });
            check(rechargeResult, { [`${LP}DayFast2 充值300应成功`]: (r) => r?.success === true });

            let data = null;
            for (let i = 1; i <= 6; i++) {
                data = dumpWeekly(token, `${LP}DayFast2-充值后轮询第${i}次`);
                const tier = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
                if ((data?.data?.todayRecharge || 0) >= 300 && tier) break;
                sleep(5);
            }
            const tier300 = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
            logger.info(`[${LP}DayFast2] ⭐premium(300档)状态=${JSON.stringify(tier300)}(应可领，故意不领)`);
            check(tier300, { [`${LP}DayFast2 premium(300档)应已达标可领取(故意不领)`]: (t) => !!t && (data?.data?.todayRecharge || 0) >= 300 });

            logger.info(`[${LP}DayFast2] 开始把VIP锁定到${cfg.targetVip}`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            check(ok, { [`${LP}DayFast2 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'dayFast3') {
        group(`${LP}DayFast3(压缩版核心验证): VIP应已变成${cfg.targetVip}，核对premium(300档)是否能在新活动继续查到/领取`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}DayFast3 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${LP}DayFast3-切换后`);
            check(data, { [`${LP}DayFast3 GetData应成功`]: (d) => d.success === true });

            const tier300 = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
            logger.info(`[${LP}DayFast3] ⭐核心观察⭐ 新活动${targetActivityId}里premium(300档)状态=${JSON.stringify(tier300)}(继承预期仍可领；不继承则todayRecharge被清零/档位不可领)`);
            const todayRecharge = data?.data?.todayRecharge || 0;
            check({ tier300, todayRecharge }, {
                [`${LP}DayFast3 核心断言-若继承则premium(300档)应仍可领取(本次观察性断言)`]: (o) => !!o.tier300 && o.todayRecharge >= 300
            });

            const claim = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, 300);
            logger.info(`[${LP}DayFast3] 尝试领取旧活动产生的premium(300档)奖励: ${msgOf(claim)}`);
            check(claim, { [`${LP}DayFast3 旧活动产生的premium(300档)奖励应能在新活动里成功领取(本次观察性断言)`]: (r) => r.success === true });

            const records = dumpRecordTable(adminToken, USER_ID, `${LP}DayFast3`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${LP}DayFast3`);
        });
        return;
    }

    if (STAGE === 'day2') {
        group(`${LP}Day2: VIP应已变${cfg.originVip}，活动${originActivityId}签到第1天`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}Day2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });
            dumpWeekly(token, `${LP}Day2-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}Day2] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${LP}Day2 今日签到应成功`]: (r) => r.success === true });
            dumpWeekly(token, `${LP}Day2-签到后`);
        });
        return;
    }

    if (STAGE === 'day3') {
        group(`${LP}Day3: 签到第2天，充值300触发premium门槛(故意不领)`, () => {
            dumpWeekly(token, `${LP}Day3-签到前`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}Day3] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${LP}Day3 今日签到应成功`]: (r) => r.success === true });

            logger.info(`[${LP}Day3] 开始充值300触发premium最低档`);
            const rechargeResult = hybridRecharge({
                userToken: token, adminToken, userId: USER_ID, amount: 300,
                frontendFirst: true, remark: 'freeWeeklySuite-premium继承验证', forceTenant: false
            });
            check(rechargeResult, { [`${LP}Day3 充值300应成功`]: (r) => r?.success === true });

            // todayRecharge识别有延迟，轮询等待
            let data = null;
            for (let i = 1; i <= 6; i++) {
                data = dumpWeekly(token, `${LP}Day3-充值后轮询第${i}次`);
                const tier = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
                if ((data?.data?.todayRecharge || 0) >= 300 && tier) break;
                sleep(5);
            }
            const tier300 = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
            logger.info(`[${LP}Day3] ⭐premium(300档)状态=${JSON.stringify(tier300)}(应可领，故意不领)`);
            check(tier300, { [`${LP}Day3 premium(300档)应已达标可领取(故意不领)`]: (t) => !!t && (data?.data?.todayRecharge || 0) >= 300 });
        });
        return;
    }

    if (STAGE === 'day4') {
        group(`${LP}Day4: 签到第3天，签到后锁VIP=${cfg.targetVip}`, () => {
            dumpWeekly(token, `${LP}Day4-签到前`);
            const sign = weeklyCheckIn(token);
            check(sign, { [`${LP}Day4 今日签到应成功`]: (r) => r.success === true });
            dumpWeekly(token, `${LP}Day4-签到后`);

            logger.info(`[${LP}Day4] 开始把VIP锁定到${cfg.targetVip}`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            check(ok, { [`${LP}Day4 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'day5') {
        group(`${LP}Day5(核心验证): VIP应已变成${cfg.targetVip}，核对premium(300档)是否能在新活动继续查到/领取`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}Day5 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${LP}Day5-切换后`);
            check(data, { [`${LP}Day5 GetData应成功`]: (d) => d.success === true });

            const tier300 = data?.data?.premiumTiers?.find((t) => t.minRecharge === 300);
            logger.info(`[${LP}Day5] ⭐核心观察⭐ 新活动${targetActivityId}里premium(300档)状态=${JSON.stringify(tier300)}(继承预期仍可领；不继承则todayRecharge被清零/档位不可领)`);
            const todayRecharge = data?.data?.todayRecharge || 0;
            check({ tier300, todayRecharge }, {
                [`${LP}Day5 核心断言-若继承则premium(300档)应仍可领取(本次观察性断言)`]: (o) => !!o.tier300 && o.todayRecharge >= 300
            });

            const claim = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, 300);
            logger.info(`[${LP}Day5] 尝试领取旧活动产生的premium(300档)奖励: ${msgOf(claim)}`);
            check(claim, { [`${LP}Day5 旧活动产生的premium(300档)奖励应能在新活动里成功领取(本次观察性断言)`]: (r) => r.success === true });

            const records = dumpRecordTable(adminToken, USER_ID, `${LP}Day5`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${LP}Day5`);
        });
        return;
    }

    logger.error(`${LP} 未知STAGE=${STAGE}`);
}

function runResign(adminToken, token, cfg, originActivityId, targetActivityId) {
    const LP = '[Resign]';

    if (STAGE === 'dayFast2') {
        group(`${LP}DayFast2(压缩版): VIP应已变${cfg.originVip}，**故意不签到**(留着day1漏签)，立即锁定VIP=${cfg.targetVip}`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}DayFast2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });

            const data = dumpWeekly(token, `${LP}DayFast2-只查不签`);
            check(data, { [`${LP}DayFast2 GetData应成功(本阶段故意不调WeeklyCheckIn，留出day1漏签)`]: (d) => d.success === true });
            logger.warn(`[${LP}DayFast2] 本阶段故意不签到——day1(今天)会变成漏签记录，留给DayFast3核心验证用`);

            logger.info(`[${LP}DayFast2] 开始把VIP锁定到${cfg.targetVip}`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            check(ok, { [`${LP}DayFast2 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'dayFast3') {
        group(`${LP}DayFast3(压缩版核心验证): VIP应已变成${cfg.targetVip}，尝试补签day1，看漏签记录能否继承`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}DayFast3 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${LP}DayFast3-切换后`);
            check(data, { [`${LP}DayFast3 GetData应成功`]: (d) => d.success === true });

            // 2026-12-11修正：dayIndex是"自然周第几天"不是"账号累计次数"——dayFast2阶段"故意
            // 不签到"留下的漏签，是"昨天"那个dayIndex，不是写死的1，用"今天todayIndex-1"反推
            const todayIndex = data?.data?.todayIndex;
            const missedDayIndex = todayIndex ? todayIndex - 1 : 1;
            const day1 = data?.data?.days?.find((d) => d.dayIndex === missedDayIndex);
            logger.info(`[${LP}DayFast3] ⭐核心观察⭐ 新活动${targetActivityId}里dayFast2那天(dayIndex=${missedDayIndex})状态=${JSON.stringify(day1)}(继承预期仍是"未签可补"；不继承则可能是"未来天数"或其它状态)`);

            // 2026-12-10用户提醒：补签不是无条件的，resign.condition=2(全部达标)要求先真实
            // 充值300+凑够有效投注500，不能直接调weeklyReSign就假设会成功
            const condMet = satisfyResignCondition(token, adminToken, USER_ID, 300, 500);
            check(condMet, { [`${LP}DayFast3 补签条件(充值300+有效投注500)应满足`]: (c) => c.success === true });

            const resign = weeklyReSign(token, missedDayIndex);
            logger.info(`[${LP}DayFast3] 尝试补签dayFast2那天(dayIndex=${missedDayIndex}): ${msgOf(resign)}`);
            check(resign, {
                [`${LP}DayFast3 核心断言-若继承则day1漏签记录应能在新活动里成功补签(本次观察性断言，失败即代表没有继承)`]: (r) => r.success === true
            });

            const records = dumpRecordTable(adminToken, USER_ID, `${LP}DayFast3`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${LP}DayFast3`);
        });
        return;
    }

    if (STAGE === 'day2') {
        group(`${LP}Day2: VIP应已变${cfg.originVip}，**故意不签到**(留着day1漏签)`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}Day2 VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });
            const data = dumpWeekly(token, `${LP}Day2-只查不签`);
            check(data, { [`${LP}Day2 GetData应成功(本阶段故意不调WeeklyCheckIn，留出day1漏签)`]: (d) => d.success === true });
            logger.warn(`[${LP}Day2] 本阶段故意不签到——day1(今天)会变成漏签记录，留给day4核心验证用`);
        });
        return;
    }

    if (STAGE === 'day3') {
        group(`${LP}Day3: 签到第2天(day1仍漏签未补)，签到后锁VIP=${cfg.targetVip}`, () => {
            const before = dumpWeekly(token, `${LP}Day3-签到前`);
            const day1Before = before?.data?.days?.find((d) => d.dayIndex === 1);
            logger.info(`[${LP}Day3] day1状态(应为未签/可补签)=${JSON.stringify(day1Before)}`);

            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}Day3] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${LP}Day3 今日签到应成功`]: (r) => r.success === true });
            dumpWeekly(token, `${LP}Day3-签到后`);

            logger.info(`[${LP}Day3] 开始把VIP锁定到${cfg.targetVip}`);
            const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
            check(ok, { [`${LP}Day3 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'day4') {
        group(`${LP}Day4(核心验证): VIP应已变成${cfg.targetVip}，尝试补签day1，看漏签记录能否继承`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}Day4 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${LP}Day4-切换后`);
            check(data, { [`${LP}Day4 GetData应成功`]: (d) => d.success === true });

            const day1 = data?.data?.days?.find((d) => d.dayIndex === 1);
            logger.info(`[${LP}Day4] ⭐核心观察⭐ 新活动${targetActivityId}里day1状态=${JSON.stringify(day1)}(继承预期仍是"未签可补"；不继承则可能是"未来天数"或其它状态)`);

            // 2026-12-10用户提醒：补签不是无条件的，resign.condition=2(全部达标)要求先真实
            // 充值300+凑够有效投注500，不能直接调weeklyReSign就假设会成功
            const condMet = satisfyResignCondition(token, adminToken, USER_ID, 300, 500);
            check(condMet, { [`${LP}Day4 补签条件(充值300+有效投注500)应满足`]: (c) => c.success === true });

            const resign = weeklyReSign(token, 1);
            logger.info(`[${LP}Day4] 尝试补签day1: ${msgOf(resign)}`);
            check(resign, {
                [`${LP}Day4 核心断言-若继承则day1漏签记录应能在新活动里成功补签(本次观察性断言，失败即代表没有继承)`]: (r) => r.success === true
            });

            const records = dumpRecordTable(adminToken, USER_ID, `${LP}Day4`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${LP}Day4`);
        });
        return;
    }

    logger.error(`${LP} 未知STAGE=${STAGE}`);
}

function runFullProgress(adminToken, token, cfg, originActivityId, targetActivityId) {
    const LP = '[FullProgress]';

    const dayIndexOfStage = { day2: 1, day3: 2, day4: 3, day5: 4, day6: 5, day7: 6 };

    if (dayIndexOfStage[STAGE] !== undefined) {
        const dayIndex = dayIndexOfStage[STAGE];
        group(`${LP}${STAGE}: 签到第${dayIndex}天(连续全勤，用runDailyRoutine顺手领完能领的奖励)`, () => {
            if (dayIndex === 1) {
                const vip = getUserVipInfo(token);
                check(vip, { [`${LP}${STAGE} VIP应已变为${cfg.originVip}`]: (v) => v?.level === cfg.originVip });
            }
            if (dayIndex === 4) {
                // 第4天顺手充值1200冲最高档premium(该活动premiumTiers=[300,600,1200])
                logger.info(`[${LP}${STAGE}] 顺手充值1200冲最高档premium`);
                const rechargeResult = hybridRecharge({
                    userToken: token, adminToken, userId: USER_ID, amount: 1200,
                    frontendFirst: true, remark: 'freeWeeklySuite-fullProgress全勤', forceTenant: false
                });
                check(rechargeResult, { [`${LP}${STAGE} 充值1200应成功`]: (r) => r?.success === true });
                sleep(10); // todayRecharge识别有延迟
            }
            const summary = runDailyRoutine(token, 1, `${LP}${STAGE}`);
            check(summary, { [`${LP}${STAGE} 今日签到应成功(或已签过)`]: (s) => s.signedToday === true || s.signedToday === null });
            dumpWeekly(token, `${LP}${STAGE}-收尾后`);

            if (dayIndex === 6) {
                logger.info(`[${LP}${STAGE}] 第6天(本周第7天，签满7天)完成，开始把VIP锁定到${cfg.targetVip}(今天锁，预期明天才真正生效，而明天是下周一——本场景本来就要跨自然周验证健壮性)`);
                const ok = lockVipSafely(adminToken, USER_ID, cfg.targetVip);
                check(ok, { [`${LP}${STAGE} 锁定VIP=${cfg.targetVip}操作应成功发起`]: (v) => v === true });
            }
        });
        return;
    }

    if (STAGE === 'day8') {
        group(`${LP}Day8(核心验证，必然跨自然周): VIP应已变成${cfg.targetVip}，核对新活动能否正常签到(健壮性，不追求继承)`, () => {
            const vip = getUserVipInfo(token);
            check(vip, { [`${LP}Day8 VIP应已变为${cfg.targetVip}`]: (v) => v?.level === cfg.targetVip });

            const data = dumpWeekly(token, `${LP}Day8-切换后(新自然周)`);
            check(data, { [`${LP}Day8 GetData应成功(不应该因为旧活动"已完成"状态residual而报错)`]: (d) => d.success === true });

            logger.info(`[${LP}Day8] 说明：这一天本身就是新自然周的第1天，days[]/milestones按已确认规则(SW-I07)本来就会清零重开，这里**不**对"是否继承"做断言——核心目的是确认"进度已满的老会员切VIP后，新活动能正常签到，不会卡在异常状态`);
            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}Day8] WeeklyCheckIn: ${msgOf(sign)}`);
            check(sign, { [`${LP}Day8 新活动${targetActivityId}新一周day1应能正常签到(验证健壮性，不是继承性)`]: (r) => r.success === true });

            const records = dumpRecordTable(adminToken, USER_ID, `${LP}Day8`);
            checkNoDuplicateAcrossActivities(records, originActivityId, targetActivityId, `${LP}Day8`);
        });
        return;
    }

    logger.error(`${LP} 未知STAGE=${STAGE}`);
}

/**
 * `existing`场景：用100023(VIP0)/100024(VIP6-7)这组老早就存在的正式活动验证继承，而不是
 * 专属新建的100029/100030。和那4个场景的关键差异：
 *   - day1不锁VIP——新注册账号天然VIP0，正好匹配100023的targetDetail=0，不需要操作。
 *   - 100023的day1门槛实测是vipLevel=1(不是0)，VIP0账号直接签day1预期会失败，需要先把VIP
 *     真实充值到1才能签——这是之前发现的"100023本周VIP门槛全部≥1"这个配置缺陷的直接体现。
 *   - **核心观察点（不是预设结论）**：VIP从0充值到1之后，账号是否还会被路由到100023（因为
 *     100023的targetDetail=0，理论上只有VIP恰好是0的账号才匹配），还是被切到了别的VIP1-2
 *     活动——这个问题本身也是这次验证要揭示的，不提前假设答案。
 *   - VIP控制方式用`ensureVipOrLockFallback`：VIP0→1用真实充值(门槛200，很小，必然走真实
 *     路径)；VIP1→6用真实充值优先，但VIP6门槛10000过大，预期会走锁定兜底。
 */
function runExisting(adminToken, token, userId) {
    const LP = '[Existing]';

    if (STAGE === 'dayFast2') {
        group(`${LP}DayFast2: VIP0尝试签100023的day1(预期门槛不够失败)，充值真实升级VIP到1后重试，成功后立即升级VIP到6`, () => {
            const before = dumpWeekly(token, `${LP}DayFast2-VIP0时`);
            check(before, { [`${LP}DayFast2 VIP0时GetData应成功(命中100023，targetDetail=0匹配)`]: (d) => d.success === true });

            const trySignVip0 = weeklyCheckIn(token);
            logger.info(`[${LP}DayFast2] VIP0时尝试签到day1: ${msgOf(trySignVip0)}(预期因门槛vipLevel=1不够而失败，这是已知的100023配置缺陷，不是本次新发现的bug)`);

            logger.info(`[${LP}DayFast2] 开始把VIP从0真实充值升级到1(门槛很小，走真实路径)`);
            const ok1 = ensureVipOrLockFallback(adminToken, token, userId, 1, 2000, `${LP}DayFast2-升VIP1`);
            check(ok1, { [`${LP}DayFast2 升级VIP=1操作应成功(真实充值)`]: (v) => v === true });

            const vip1 = getUserVipInfo(token);
            logger.info(`[${LP}DayFast2] 升级后VIP=${vip1?.level}`);

            const afterVip1 = dumpWeekly(token, `${LP}DayFast2-VIP1后`);
            logger.info(`[${LP}DayFast2] ⭐核心观察⭐ VIP从0变1后GetData=${msgOf(afterVip1)}(观察：是否仍命中100023，还是切到了别的VIP1-2活动——通过后面签到成功与否+记录表activityId核对)`);

            const sign = weeklyCheckIn(token);
            logger.info(`[${LP}DayFast2] VIP1时尝试签到day1: ${msgOf(sign)}`);
            check(sign, { [`${LP}DayFast2 VIP1时day1签到应成功`]: (r) => r.success === true });

            const records = dumpRecordTable(adminToken, userId, `${LP}DayFast2-签到后`);
            const hit23 = records.some((r) => r.activityId === EXISTING_ORIGIN_ACTIVITY_ID);
            logger.info(`[${LP}DayFast2] ⭐核心观察⭐ 签到记录里是否命中100023=${hit23}(records里实际activityId=${JSON.stringify(records.map((r) => r.activityId))})`);

            logger.info(`[${LP}DayFast2] 开始把VIP升级到6(门槛10000过大，预期走锁定兜底)`);
            const ok2 = ensureVipOrLockFallback(adminToken, token, userId, 6, 2000, `${LP}DayFast2-升VIP6`);
            check(ok2, { [`${LP}DayFast2 升级VIP=6操作应成功(真实充值或锁定兜底)`]: (v) => v === true });
        });
        return;
    }

    if (STAGE === 'dayFast3') {
        group(`${LP}DayFast3(核心验证): VIP应已变成6(或7)，核对是否路由到100024且day1进度是否继承`, () => {
            const vip = getUserVipInfo(token);
            logger.info(`[${LP}DayFast3] 当前VIP=${vip?.level}(预期>=6)`);
            check(vip, { [`${LP}DayFast3 VIP应已变为6或以上`]: (v) => v?.level >= 6 });

            const data = dumpWeekly(token, `${LP}DayFast3-切换后`);
            check(data, { [`${LP}DayFast3 GetData应成功(预期命中100024)`]: (d) => d.success === true });

            const days = data?.data?.days || [];
            const signedDays = days.filter((d) => d.status === 3).map((d) => d.dayIndex);
            // 2026-12-11修正：同upgrade/downgrade，dayIndex是自然周第几天，用今天todayIndex-1反推
            const todayIndex = data?.data?.todayIndex;
            const expectedDayIndex = todayIndex ? todayIndex - 1 : 1;
            logger.info(`[${LP}DayFast3] ⭐核心观察⭐ 新活动里已签天数=${JSON.stringify(signedDays)}(今天todayIndex=${todayIndex}，dayFast2那天对应dayIndex=${expectedDayIndex}，继承预期应含${expectedDayIndex}；不继承则为空)`);
            check(signedDays, {
                [`${LP}DayFast3 核心断言-若继承则dayFast2那天(dayIndex=${expectedDayIndex})应已标记已签(本次观察性断言，失败即代表没有继承)`]: (s) => s.includes(expectedDayIndex)
            });

            const records = dumpRecordTable(adminToken, userId, `${LP}DayFast3`);
            checkNoDuplicateAcrossActivities(records, EXISTING_ORIGIN_ACTIVITY_ID, EXISTING_TARGET_ACTIVITY_ID, `${LP}DayFast3`);

            logger.info(`[${LP}DayFast3] 说明：这组用的是真实存在的正式活动(100023/100024)，不是专属新建的干净活动，结论对实际业务配置更有代表性`);
        });
        return;
    }

    logger.error(`${LP} 未知STAGE=${STAGE}`);
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[VipSegmentInheritance] 必须 -e TENANT_ID=3006 运行');
        return;
    }
    const cfg = SCENARIOS[SCENARIO];
    if (!cfg) {
        logger.error(`[VipSegmentInheritance] 未知SCENARIO=${SCENARIO}，可选: ${Object.keys(SCENARIOS).join('/')}`);
        return;
    }
    const isExisting = SCENARIO === 'existing';
    const originActivityId = isExisting ? EXISTING_ORIGIN_ACTIVITY_ID : activityIdOf(cfg.originVip);
    const targetActivityId = isExisting ? EXISTING_TARGET_ACTIVITY_ID : activityIdOf(cfg.targetVip);

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;

    if (STAGE === 'day1') {
        if (isExisting) {
            group(`[existing]Day1: 注册新账号(天然VIP0，正好匹配100023的targetDetail=0，不需要锁定) —— ${cfg.label}`, () => {
                const account = registerPhoneAccount(TENANT_ID, PASSWORD);
                if (!account) { logger.error('[existing]Day1 注册失败'); return; }
                const token = account.token;
                const userInfo = getFrontUserInfo(token);
                const userId = userInfo?.userId;
                logger.info(`[existing]Day1 ⭐注册成功，请把下面这行抄到脚本ACCOUNT/USER_ID常量里(或-e传入)⭐ account=${account.username}, password=${PASSWORD}, userId=${userId}`);
                const vip = getUserVipInfo(token);
                logger.info(`[existing]Day1 注册后VIP=${vip?.level}(预期0，正好匹配100023)`);
                check(vip, { 'existing Day1 新注册账号应天然是VIP0': (v) => v?.level === 0 });
                dumpRecordTable(adminToken, userId, '[existing]Day1');
            });
        } else {
            group(`[${SCENARIO}]Day1: 注册新账号，锁定VIP=${cfg.originVip}(今天锁，预期次日才真正生效) —— ${cfg.label}`, () => {
                registerAndLock(adminToken, cfg.originVip, `[${SCENARIO}]Day1`);
            });
        }
        return;
    }

    if (!ACCOUNT || !USER_ID) {
        logger.error('[VipSegmentInheritance] day2及之后必须通过 -e ACCOUNT= -e USER_ID= 传入day1注册的账号(或改脚本里的常量)');
        return;
    }
    const token = loginByPasswordRetry(ACCOUNT, PASSWORD);
    if (!token) { logger.error('[VipSegmentInheritance] 登录失败'); return; }

    if (SCENARIO === 'upgrade' || SCENARIO === 'downgrade') {
        runUpgradeOrDowngrade(adminToken, token, cfg, originActivityId, targetActivityId, SCENARIO === 'upgrade' ? '[Upgrade]' : '[Downgrade]');
    } else if (SCENARIO === 'premium') {
        runPremium(adminToken, token, cfg, originActivityId, targetActivityId);
    } else if (SCENARIO === 'resign') {
        runResign(adminToken, token, cfg, originActivityId, targetActivityId);
    } else if (SCENARIO === 'fullProgress') {
        runFullProgress(adminToken, token, cfg, originActivityId, targetActivityId);
    } else if (SCENARIO === 'existing') {
        runExisting(adminToken, token, USER_ID);
    }
}
