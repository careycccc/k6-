/**
 * freeWeeklySuite —— 批量模拟"真实用户VIP自然增长/降低，从老类型(充值-自定义周期不连续)
 * 活动过渡到新类型(免费+充值-按自然周)活动"这条路径的签到进度继承，比"同类型内部VIP段切换"
 * (`vipSegmentInheritanceVerify3006.js`)更贴近3006商户真实的多活动VIP分段部署情况。
 *
 * **需求口径(2026-12-10用户澄清)**：用户明确"老活动"指100027(VIP3-4)/100028(VIP11-12)——
 * 明天(12-11)才生效的那两个"充值-自定义周期不连续"活动，"新活动"指100029(VIP5)/100030
 * (VIP10)这组"免费+充值-按自然周"专属活动。验证两条自然VIP过渡路径：
 *   - VIP3/4(100027) → 升级到VIP5(100029)：跨活动类型的自然升级，之前在100027的签到进度
 *     是否继承到100029。
 *   - VIP11/12(100028) → 降级到VIP10(100030)：跨活动类型的降级，同样验证进度继承。
 *
 * **⚠️ 用户强调的操作风险(必须精确把控VIP，不能冲过头)**：如果充值/打码量控制不精确，
 * 目标VIP3的账号冲到了VIP5，这个账号明天就不再匹配100027(targetDetail="3,4")了，会
 * 直接废掉这条验证路径。本脚本对VIP3/4组用`ensureVipLevel`的`pinBelowLevel`机制精确
 * 卡位(充值+打码量都夹在"刚好够目标VIP，但不到下一级门槛"的安全区间内，不随机浮动)；
 * VIP11/12组因为真实充值门槛(11万/12万)过大不现实，直接用`lockVipLevel`精确锁定(本身
 * 就不存在"冲过头"问题)。"随机"体现在：目标VIP是组内哪个具体值(3或4/11或12)随机分配。
 *
 * **⚠️ 2026-12-10用户补充的等待策略**：充值投注发起后，不要用短sleep就去查VIP——先统一
 * 等5分钟查一次，还没变化再等5分钟(累计10分钟)查一次，10分钟都没变化就**跳过这个账号**
 * (记录为"未确认生效"但不阻塞整批，继续处理下一个)，不要无限等待。为了不让"每个账号各自
 * 等最多10分钟"拖垮总耗时(5个账号最坏要50分钟)，本脚本改成"批量发起充值→统一等待→批量
 * 确认"两阶段模式：先把5个账号的充值/下注都发起完，再统一sleep等待，最后一次性查完。
 *
 * **⚠️ 2026-12-10用户提醒：补签不是无条件的**——100029/100030(`weeklyConfig.resign`
 * `condition:2`)要求充值300+有效投注500全部达标才能真正补签成功，已封装成
 * `vipProgressHelper.js`的`satisfyResignCondition`。**100027/100028的`weeklyConfig`
 * 实测是`null`——这两个老类型活动根本没有"补签"这个功能**，之前设想"老活动也做随机补签"
 * 是想当然，已撤回；"随机漏签又补"的模拟只在vip5Base组(100029，确认有resign配置)里做。
 *
 * **4个VIP5"老账号"的作用**：用户要求额外找4个已是VIP5的老账号，今天就在100029签到，
 * 补充真实数据样本——这4个不涉及"明天切老活动"的路径(VIP5本来就在100029范围内，不会
 * 倒退到VIP3/4)，是独立的辅助数据。2026-12-10当晚尝试过`GetPageList`按`vipLevel`筛选
 * 查现成VIP5老账号，接口返回空(这个筛选参数对服务端可能不生效)，翻页搜索成本较高——
 * 改为新注册4个专用账号，避免复用已经在跑其它场景(upgrade/premium/resign)的账号导致
 * 互相干扰。这4个账号"老账号"的语义弱化为"独立于VIP3/4/11/12过渡路径之外、专门产出
 * 100029真实数据的第三组账号"，不是真正意义上历史已存在的账号。
 *
 * **k6限制**：脚本内部不能直接写文件，每组账号信息打印为`##ACCT##{...}`标记行，执行者
 * 需要手动把这些行追加到`state/batchVipTransition3006.ndjson`，供后续STAGE用`open()`读取
 * (这是项目既有惯例，见`vipDowngradeCrossDayProbe.js`头部注释)。
 *
 * **运行方式**：
 *   k6 run -e TENANT_ID=3006 -e GROUP=lowVip   -e STAGE=day1 batchVipTransitionSimulate3006.js   (5个账号，目标VIP3/4)
 *   k6 run -e TENANT_ID=3006 -e GROUP=highVip  -e STAGE=day1 batchVipTransitionSimulate3006.js   (5个账号，目标VIP11/12)
 *   k6 run -e TENANT_ID=3006 -e GROUP=vip5Base -e STAGE=day1 batchVipTransitionSimulate3006.js   (4个账号，锁VIP5，次日生效)
 *
 * **后续节奏**：
 *   - lowVip/highVip组：day1(今晚)充值/锁定到位(不签到，100027/100028明天才开)；
 *     day2(明天12-11)在对应老活动签到(探测`getActivityInformationList`返回结构，老类型
 *     没有独立签到按钮，真正的"充值触发+领取"流程明天实测后再精细化)；
 *     day3(后天12-12)继续推进VIP到目标(lowVip升到5/highVip降到10)，核心验证是否路由+继承。
 *   - vip5Base组：day1(今晚)只锁VIP5(次日生效)；day2(明天)VIP验证=5后签到day1；
 *     day3(后天)随机(50/50)决定——直接正常签到day2，或者故意跳过后立即用
 *     `satisfyResignCondition`+`weeklyReSign`补签(模拟真实用户"随机漏签又随机补")。
 */

import { check, group, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { getDailyCheckInUserList, receiveDailyCheckInReward } from '../signinApi.js';
import { getActivityInformationList } from '../../common/activityInfoApi.js';
import { getWeeklyCheckInData, weeklyCheckIn, weeklyReSign, claimWeeklyReward, REWARD_SOURCE, getUserFinancialList } from './freeWeeklySigninApi.js';
import { getUserVipInfo, lockVipLevel, unlockVipLevel, ensureVipLevel, satisfyResignCondition } from './vipProgressHelper.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';

export const options = { scenarios: { verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '30m' } } };

const TENANT_ID = '3006';
const GROUP = __ENV.GROUP || 'lowVip';
const STAGE = __ENV.STAGE || 'day1';
const PASSWORD = 'qwer1234';

const ACTIVITY_100027 = 100027;
const ACTIVITY_100028 = 100028;
const ACTIVITY_100029 = 100029;
const ACTIVITY_100030 = 100030;

let savedAccounts = [];
if (STAGE !== 'day1') {
    try {
        savedAccounts = open('./state/batchVipTransition3006.ndjson').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a.group === GROUP);
    } catch (e) {
        savedAccounts = [];
    }
}

function msgOf(r) {
    return `success=${r?.success}, msgCode=${r?.msgCode}, msg=${r?.msg || r?.raw?.msg}`;
}

function lockVipSafely(adminToken, userId, targetVip) {
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    sleep(1);
    const ok = lockVipLevel(adminToken, userId, targetVip, TENANT_ID, false);
    sleep(1);
    unlockVipLevel(adminToken, userId, TENANT_ID, false);
    return ok;
}

function registerOne(tag) {
    const account = registerPhoneAccount(TENANT_ID, PASSWORD);
    if (!account) { logger.error(`[${tag}] 注册失败`); return null; }
    const token = account.token;
    const userInfo = getFrontUserInfo(token);
    const userId = userInfo?.userId;
    logger.info(`[${tag}] 注册成功 account=${account.username}, userId=${userId}`);
    return { account: account.username, userId, token };
}

/**
 * 2026-12-10用户质疑修复：lowVip/highVip组day1原来只做了"充值升VIP"，完全没有调用
 * 签到/补签接口——必须在"充值升VIP"之前先完成"今天的签到"，此时VIP还是0/1，服务端会
 * 路由命中100023(VIP0/1档)；如果先把VIP冲到3/4/11/12，今天根本没有对应活动可签
 * (100027/100028要明天才开)，"今天的签到"这个动作就彻底落空了。
 *
 * "随机"体现在：60%概率直接正常签到，40%概率故意先不签、满足补签条件(充值300+有效投注
 * 500)后用WeeklyReSign补签今天——模拟真实用户"有的当天准时签，有的忘了过会儿才补"。
 */
function runTodaySignOrResign(token, adminToken, userId, tag) {
    const willResign = Math.random() < 0.4;
    if (!willResign) {
        const sign = weeklyCheckIn(token);
        logger.info(`${tag} 今日签到(正常): ${msgOf(sign)}`);
        check(sign, { [`${tag} 今日签到应成功`]: (r) => r.success === true });
        return { mode: 'sign', result: sign };
    }
    logger.info(`${tag} 本次随机决定：故意先不签到，满足补签条件后再找回`);
    const condMet = satisfyResignCondition(token, adminToken, userId, 300, 500);
    check(condMet, { [`${tag} 补签条件(充值300+有效投注500)应满足`]: (c) => c.success === true });
    const data = getWeeklyCheckInData(token);
    const todayIndex = data?.data?.todayIndex;
    if (!todayIndex) {
        logger.error(`${tag} 拿不到todayIndex(GetWeeklyCheckInData: ${msgOf(data)})，无法补签`);
        return { mode: 'resign', result: { success: false } };
    }
    const resign = weeklyReSign(token, todayIndex);
    logger.info(`${tag} 今日补签(todayIndex=${todayIndex}): ${msgOf(resign)}`);
    check(resign, { [`${tag} 补签应成功`]: (r) => r.success === true });
    return { mode: 'resign', result: resign };
}

/**
 * 2026-12-10用户要求"领取需要随机一点"：对当前已达标的每一档premium充值加赠，各自独立
 * 50%概率决定要不要领(不是像runDailyRoutine那样达标就全领)，模拟真实用户"有的领有的不领"。
 * lowVip/highVip组day1的milestone门槛(最低3天)今天肯定没达标，不处理这一项。
 */
function maybeClaimPremium(token, tag) {
    const data = getWeeklyCheckInData(token);
    if (!data?.success) {
        logger.info(`${tag} GetWeeklyCheckInData失败，跳过premium随机领取: ${msgOf(data)}`);
        return;
    }
    const todayRecharge = data.data?.todayRecharge || 0;
    const reachedTiers = (data.data?.premiumTiers || []).filter((t) => todayRecharge >= t.minRecharge);
    if (reachedTiers.length === 0) {
        logger.info(`${tag} 当前todayRecharge=${todayRecharge}，没有达标的premium档位`);
        return;
    }
    for (const tier of reachedTiers) {
        if (Math.random() >= 0.5) {
            logger.info(`${tag} premium档位minRecharge=${tier.minRecharge}已达标，本次随机决定不领(模拟真实用户有的不领)`);
            continue;
        }
        const claimResult = claimWeeklyReward(token, REWARD_SOURCE.PREMIUM, tier.minRecharge);
        logger.info(`${tag} premium档位minRecharge=${tier.minRecharge}随机决定领取: ${msgOf(claimResult)}`);
    }
}

/**
 * 批量确认：对一批账号统一等待5分钟→查一次→没达标的再等5分钟(累计10分钟)→再查一次→
 * 仍未达标的标记为未确认生效(但保留账号本身，不丢弃，只是日志提醒)。
 */
function batchConfirmVip(entries, label) {
    logger.info(`[${label}] 全部${entries.length}个账号的充值/下注已发起，开始统一等待5分钟确认VIP生效`);
    sleep(300);
    let pending = entries.filter((e) => {
        const vip = getUserVipInfo(e.token);
        const ok = vip?.level >= e.targetVip;
        logger.info(`[${label}] 第1轮(5分钟)确认 userId=${e.userId} 当前VIP=${vip?.level}(期望${e.targetVip}) ${ok ? '✅已生效' : '⏳未生效'}`);
        return !ok;
    });
    if (pending.length === 0) {
        logger.info(`[${label}] 全部账号5分钟内已确认生效`);
        return;
    }
    logger.warn(`[${label}] 还有${pending.length}个账号未生效，再等5分钟(累计10分钟)`);
    sleep(300);
    pending = pending.filter((e) => {
        const vip = getUserVipInfo(e.token);
        const ok = vip?.level >= e.targetVip;
        logger.info(`[${label}] 第2轮(10分钟)确认 userId=${e.userId} 当前VIP=${vip?.level}(期望${e.targetVip}) ${ok ? '✅已生效' : '⚠️仍未生效，跳过本账号'}`);
        return !ok;
    });
    if (pending.length > 0) {
        logger.warn(`[${label}] 等待10分钟后仍有${pending.length}个账号(userId=${pending.map((e) => e.userId).join(',')})未确认VIP生效，按用户要求跳过不再等待，明天实测时再单独核实`);
    }
}

function runLowVipDay1() {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    const entries = [];
    // 阶段1：批量发起充值+下注(不等待确认)
    for (let i = 0; i < 5; i++) {
        const tag = `[lowVip-${i + 1}]`;
        const reg = registerOne(tag);
        if (!reg) continue;

        // 必须先完成"今天的签到/补签"(此时VIP还是0/1，命中100023)，再升VIP到目标段，
        // 否则VIP一旦冲到3/4，今天找不到对应活动(100027明天才开)，"今天的签到"就落空了
        runTodaySignOrResign(reg.token, adminToken, reg.userId, tag);

        const targetVip = Math.random() < 0.5 ? 3 : 4;
        const pinBelow = targetVip + 1; // 3→不冲到4；4→不冲到5
        logger.info(`${tag} 随机分配目标VIP=${targetVip}(卡位上限<VIP${pinBelow})`);

        const result = ensureVipLevel({
            userToken: reg.token, adminToken, userId: reg.userId, tenantId: TENANT_ID,
            targetVipLevel: targetVip, pinBelowLevel: pinBelow, forceTenant: false
        });
        logger.info(`${tag} ensureVipLevel结果: success=${result?.success}, finalLevel=${result?.finalLevel}`);
        check(result, { [`${tag} 充值/下注操作应成功发起`]: (r) => r?.success === true });

        maybeClaimPremium(reg.token, tag);

        const row = { group: 'lowVip', account: reg.account, password: PASSWORD, userId: reg.userId, targetVip, token: reg.token, createdAt: new Date().toISOString() };
        entries.push(row);
    }
    // 阶段2：统一等待确认(5分钟+5分钟)
    batchConfirmVip(entries, '[lowVip]');
    // 阶段3：打印落盘标记(不含token，token不持久化)
    for (const e of entries) {
        const persist = { group: e.group, account: e.account, password: e.password, userId: e.userId, targetVip: e.targetVip, createdAt: e.createdAt };
        console.log(`##ACCT##${JSON.stringify(persist)}`);
    }
    logger.info(`[lowVip] 本组共处理${entries.length}个账号，请把上面所有##ACCT##行追加到state/batchVipTransition3006.ndjson`);
}

function runHighVipDay1() {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    const results = [];
    for (let i = 0; i < 5; i++) {
        const tag = `[highVip-${i + 1}]`;
        const reg = registerOne(tag);
        if (!reg) continue;

        // 同lowVip：先完成"今天的签到/补签"(VIP还是0/1，命中100023)，再锁定到11/12，
        // 否则锁定后今天在100027/100028(明天才开)什么都签不了
        runTodaySignOrResign(reg.token, adminToken, reg.userId, tag);
        maybeClaimPremium(reg.token, tag);

        const targetVip = Math.random() < 0.5 ? 11 : 12;
        logger.info(`${tag} 随机分配目标VIP=${targetVip}(真实充值门槛过大,直接锁定,不存在冲过头问题)`);

        const ok = lockVipSafely(adminToken, reg.userId, targetVip);
        check(ok, { [`${tag} 锁定VIP=${targetVip}应成功发起`]: (v) => v === true });

        const row = { group: 'highVip', account: reg.account, password: PASSWORD, userId: reg.userId, targetVip, createdAt: new Date().toISOString() };
        console.log(`##ACCT##${JSON.stringify(row)}`);
        results.push(row);
    }
    logger.info(`[highVip] 本组共处理${results.length}个账号，请把上面所有##ACCT##行追加到state/batchVipTransition3006.ndjson`);
}

function runVip5BaseDay1() {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    const results = [];
    for (let i = 0; i < 4; i++) {
        const tag = `[vip5Base-${i + 1}]`;
        const reg = registerOne(tag);
        if (!reg) continue;

        const ok = lockVipSafely(adminToken, reg.userId, 5);
        check(ok, { [`${tag} 锁定VIP=5应成功发起`]: (v) => v === true });

        // 2026-12-10实测：VIP锁定几乎立即生效(几分钟内)，不是"次日才生效"(项目既有假设已
        // 被推翻，向用户汇报)。短暂等待后直接确认+完成"今天的签到/补签"，不推迟到day2。
        logger.info(`${tag} 锁定VIP=5后等待30秒确认生效`);
        sleep(30);
        const vip = getUserVipInfo(reg.token);
        logger.info(`${tag} 当前VIP=${vip?.level}(期望5)`);
        check(vip, { [`${tag} VIP应已变为5`]: (v) => v?.level === 5 });

        runTodaySignOrResign(reg.token, adminToken, reg.userId, tag);
        maybeClaimPremium(reg.token, tag);

        const row = { group: 'vip5Base', account: reg.account, password: PASSWORD, userId: reg.userId, targetVip: 5, createdAt: new Date().toISOString() };
        console.log(`##ACCT##${JSON.stringify(row)}`);
        results.push(row);
    }
    logger.info(`[vip5Base] 本组共处理${results.length}个账号(今晚锁定VIP5并完成今天的签到/补签，不再推迟到day2)，请把上面所有##ACCT##行追加到state/batchVipTransition3006.ndjson`);
}

/**
 * lowVip/highVip组day2：2026-12-11实测确认100027/100028已生效，对应老活动做真实的
 * 充值+随机领取(不再是"探测性查询"，之前设想的"明天实测后补充"现在就是这一步)。
 *
 * 2026-12-11关键修正：`GetActivityInformationList`返回数组里，"每日签到"这张卡片固定
 * `id=28`，真实的`activityId`/`rewardDetail`(含dayIndex/rechargeAmount门槛/rewardType/
 * rewardAmount/当前已充值)嵌套在`tipsDetail`里，不是顶层`activityId`字段——之前`find`
 * 逻辑按顶层字段匹配，永远匹配不上，是个死代码，已修正为从`tipsDetail`取。
 *
 * "领取需要随机一点"(用户2026-12-10晚要求)：充值到位、确认`status===1`可领后，70%概率
 * 调用ReceiveDailyCheckInReward领取，30%概率故意不领(模拟真实用户达标了也没点)。
 */
function runTransitionDay2(expectedActivityId, label) {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    if (savedAccounts.length === 0) {
        logger.error(`[${label}Day2] state/batchVipTransition3006.ndjson里没有找到group=${GROUP}的账号，day1是否已手动落盘？`);
        return;
    }
    for (const acc of savedAccounts) {
        const tag = `[${label}-${acc.userId}]`;
        const token = loginByPasswordRetry(acc.account, acc.password);
        if (!token) { logger.error(`${tag} 登录失败`); continue; }

        let vip = getUserVipInfo(token);
        logger.info(`${tag} 当前VIP=${vip?.level}(期望${acc.targetVip})`);
        if ((vip?.level || 0) < acc.targetVip) {
            logger.warn(`${tag} VIP未达到目标值(day1可能未确认生效)，重新尝试升级`);
            const result = ensureVipLevel({
                userToken: token, adminToken, userId: acc.userId, tenantId: TENANT_ID,
                targetVipLevel: acc.targetVip, pinBelowLevel: acc.targetVip + 1, forceTenant: false
            });
            logger.info(`${tag} 重新升级结果: success=${result?.success}, finalLevel=${result?.finalLevel}`);
            sleep(60);
            vip = getUserVipInfo(token);
            logger.info(`${tag} 重新确认VIP=${vip?.level}`);
            check(vip, { [`${tag} VIP应达到${acc.targetVip}`]: (v) => (v?.level || 0) >= acc.targetVip });
        }

        const infoList = getActivityInformationList(token);
        const signinCard = Array.isArray(infoList) ? infoList.find((a) => a.id === 28) : null;
        const detail = signinCard?.tipsDetail;
        logger.info(`${tag} 每日签到卡片: activityId=${detail?.activityId}, activityName=${detail?.activityName}, dayIndex=${detail?.rewardDetail?.dayIndex}, 门槛=${detail?.rewardDetail?.rechargeAmount}, 今日已充值=${detail?.rechargeAmount}, status=${detail?.rewardDetail?.status}`);
        check(detail, { [`${tag} 应命中${expectedActivityId}`]: (d) => d?.activityId === expectedActivityId });

        if (!detail || detail.rewardDetail?.status !== 1) {
            logger.warn(`${tag} 今天没有可领取的档位(status=${detail?.rewardDetail?.status})，跳过充值/领取`);
            continue;
        }

        // 2026-12-11实测教训：直接传门槛金额(200)会导致前台充值因"金额不达标"(多数渠道
        // 最低门槛是1000)全部失败，退到manualRecharge.js的后台兜底——该函数第80-89行有个
        // 真实bug：响应不含msgCode/code字段时无条件判定成功("可能是data对象")，导致假成功
        // 不落库(已向用户汇报，未改动这个被多处复用的公共文件)。改传≥1500确保走前台真实成功。
        const threshold = detail.rewardDetail.rechargeAmount;
        const rechargeAmount = Math.max(threshold, 1500);
        const rechargeResult = hybridRecharge({
            userToken: token, adminToken, userId: acc.userId, amount: rechargeAmount,
            frontendFirst: true, remark: 'freeWeeklySuite-老活动day2', forceTenant: false
        });
        logger.info(`${tag} 充值${rechargeAmount}结果: success=${rechargeResult?.success}, method=${rechargeResult?.method}`);
        check(rechargeResult, { [`${tag} 充值${rechargeAmount}应成功`]: (r) => r?.success === true });
        sleep(10);

        // 不只信success标志(后台兜底有假成功风险)，用真实流水核实这笔充值是否真的落库
        const financialAfter = getUserFinancialList(token);
        const landedRecord = (financialAfter || []).find((r) => r.type === 'Recharge' && r.amount >= rechargeAmount - 1);
        logger.info(`${tag} 流水核实: 是否找到对应Recharge记录=${!!landedRecord}`);
        check(landedRecord, { [`${tag} 充值应真实落库(不是假成功)`]: (r) => !!r });
        if (!landedRecord) {
            logger.error(`${tag} 充值疑似假成功未落库，不尝试领取`);
            continue;
        }

        // 2026-12-11实测：即使充值已真实落库，todayRecharge进度条反映到这张卡片上仍有延迟
        // (项目既有经验："todayRecharge识别延迟比VIP短，但同样不是瞬时的")——轮询确认，
        // 不要一次性sleep后就断言失败。最多等3轮(每轮30秒，累计90秒)。
        let refreshed = null;
        for (let poll = 1; poll <= 3; poll++) {
            sleep(30);
            const infoListAfter = getActivityInformationList(token);
            const cardAfter = Array.isArray(infoListAfter) ? infoListAfter.find((a) => a.id === 28) : null;
            refreshed = cardAfter?.tipsDetail;
            logger.info(`${tag} 第${poll}轮(${poll * 30}秒)确认: 今日已充值=${refreshed?.rechargeAmount}, status=${refreshed?.rewardDetail?.status}`);
            if (refreshed?.rewardDetail?.status === 1) break;
        }
        if (refreshed?.rewardDetail?.status !== 1) {
            logger.warn(`${tag} 等待90秒后status仍不是1(当前${refreshed?.rewardDetail?.status})，跳过领取，留给后续人工核实`);
            continue;
        }

        const willClaim = Math.random() < 0.7;
        if (!willClaim) {
            logger.info(`${tag} 本次随机决定不领取(模拟真实用户达标也不点领取)`);
            continue;
        }
        // 2026-12-11教训：detail.rewardDetail.rewardType是活动配置的"奖励展示形态"
        // 标记(0=现金/1=商品)，不是接口参数——接口固定传0才能成功，见
        // legacyAndBasicFlowVerify3006.js同一天的修复记录(TESTCASES.md 10.11.13节)。
        const receiveResult = receiveDailyCheckInReward(token, detail.activityId, 0);
        logger.info(`${tag} 领取结果: ${JSON.stringify(receiveResult)}`);
        check(receiveResult, { [`${tag} 领取应成功`]: (r) => r?.success === true || r?.msgCode === 0 });

        const records = getDailyCheckInUserList(adminToken, acc.userId);
        logger.info(`${tag} 后台记录表: ${JSON.stringify(records?.list)}`);
    }
}

/**
 * lowVip/highVip组day3：VIP继续变化(lowVip升到5/highVip降到10)，核对是否路由切换到
 * 100029/100030。
 *
 * 2026-12-12重要澄清(TESTCASES.md 10.11.1节既有规则)：100027/100028是`activityType=2`
 * (充值-自定义周期不连续)，100029/100030是`activityType=3`(免费+充值-按自然周)——这是
 * **跨activityType**的切换，不是`vipSegmentInheritanceVerify3006.js`验证的"同类型内仅
 * VIP段不同"那种场景。按10.10节已确认的既有规则"跨类型(新类型↔老类型)切换丢失进度不用
 * 管"，**这条路径本来就不应该期望"继承"**——核心验证目标是"路由是否正确切换"+"确认新
 * 活动是干净开始(不会错误带入老活动的进度)"，不是"是否继承"。脚本名字/注释历史上一度
 * 把这条路径也描述成"验证继承"，是对需求理解的过度延伸，这里纠正为正确的断言方向。
 */
function runLowHighVipDay3(targetVip, targetActivityId, oldActivityId, label) {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    if (savedAccounts.length === 0) {
        logger.error(`[${label}Day3] state/batchVipTransition3006.ndjson里没有找到group=${GROUP}的账号`);
        return;
    }

    // 阶段1：批量发起VIP变更(lowVip走真实充值升级/highVip走锁定降级)，不在这里逐个等待
    const tokens = {};
    for (const acc of savedAccounts) {
        const tag = `[${label}-${acc.userId}]`;
        const token = loginByPasswordRetry(acc.account, acc.password);
        if (!token) { logger.error(`${tag} 登录失败`); continue; }
        tokens[acc.userId] = token;

        const vip = getUserVipInfo(token);
        logger.info(`${tag} 当前VIP=${vip?.level}(目标${targetVip})`);
        if (vip?.level === targetVip) { logger.info(`${tag} VIP已经是${targetVip}，跳过变更`); continue; }

        if (targetVip > (vip?.level || 0)) {
            // lowVip：升级，走真实充值+打码量(ensureVipLevel会查真实配置)。2026-12-03既有
            // 经验："VIP升级大约要等5分钟系统才会处理"——这里只发起，不在循环内等待。
            // 2026-12-12教训(这次实跑真实踩坑)：漏传pinBelowLevel，导致4个账号充值/打码量
            // 冲过头直接到VIP6(不是目标5)，这正是脚本文件头部注释反复强调的"必须精确把控
            // VIP不能冲过头"那个坑——day1/day2调用ensureVipLevel时都有传pinBelowLevel，这里
            // 漏了。必须传pinBelowLevel:targetVip+1，把充值/打码量卡在刚好够targetVip、但
            // 不到下一级门槛的安全区间内。
            const result = ensureVipLevel({
                userToken: token, adminToken, userId: acc.userId, tenantId: TENANT_ID,
                targetVipLevel: targetVip, pinBelowLevel: targetVip + 1, forceTenant: false
            });
            logger.info(`${tag} 已发起升级到VIP${targetVip}: success=${result?.success}`);
        } else {
            // highVip：降级，门槛过大，走锁定(2026-12-11确认"VIP锁定几乎立即生效"，不用等次日)。
            // 已处于锁定状态(day1锁的11/12)不能直接再锁一次，必须先解锁再重锁，用lockVipSafely封装。
            const ok = lockVipSafely(adminToken, acc.userId, targetVip);
            logger.info(`${tag} 已发起锁定到VIP${targetVip}: ${ok}`);
        }
    }

    // 阶段2：统一等待——lowVip真实升级用户之前经验要等5-10分钟，highVip锁定本身几乎立即生效，
    // 但为了跟lowVip统一批次处理，一起等够，不按组拆分(避免"每个账号各自等"拖垮总耗时)。
    logger.info(`[${label}Day3] 统一等待300秒，让VIP变更生效(lowVip真实升级需要时间，highVip锁定应该已经生效)`);
    sleep(300);

    // 阶段3：批量确认+核对
    for (const acc of savedAccounts) {
        const tag = `[${label}-${acc.userId}]`;
        const token = tokens[acc.userId];
        if (!token) continue;

        let vip = getUserVipInfo(token);
        if (vip?.level !== targetVip) {
            logger.warn(`${tag} 等待300秒后VIP仍未变为${targetVip}(当前${vip?.level})，再等300秒重试一次`);
            sleep(300);
            vip = getUserVipInfo(token);
        }
        logger.info(`${tag} 最终VIP=${vip?.level}(目标${targetVip})`);
        check(vip, { [`${tag} VIP应变为${targetVip}`]: (v) => v?.level === targetVip });
        if (vip?.level !== targetVip) { logger.error(`${tag} VIP未能变化，跳过后续路由验证`); continue; }

        const data = getWeeklyCheckInData(token);
        logger.info(`${tag} GetWeeklyCheckInData: ${msgOf(data)}, activityId=${data?.data?.activityId}(预期${targetActivityId})`);
        check(data, { [`${tag} 应路由到新活动${targetActivityId}`]: (d) => d.success === true && d?.data?.activityId === targetActivityId });

        const signedDays = (data?.data?.days || []).filter((d) => d.isOnTimeSign === true || d.status === 2 || d.status === 3);
        logger.info(`${tag} ⭐核心观察⭐ 新活动${targetActivityId}里已签天数=${JSON.stringify(signedDays.map((d) => d.dayIndex))}(预期应为空——跨activityType切换不继承，这是正确行为不是bug)`);
        check(signedDays, { [`${tag} 跨类型切换后新活动应是干净开始(不继承老活动${oldActivityId}的签到进度，符合10.10节既有规则)`]: (d) => d.length === 0 });

        const oldRecords = getDailyCheckInUserList(adminToken, acc.userId);
        const oldActivityRecords = (oldRecords?.list || []).filter((r) => r.activityId === oldActivityId);
        logger.info(`${tag} 老活动${oldActivityId}历史记录共${oldActivityRecords.length}条(确认历史记录本身没有丢失，只是没被带到新活动)`);
    }
}

/** vip5Base组day2：VIP应仍是5，正常签到"今天"(day1已经签过那一天了，这是第二次) */
function runVip5BaseDay2() {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    if (savedAccounts.length === 0) {
        logger.error('[vip5BaseDay2] state/batchVipTransition3006.ndjson里没有找到group=vip5Base的账号');
        return;
    }
    for (const acc of savedAccounts) {
        const tag = `[vip5Base-${acc.userId}]`;
        const token = loginByPasswordRetry(acc.account, acc.password);
        if (!token) { logger.error(`${tag} 登录失败`); continue; }

        const vip = getUserVipInfo(token);
        logger.info(`${tag} 当前VIP=${vip?.level}(期望5)`);
        check(vip, { [`${tag} VIP应仍为5`]: (v) => v?.level === 5 });

        const data = getWeeklyCheckInData(token);
        logger.info(`${tag} GetWeeklyCheckInData: ${msgOf(data)}, todayIndex=${data?.data?.todayIndex}`);

        const sign = weeklyCheckIn(token);
        logger.info(`${tag} WeeklyCheckIn(今天): ${msgOf(sign)}`);
        check(sign, { [`${tag} 今日签到应成功`]: (r) => r.success === true });

        maybeClaimPremium(token, tag);
    }
}

/**
 * vip5Base组day3：随机(50/50)决定正常签到"今天"，或故意跳过后立即补签。
 * 2026-12-10修正：dayIndex代表"自然周第几天(周一=1)"，不是"账号累计签到次数"——之前这里
 * 写死传2是错的，补签的是"今天"，必须用GetWeeklyCheckInData.todayIndex动态取。
 */
function runVip5BaseDay3() {
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) return;
    if (savedAccounts.length === 0) {
        logger.error('[vip5BaseDay3] state/batchVipTransition3006.ndjson里没有找到group=vip5Base的账号');
        return;
    }
    for (const acc of savedAccounts) {
        const tag = `[vip5Base-${acc.userId}]`;
        const token = loginByPasswordRetry(acc.account, acc.password);
        if (!token) { logger.error(`${tag} 登录失败`); continue; }

        const willSkipThenResign = Math.random() < 0.5;
        logger.info(`${tag} 本次随机决定: ${willSkipThenResign ? '故意跳过今天，随后立即补签' : '正常签到今天'}`);

        if (!willSkipThenResign) {
            const sign = weeklyCheckIn(token);
            logger.info(`${tag} 正常签到: ${msgOf(sign)}`);
            check(sign, { [`${tag} 正常签到应成功`]: (r) => r.success === true });
        } else {
            logger.info(`${tag} 故意不调WeeklyCheckIn，模拟漏签`);
            const condMet = satisfyResignCondition(token, adminToken, acc.userId, 300, 500);
            check(condMet, { [`${tag} 补签条件(充值300+有效投注500)应满足`]: (c) => c.success === true });
            const data = getWeeklyCheckInData(token);
            const todayIndex = data?.data?.todayIndex;
            if (!todayIndex) {
                logger.error(`${tag} 拿不到todayIndex(GetWeeklyCheckInData: ${msgOf(data)})，无法补签`);
                continue;
            }
            const resign = weeklyReSign(token, todayIndex);
            logger.info(`${tag} 补签今天(todayIndex=${todayIndex}): ${msgOf(resign)}`);
            check(resign, { [`${tag} 补签应成功`]: (r) => r.success === true });
        }

        maybeClaimPremium(token, tag);
    }
}

export default function () {
    if (__ENV.TENANT_ID !== TENANT_ID) {
        logger.error('[BatchVipTransition] 必须 -e TENANT_ID=3006 运行');
        return;
    }

    if (STAGE === 'day1') {
        group(`[${GROUP}] Day1: 批量注册+把VIP精确控制到目标段位(不冲过头)`, () => {
            if (GROUP === 'lowVip') runLowVipDay1();
            else if (GROUP === 'highVip') runHighVipDay1();
            else if (GROUP === 'vip5Base') runVip5BaseDay1();
            else logger.error(`[BatchVipTransition] 未知GROUP=${GROUP}`);
        });
        return;
    }

    if (STAGE === 'day2') {
        if (GROUP === 'lowVip') runTransitionDay2(ACTIVITY_100027, 'LowVip');
        else if (GROUP === 'highVip') runTransitionDay2(ACTIVITY_100028, 'HighVip');
        else if (GROUP === 'vip5Base') runVip5BaseDay2();
        else logger.error(`[BatchVipTransition] 未知GROUP=${GROUP}`);
        return;
    }

    if (STAGE === 'day3') {
        if (GROUP === 'vip5Base') runVip5BaseDay3();
        else if (GROUP === 'lowVip') runLowHighVipDay3(5, ACTIVITY_100029, ACTIVITY_100027, 'LowVip');
        else if (GROUP === 'highVip') runLowHighVipDay3(10, ACTIVITY_100030, ACTIVITY_100028, 'HighVip');
        else logger.error(`[BatchVipTransition] 未知GROUP=${GROUP}`);
        return;
    }

    logger.error(`[BatchVipTransition] STAGE=${STAGE}暂未实现`);
}
