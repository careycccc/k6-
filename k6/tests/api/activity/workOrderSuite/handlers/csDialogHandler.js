/**
 * workOrderSuite/handlers/csDialogHandler.js
 * 一对一客服工单：多轮对话处理器
 *
 * 流程（70% 双客服 / 30% 单客服）：
 *
 * 双客服模式（70%）：
 *   1. 客服A 锁定 → 回复 1~2 轮 → 解锁
 *   2. 会员 回复 1 条
 *   3. 客服B 锁定 → 回复 1~2 轮 → 解锁
 *   4. 会员 回复 1 条
 *   5. 随机客服 锁定 → 关闭
 *
 * 单客服模式（30%）：
 *   1. 随机选一个客服
 *   2. 锁定 → 交叉回复 2~4 轮（客服回1条→会员回1条）→ 关闭
 */

import { check, sleep } from 'k6';
import { logger } from '../../../../../libs/utils/logger.js';
import { signAndPost } from '../lib/submitHelper.js';
import { maybeUpload } from '../lib/upload.js';
import { lockOrder, unlockOrder } from '../lib/pendingHelper.js';
import { buildKefuPrefix, buildLongUserId } from '../lib/userIdHelper.js';
import { PERF_METRICS, ERROR_COUNTERS } from '../../../../../libs/monitor/perfMetrics.js';
import { randInt } from '../../../../../libs/common/index.js';

const TAG = 'CsDialog';

// ============================================================
// 带重试的锁定（限流时退避重试）
// ============================================================
function lockOrderWithRetry(workOrderId, token, tag, maxRetries = 3, forceTenant = false) {
    for (let i = 0; i < maxRetries; i++) {
        if (lockOrder(workOrderId, token, forceTenant)) return true;
        const waitSec = (i + 1) * 2; // 2s, 4s, 6s
        logger.warn(`[${tag}] 锁定失败，${waitSec}s 后重试 (${i + 1}/${maxRetries})...`);
        sleep(waitSec);
    }
    return false;
}


// 随机抖动：错开多线程并发请求（1~3s）
function jitter() { sleep(1 + Math.random() * 2); }

// ============================================================
// 客服回复（后台）- 含限流重试
// ============================================================
function adminReply(workOrderId, remark, token, env, tag, forceTenant = false) {
    const { attachmentName, attachmentPath } = maybeUpload('admin', token, env, forceTenant);
    const payload = { workOrderId, state: 2, remark };
    if (attachmentName) {
        payload.attachmentName = attachmentName;
        payload.attachmentPath = attachmentPath;
    }
    let res = signAndPost(payload, '/api/WorkOrder/Submit', false, token, tag, {
        trendObj: PERF_METRICS.WORK_ORDER_REPLY,
        errorCounter: ERROR_COUNTERS.WORK_ORDER_PROCESS_FAIL,
    }, forceTenant);
    if (res && res.msgCode === 13) {
        logger.warn(`[${tag}] 客服回复限流，2s 后重试...`);
        sleep(2);
        res = signAndPost(payload, '/api/WorkOrder/Submit', false, token, tag, {
            trendObj: PERF_METRICS.WORK_ORDER_REPLY,
            errorCounter: ERROR_COUNTERS.WORK_ORDER_PROCESS_FAIL,
        }, forceTenant);
    }
    const ok = res && (res.code === 0 || res.msgCode === 0);
    check(res, { [`[${tag}] 客服回复应成功`]: () => ok });
    if (ok) {
        logger.info(`[${tag}] ✅ 客服回复: ${remark}${attachmentName ? ' [含图]' : ''}`);
    } else {
        logger.error(`[${tag}] ❌ 客服回复失败: ${remark} → ${JSON.stringify(res)}`);
    }
}

// ============================================================
// 会员回复（前台）- 含限流重试
// ============================================================
function memberReply(workOrderId, longUserId, content, env, tag) {
    const { attachmentName, attachmentPath } = maybeUpload('frontend', null, env);
    const payload = { orderId: workOrderId, userId: Number(longUserId), commentContent: content };
    if (attachmentName) {
        payload.attachmentName = attachmentName;
        payload.attachmentPath = attachmentPath;
    }
    let res = signAndPost(payload, '/api/WorkOrder/SubmitComment', true, '', tag);
    if (res && res.msgCode === 13) {
        logger.warn(`[${tag}] 会员回复限流，2s 后重试...`);
        sleep(2);
        res = signAndPost(payload, '/api/WorkOrder/SubmitComment', true, '', tag);
    }
    const ok = res && (res.code === 0 || res.msgCode === 0);
    check(res, { [`[${tag}] 会员回复应成功`]: () => ok });
    if (ok) {
        logger.info(`[${tag}] ✅ 会员回复: ${content}${attachmentName ? ' [含图]' : ''}`);
    } else {
        logger.error(`[${tag}] ❌ 会员回复失败: ${content} → ${JSON.stringify(res)}`);
    }
}

// ============================================================
// 客服关闭工单
// ============================================================
function adminCloseOrder(workOrderId, kefuPrefix, token, env, tag, forceTenant = false) {
    const remark = `${kefuPrefix}:over`;
    const { attachmentName, attachmentPath } = maybeUpload('admin', token, env, forceTenant);
    const payload = { workOrderId, state: 4, remark };
    if (attachmentName) {
        payload.attachmentName = attachmentName;
        payload.attachmentPath = attachmentPath;
    }
    const res = signAndPost(payload, '/api/WorkOrder/Submit', false, token, tag, {
        trendObj: PERF_METRICS.WORK_ORDER_APPROVE,
        errorCounter: ERROR_COUNTERS.WORK_ORDER_APPROVE_FAIL,
    }, forceTenant);
    const ok = res && (res.code === 0 || res.msgCode === 0);
    check(res, { [`[${tag}] 工单关闭应成功`]: () => ok });
    if (ok) {
        logger.info(`[${tag}] ✅ 工单关闭成功 (${kefuPrefix})${attachmentName ? ' [含图]' : ''}`);
    } else {
        logger.error(`[${tag}] ❌ 工单关闭失败 → ${JSON.stringify(res)}`);
    }
}

// ============================================================
// 主处理器
// ============================================================

/**
 * @param {object}  order
 * @param {string}  adminToken
 * @param {string}  tenantId
 * @param {object}  env
 * @param {boolean} isMainAdmin
 * @param {string}  [workOrderRoleToken] - 客服B token
 * @param {string}  [workOrderRoleName]  - 客服B 账号名（WorkOrderRole，用于 remark 前缀）
 * @param {boolean} [forceTenant=false]  - adminToken（客服A）是商户自己登录拿到的（非集团token）
 *   时传 true，否则集团模式下会被自动路由去集团域名，token/域名错配报 "Account type does not
 *   match the admin site"（2026-11-07 实测踩坑，见 libs/http/groupRouting.js 顶部注释）
 * @param {boolean} [roleForceTenant=forceTenant] - workOrderRoleToken（客服B）对应的路由口径。
 *   2026-11-23修复：客服A 和客服B 可能分别是"商户账号"和"集团账号"（取决于 setup() 里
 *   groupCovered 判断：groupCovered=true 时客服B 走 groupAdminLogin 拿的是真正的集团账号，
 *   应传 false；groupCovered=false 时客服B 是商户自己的 WorkOrderRole 账号，应传 true）——
 *   二者的 forceTenant 不能共用同一个值，否则其中一个必然 token/域名错配（实测：锁定成功率
 *   在两者间交替出现，正是这个问题的现象）。没传时默认等于 forceTenant，仅作为
 *   workOrderRoleToken 为空、fallback 到 adminToken 时的安全默认。
 */
export function csDialogHandler(order, adminToken, tenantId, env, isMainAdmin = true, workOrderRoleToken = null, workOrderRoleName = null, forceTenant = false, roleForceTenant = forceTenant) {
    const workOrderId = order.id;

    const shortUserId = order.userId;
    if (!shortUserId) {
        logger.error(`[${TAG}] 工单 ${workOrderId} 缺少 userId，跳过`);
        return;
    }
    const longUserId = buildLongUserId(tenantId, shortUserId);

    // 客服A / 客服B 的前缀和 token
    const prefixA = buildKefuPrefix(tenantId, true);   // systemkefu3004
    const tokenA  = adminToken;
    const forceTenantA = forceTenant;

    // 如果没有第二客服 token，fallback 到客服A（forceTenant 口径也一并 fallback 回 A 的）
    // prefixB 优先用 workOrderRoleName，没有则用 WorkOrderRole 格式兜底
    const prefixB = workOrderRoleToken
        ? (workOrderRoleName || `carey${tenantId}_001`)
        : prefixA;
    const tokenB  = workOrderRoleToken || adminToken;
    const forceTenantB = workOrderRoleToken ? roleForceTenant : forceTenant;

    logger.info(`\n[${TAG}] ==== 开始处理一对一客服工单 ${workOrderId} ====`);
    logger.info(`[${TAG}] 客服A: ${prefixA} | 客服B: ${prefixB} | userId: ${shortUserId} → ${longUserId}`);

    // state=2 处理中工单：先解锁再重新锁定，确保当前流程持有锁
    if (order.state === 2) {
        logger.info(`[${TAG}] 工单处于处理中状态，先解锁再重新接管`);
        unlockOrder(workOrderId, tokenA, forceTenantA);
        sleep(1);
    }

    // 30% 概率走单客服模式
    const singleMode = Math.random() < 0.3 || !workOrderRoleToken;

    if (singleMode) {
        // ---- 单客服模式 ----
        const useA   = Math.random() < 0.5;
        const token  = useA ? tokenA : tokenB;
        const prefix = useA ? prefixA : prefixB;
        const activeForceTenant = useA ? forceTenantA : forceTenantB;

        logger.info(`[${TAG}] 单客服模式 → ${prefix}`);
        jitter(); // 错开并发

        if (!lockOrderWithRetry(workOrderId, token, TAG, 3, activeForceTenant)) {
            logger.error(`[${TAG}] 锁定失败，跳过`);
            return;
        }
        sleep(2);

        const rounds = randInt(2, 4);
        for (let r = 1; r <= rounds; r++) {
            adminReply(workOrderId, `${prefix}:${r}`, token, env, TAG, activeForceTenant);
            sleep(2 + Math.random() * 2); // 2~4s
            memberReply(workOrderId, longUserId, `user:${r}`, env, TAG);
            sleep(2 + Math.random() * 2);
        }

        adminCloseOrder(workOrderId, prefix, token, env, TAG, activeForceTenant);

    } else {
        // ---- 双客服模式 ----
        logger.info(`[${TAG}] 双客服模式 → ${prefixA} + ${prefixB}`);
        jitter(); // 错开并发

        let seq = 1;

        // Step 1: 客服A 锁定 → 回复 1~2 条 → 解锁
        if (!lockOrderWithRetry(workOrderId, tokenA, TAG, 3, forceTenantA)) {
            logger.error(`[${TAG}] 客服A 锁定失败，降级单客服B`);
            jitter();
            if (lockOrderWithRetry(workOrderId, tokenB, TAG, 3, forceTenantB)) {
                adminReply(workOrderId, `${prefixB}:1`, tokenB, env, TAG, forceTenantB);
                sleep(2);
                memberReply(workOrderId, longUserId, 'user:1', env, TAG);
                sleep(2);
                adminCloseOrder(workOrderId, prefixB, tokenB, env, TAG, forceTenantB);
            }
            return;
        }
        sleep(2);

        const aRounds = randInt(1, 2);
        for (let r = 0; r < aRounds; r++) {
            adminReply(workOrderId, `${prefixA}:${seq}`, tokenA, env, TAG, forceTenantA);
            seq++;
            sleep(2 + Math.random() * 2);
        }
        unlockOrder(workOrderId, tokenA, forceTenantA);
        sleep(2);

        // Step 2: 会员回复
        memberReply(workOrderId, longUserId, `user:1`, env, TAG);
        sleep(2 + Math.random() * 2);

        // Step 3: 客服B 锁定 → 回复 1~2 条 → 解锁
        jitter();
        if (!lockOrderWithRetry(workOrderId, tokenB, TAG, 3, forceTenantB)) {
            logger.warn(`[${TAG}] 客服B 锁定失败，客服A 直接关闭`);
            jitter();
            if (lockOrderWithRetry(workOrderId, tokenA, TAG, 3, forceTenantA)) {
                adminCloseOrder(workOrderId, prefixA, tokenA, env, TAG, forceTenantA);
            }
            return;
        }
        sleep(2);

        const bRounds = randInt(1, 2);
        for (let r = 0; r < bRounds; r++) {
            adminReply(workOrderId, `${prefixB}:${seq}`, tokenB, env, TAG, forceTenantB);
            seq++;
            sleep(2 + Math.random() * 2);
        }
        unlockOrder(workOrderId, tokenB, forceTenantB);
        sleep(2);

        // Step 4: 会员再回复
        memberReply(workOrderId, longUserId, `user:2`, env, TAG);
        sleep(2 + Math.random() * 2);

        // Step 5: 随机客服关闭
        const closeWithA  = Math.random() < 0.5;
        const closeToken  = closeWithA ? tokenA : tokenB;
        const closePrefix = closeWithA ? prefixA : prefixB;
        const closeForceTenant = closeWithA ? forceTenantA : forceTenantB;

        logger.info(`[${TAG}] 随机关闭客服: ${closePrefix}`);
        jitter();
        if (lockOrderWithRetry(workOrderId, closeToken, TAG, 3, closeForceTenant)) {
            adminCloseOrder(workOrderId, closePrefix, closeToken, env, TAG, closeForceTenant);
        } else {
            const fallbackToken  = closeWithA ? tokenB : tokenA;
            const fallbackPrefix = closeWithA ? prefixB : prefixA;
            const fallbackForceTenant = closeWithA ? forceTenantB : forceTenantA;
            jitter();
            if (lockOrderWithRetry(workOrderId, fallbackToken, TAG, 3, fallbackForceTenant)) {
                adminCloseOrder(workOrderId, fallbackPrefix, fallbackToken, env, TAG, fallbackForceTenant);
            } else {
                logger.error(`[${TAG}] 两个客服都无法锁定，工单 ${workOrderId} 未关闭`);
            }
        }
    }

    logger.info(`[${TAG}] ==== 工单 ${workOrderId} 处理完毕 ====`);
    sleep(2);
}
