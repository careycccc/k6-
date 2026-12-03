/**
 * freeWeeklySuite —— 3003商户(activityId=100019)"关闭生效时间点"验证脚本（SW-G16~G19）。
 *
 * 和3006/3007两个脚本不同：3003这组用例天然依赖真实日历时间推进（Q10已确认的两套生效
 * 时间——老会员要等下周一才真正停止，新注册账号立即被拦），不是Day1单天能跑完的，必须
 * 按 TESTCASES.md 六-6.4的分天计划，在对应的那一天用对应的STAGE值运行本脚本：
 *
 *   -e STAGE=day1（今天，活动开启当天/周四，默认值）：基线——活动"进行中"，老会员正常签到一次
 *   -e STAGE=day2（次日/周五）：①关闭活动(state 1->0) ②老会员当天立即签到(SW-G16，预期仍成功)
 *                              ③新注册账号尝试参与(SW-G19，预期无法参与)
 *   -e STAGE=day3（周六）：关闭次日，老会员再次签到(SW-G17，预期仍成功——不是"次日生效")
 *   -e STAGE=day5（下周一）：新一周开始，老会员签到(SW-G18，预期已失败——"下周一才真正停止"
 *                          这个产品预期在此验证)，并核对上周记录是否完整保留
 *
 * 前提：已跑过 `k6 run -e TENANT_ID=3003 seedAccounts.js`，state/accounts_3003.ndjson
 * 里存在 role=closeTimingOldMember 的 success:true 记录。
 *
 * I04(VIP范围重叠应拒绝)已经在createFreeWeekly3003.js创建阶段用真实活动撞过并验证通过
 * （msgCode=6105），本脚本不重复验证。
 *
 * 运行示例：
 *   k6 run -e TENANT_ID=3003 -e STAGE=day1 freeWeeklySigninVerify3003.js
 *   k6 run -e TENANT_ID=3003 -e STAGE=day2 freeWeeklySigninVerify3003.js   （次日跑）
 *   k6 run -e TENANT_ID=3003 -e STAGE=day3 freeWeeklySigninVerify3003.js   （第三天跑）
 *   k6 run -e TENANT_ID=3003 -e STAGE=day5 freeWeeklySigninVerify3003.js   （下周一跑）
 */

import { group, check } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { loginByPasswordRetry } from '../../../common/auth.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import {
    getWeeklyCheckInData,
    weeklyCheckIn,
    getDailyCheckInUserList,
    runDailyRoutine
} from './freeWeeklySigninApi.js';
import { getGapActivityConfig } from './freeWeeklySigninConfig.js';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';

export const options = {
    scenarios: {
        verify: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' }
    }
};

const TENANT_ID = '3003';
const CFG = getGapActivityConfig(TENANT_ID);
const STAGE = __ENV.STAGE || 'day1';

/** 关闭后，老会员签到若失败，用这个关键词区分"今日已签"(正常)和"活动真的停了"(本用例要捕获的变化) */
const ACTIVITY_STOPPED_PATTERN = /not exist|not found|closed|activity.*(end|stop)|未开始|已关闭|不存在/i;

let accounts = [];
try {
    accounts = open('./state/accounts_3003.ndjson')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
} catch (error) {
    logger.error(`[Verify3003] 读取state/accounts_3003.ndjson失败: ${error.message}——请先跑 k6 run -e TENANT_ID=3003 seedAccounts.js`);
}

function getAccount(role) {
    const found = accounts.find((a) => a.role === role && a.success);
    if (!found) {
        logger.error(`[Verify3003] 角色${role}在accounts_3003.ndjson里找不到成功记录，跳过相关用例`);
    }
    return found;
}

function freshToken(account) {
    const token = loginByPasswordRetry(account.account, account.password);
    if (!token) {
        logger.error(`[Verify3003] ${account.role}(${account.account})重登失败`);
    }
    return token;
}

function verifyRecordTable(adminToken, account, label) {
    const result = getDailyCheckInUserList(adminToken, account.userId);
    if (!result) {
        logger.warn(`[${label}] 查GetDailyCheckInUserList失败，无法核对后台记录表`);
        return;
    }
    const list = result.list || [];
    logger.info(`[${label}] 后台记录表核对: userId=${account.userId} 共${list.length}条记录`);
    for (const r of list.slice(0, 10)) {
        logger.info(
            `[${label}]   orderNo=${r.orderNo} rewardSource=${r.rewardSource} dayIndex=${r.dayIndex} ` +
            `receiveAmount=${r.receiveAmount} resignBy=${r.resignBy} checkInDate=${r.checkInDate}`
        );
    }
    const byDate = {};
    for (const r of list) {
        (byDate[r.checkInDate] = byDate[r.checkInDate] || new Set()).add(r.activityId);
    }
    for (const [date, activityIds] of Object.entries(byDate)) {
        if (activityIds.size > 1) {
            logger.warn(`[${label}] ⚠️ 脏数据检测点: ${date}这天同时命中了${activityIds.size}个不同活动(activityId=${[...activityIds].join(',')})`);
        }
    }
    return list;
}

/** 关闭活动：state 1(进行中)->0(未开始)。老类型/新类型都用同一个接口(见createFreeWeekly3003.js的启用调用) */
function closeActivity(adminToken) {
    const resp = tenantRequest('/api/DailyCheckIn/UpdateDailyCheckInState', {
        id: CFG.ACTIVITY_ID, state: 0
    }, { token: adminToken, isDesk: false, tenantId: TENANT_ID });
    logger.info(`[CloseActivity] 关闭活动id=${CFG.ACTIVITY_ID}: msgCode=${resp.msgCode} msg=${resp.msg}`);
    return resp.msgCode === 0;
}

function queryActivityState(adminToken) {
    const resp = tenantRequest('/api/DailyCheckIn/GetDailyCheckInInfoById', { id: CFG.ACTIVITY_ID }, {
        token: adminToken, isDesk: false, tenantId: TENANT_ID
    });
    logger.info(`[QueryState] 活动id=${CFG.ACTIVITY_ID} 当前state=${resp.data?.state}(0=未开始/关闭 1=进行中)`);
    return resp.data?.state;
}

/**
 * 老会员尝试签到，用宽松断言区分"今日已签"(正常，和本用例无关)和"活动真的停用了"(本用例
 * 要捕获的核心变化)。只有当失败原因命中ACTIVITY_STOPPED_PATTERN时，才认为"活动已停用"。
 */
function attemptSignInAndClassify(token, label) {
    const result = weeklyCheckIn(token);
    const msg = String(result.msg || result.raw?.msg || '');
    const stoppedLooking = result.success === false && ACTIVITY_STOPPED_PATTERN.test(msg);
    logger.info(`[${label}] 签到结果: success=${result.success}, msgCode=${result.msgCode}, msg=${msg}, 判定"活动已停用"=${stoppedLooking}`);
    return { result, stoppedLooking };
}

export default function () {
    if (accounts.length === 0 && STAGE !== 'day2_newuser_only') {
        logger.error('[Verify3003] 没有可用账号数据，终止本轮验证');
        return;
    }

    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error('[Verify3003] 集团后台登录失败，终止');
        return;
    }

    logger.info(`[Verify3003] 当前STAGE=${STAGE}`);

    if (STAGE === 'day1') {
        group('Day1基线: 活动进行中，老会员正常签到（SW-G16~G18前置状态）', () => {
            const account = getAccount('closeTimingOldMember');
            if (!account) return;
            const token = freshToken(account);
            if (!token) return;

            const current = getWeeklyCheckInData(token);
            check(current, { 'Day1 查活动数据成功': (r) => r && r.success });
            if (current.success) {
                logger.info(`[Day1] activityId=${current.data?.activityId}, todayIndex=${current.data?.todayIndex}`);
            }

            const { result, stoppedLooking } = attemptSignInAndClassify(token, 'Day1基线');
            check({ stoppedLooking }, { 'Day1 活动开启中，不应该出现"活动停用"类失败': (r) => r.stoppedLooking === false });
            if (!result.success) {
                logger.info('[Day1] 签到失败但不是"活动停用"，大概率是"今日已签过"，属于正常重跑情况');
            }

            // 这条角色的核心定位是G16~G19的关闭时机测试，只补milestone(累计签到天数达标就领)，
            // 不强制额外充值触发premium——按计划"保持这个角色只做最基础操作的定位，不干扰
            // 关闭时机验证"。runDailyRoutine内部只会对已经真实存在的todayRecharge被动判断，
            // 不会主动充值，也不会影响上面已经做完的签到动作(今天已签过，内部会跳过重复签到)。
            runDailyRoutine(token, CFG.PREMIUM_CLAIM_RULE, 'Day1-closeTimingOldMember');

            verifyRecordTable(adminToken, account, 'Day1基线');
        });
    } else if (STAGE === 'day2') {
        group('SW-G16: 关闭活动当天，老会员应仍能正常签到（不立即生效）', () => {
            const account = getAccount('closeTimingOldMember');
            if (!account) return;

            const stateBefore = queryActivityState(adminToken);
            check(stateBefore, { 'SW-G16 关闭前活动应处于进行中(state=1)': (r) => r === 1 });

            const closed = closeActivity(adminToken);
            check(closed, { 'SW-G16 关闭活动id=100019调用应该成功': (r) => r === true });

            const stateAfter = queryActivityState(adminToken);
            check(stateAfter, { 'SW-G16 关闭后管理端状态应回到未开始(state=0)': (r) => r === 0 });

            const token = freshToken(account);
            if (!token) return;
            const { stoppedLooking } = attemptSignInAndClassify(token, 'SW-G16');
            check({ stoppedLooking }, {
                'SW-G16 关闭当天老会员签到不应该因"活动已停用"而失败(本周应不受影响，要到下周一才停止)': (r) => r.stoppedLooking === false
            });

            verifyRecordTable(adminToken, account, 'SW-G16');
        });

        group('SW-G19: 关闭之后才注册的新账号，应该立即无法参与该活动', () => {
            logger.info('[SW-G19] 注册一个"活动关闭之后"才存在的新账号...');
            const newAccount = registerPhoneAccount(TENANT_ID, 'qwer1234');
            if (!newAccount) {
                logger.error('[SW-G19] 新账号注册失败，无法验证新用户准入点，本组用例跳过');
                return;
            }
            logger.info(`[SW-G19] 新账号注册成功: ${newAccount.username}`);
            // 按项目约定打印##ACCT##标记，供以后如需追记进state/accounts_3003.ndjson时直接复用
            console.log(`##ACCT##${JSON.stringify({
                role: 'newUserAdmission',
                nameCn: '新用户准入测试账号',
                tenantId: TENANT_ID,
                account: newAccount.username,
                password: newAccount.password,
                userId: null,
                sourceActual: 'new',
                targetVipLevel: 0,
                success: true,
                note: 'SW-G19专用：关闭后才注册，验证新用户是否立即被拦截',
                createdAt: newAccount.createdAt
            })}`);

            const newToken = newAccount.token;
            const newData = getWeeklyCheckInData(newToken);
            const canSeeActivity = !!(newData.success && newData.data && newData.data.activityId);
            logger.info(`[SW-G19] 新账号查活动数据: success=${newData.success}, canSeeActivity=${canSeeActivity}, data=${JSON.stringify(newData.data)}`);

            if (canSeeActivity) {
                // 即使能查到活动数据(比如服务端按VIP段返回了配置)，签到动作本身也应该被拒绝
                const signResult = weeklyCheckIn(newToken);
                check(signResult, { 'SW-G19 关闭后新注册账号尝试签到应该失败': (r) => r.success === false });
                logger.info(`[SW-G19] 新账号签到结果: success=${signResult.success}, msg=${signResult.msg || signResult.raw?.msg}`);
            } else {
                check({ canSeeActivity }, { 'SW-G19 关闭后新注册账号应该看不到该活动(查不到activityId)': (r) => r.canSeeActivity === false });
            }
        });
    } else if (STAGE === 'day3') {
        group('SW-G17: 关闭次日，老会员应仍能正常签到（验证不是"次日生效"）', () => {
            const account = getAccount('closeTimingOldMember');
            if (!account) return;

            const stateNow = queryActivityState(adminToken);
            logger.info(`[SW-G17] 关闭次日，管理端当前state=${stateNow}(UI上应该已经是0，这只是展示状态，不代表会员端业务已停用)`);

            const token = freshToken(account);
            if (!token) return;
            const { stoppedLooking } = attemptSignInAndClassify(token, 'SW-G17');
            check({ stoppedLooking }, {
                'SW-G17 关闭次日老会员签到不应该因"活动已停用"而失败(本周应不受影响)': (r) => r.stoppedLooking === false
            });

            verifyRecordTable(adminToken, account, 'SW-G17');
        });
    } else if (STAGE === 'day5') {
        group('SW-G18: 下周一新一周开始，老会员应已无法签到；上周记录应完整保留', () => {
            const account = getAccount('closeTimingOldMember');
            if (!account) return;
            const token = freshToken(account);
            if (!token) return;

            const result = weeklyCheckIn(token);
            check(result, { 'SW-G18 下周一新一周，老会员应该已无法签到(活动在新一周真正停用生效)': (r) => r.success === false });
            logger.info(`[SW-G18] 下周一签到结果: success=${result.success}, msgCode=${result.msgCode}, msg=${result.msg || result.raw?.msg}`);

            const list = verifyRecordTable(adminToken, account, 'SW-G18-上周记录核对');
            if (list) {
                check(list, { 'SW-G18 上周(关闭前+关闭后到周日)的签到/领取记录应该完整保留，不因关闭被清空': (r) => r.length > 0 });
            }
        });
    } else {
        logger.error(`[Verify3003] 未知STAGE=${STAGE}，可选值: day1 / day2 / day3 / day5`);
    }

    logger.info(`[Verify3003] ========== 3003商户(100019) STAGE=${STAGE} 用例批执行完毕 ==========`);
}
