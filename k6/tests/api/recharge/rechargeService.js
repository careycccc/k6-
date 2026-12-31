/**
 * 充值服务 - 统一封装前台和后台充值逻辑
 * 提供混合充值策略：优先前台充值，失败则后台充值兜底
 */

import { sleep } from 'k6';
import { getRechargeCategoryList, depositRecharge, submitCertificate, generateRandomAccountNo, generateRandomHolderName, generateUsdtTransactionId } from './frontendRechargeApi.js';
import { getLocalRechargeOrderPageList, manualAuditLocalRechargeOrder, getRechargeOrderPageList, manualAuditRechargeOrder } from './backendRechargeApi.js';
import { manualRecharge } from './manualRecharge.js';
import { goodsFrontendRecharge } from './goodsRechargeService.js';
import { ENV_CONFIG } from '../../../config/envconfig.js';

// 商品模式全局标志：任一用户前台充值遇到 msgCode 10049(Unsupport recharge mode) 即置 true，
// 此后（同一 VU runtime 内）所有前台充值直接走商品模式，不再试经典。
let useGoodsMode = false;

/**
 * 获取范围内的随机整数金额
 */
function getRandomAmount(min, max) {
    min = Math.ceil(min);
    max = Math.floor(max);
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * 从环境配置读取并获取随机充值金额
 */
export function getConfigRechargeAmount() {
    const min = ENV_CONFIG.RECHARGE_AMOUNT_MIN || 2000;
    const max = ENV_CONFIG.RECHARGE_AMOUNT_MAX || 5000;
    return getRandomAmount(min, max);
}

/**
 * 前台充值流程
 * @param {string} userToken - 用户token
 * @param {string} adminToken - 管理员token
 * @param {number} userId - 用户ID
 * @param {number} targetAmount - 目标充值金额
 * @param {boolean} [forceTenant=false] - 2026-11-14新增：adminToken是
 *   tenantAdminLogin(tenantId, true)拿到的"商户自己的token"时必须传true，否则这里
 *   面查订单/后台审核/商品模式兜底充值的所有接口都会被默认路由打到集团域名，报
 *   "Account type does not match the admin site"。此前这整条"前台充值优先"路径
 *   一直没拿到forceTenant(只有hybridRecharge的"后台兜底"那条路径传对了)，所以每次
 *   在商户token场景下前台这条路径必然全部失败，靠第二次后台兜底掩盖，表现为一堆
 *   "Account type does not match"噪音后紧跟着充值成功——不是新问题，是本次顺手修的
 *   历史遗留。
 * @returns {object} { success: boolean, amount: number, method: string, message: string }
 */
export function frontendRecharge(userToken, adminToken, userId, targetAmount, forceTenant = false) {
    console.log(`[FrontRecharge] 开始前台充值流程，用户ID: ${userId}, 目标金额: ${targetAmount}`);
    const backendRechargeWithTenant = (fnAdminToken, fnUserId, fnAmount, fnRemark) =>
        backendRecharge(fnAdminToken, fnUserId, fnAmount, fnRemark, forceTenant);

    // 商品模式已启用（此前有用户遇到 10049）→ 直接走商品模式，不再试经典
    if (useGoodsMode) {
        console.log(`[FrontRecharge] 商品模式已启用，直接走商品充值`);
        return goodsFrontendRecharge(userToken, adminToken, userId, targetAmount, backendRechargeWithTenant, { forceTenant });
    }

    // 1. 获取充值通道列表
    const categories = getRechargeCategoryList(userToken);

    if (!categories || !Array.isArray(categories) || categories.length === 0) {
        console.warn(`[FrontRecharge] 充值分类列表为空或获取失败`);
        return { success: false, amount: 0, method: 'frontend', message: '获取充值通道失败' };
    }

    console.log(`[FrontRecharge] 获取到 ${categories.length} 个充值通道`);

    // 2. 排序优先三方通道 (排除 LocalEWallet 优先)
    categories.sort((a, b) => {
        if (a.rechargeType === 'LocalEWallet' && b.rechargeType !== 'LocalEWallet') return 1;
        if (a.rechargeType !== 'LocalEWallet' && b.rechargeType === 'LocalEWallet') return -1;
        return 0;
    });

    // 3. 遍历通道并尝试充值
    for (let i = 0; i < categories.length; i++) {
        // 从第二个通道开始等待 2 秒，避免短时间内多次请求触发服务端频率限制
        // (code:11 / msgCode:13 → Too frequent access)
        if (i > 0) {
            sleep(2);
        }

        const category = categories[i];
        const categoryId = category.id;
        const rechargeType = category.rechargeType;
        const name = category.name;

        let minAmt = category.minAmount || 100;
        let maxAmt = category.maxAmount || 100000;

        // 调整金额范围
        if (rechargeType === 'LocalUSDT') {
            // LocalUSDT 固定随机 50-300
            const amount = getRandomAmount(50, 300);
            console.log(`[FrontRecharge] ========================================`);
            console.log(`[FrontRecharge] 尝试通道 [${i + 1}/${categories.length}]`);
            console.log(`[FrontRecharge]   - 名称: ${name}`);
            console.log(`[FrontRecharge]   - 类型: ${rechargeType}`);
            console.log(`[FrontRecharge]   - 金额: ${amount}`);
            console.log(`[FrontRecharge] ========================================`);

            const payload = { rechargeCategoryId: categoryId, amount: amount, rechargeType: rechargeType };
            const response = depositRecharge(userToken, payload);
            if (!response) { console.warn(`[FrontRecharge] LocalUSDT 充值请求无响应，尝试下一个通道`); continue; }

            const code = response.code;
            const msgCode = response.msgCode;
            const msg = response.msg || "";
            // 测试环境约定：前台返回的错误信息不可信（用户原话"不管前台的充值的结果是
            // 报的什么错误，都应该先忽略，先去对应的商户后台查询充值订单是否有这个
            // 发起充值的订单，只要发起了订单就代表成功"）——isApiSuccess 只影响"要不要
            // 先提交凭证"，不再决定要不要去后台核实，报错也照样往下走。
            const isApiSuccess = (code === 0 || msg === "Sorry, The system is busy, please try again later! code: 10003");
            if (!isApiSuccess) {
                console.warn(`[FrontRecharge] LocalUSDT 前台返回异常 (code: ${code}, msgCode: ${msgCode}, msg: ${msg})，不代表未发起，继续核实后台订单`);
            }

            const rechargeRequestTime = Date.now();
            const orderNo = response.data?.orderNo;
            const orderCreateTime = response.data?.createTime;
            console.log(`[FrontRecharge] LocalUSDT 订单号: ${orderNo || '(前台未返回，待后台核实)'}`);

            if (isApiSuccess && orderNo && orderCreateTime) {
                sleep(1);
                const txId = generateUsdtTransactionId();
                const certResult = submitCertificate(userToken, orderNo, orderCreateTime, txId, 1);
                if (certResult && (certResult.code === 0 || certResult.msgCode === 0)) {
                    console.log(`[FrontRecharge] ✅ LocalUSDT 凭证提交成功`);
                } else {
                    console.warn(`[FrontRecharge] ⚠️ LocalUSDT 凭证提交失败: ${JSON.stringify(certResult)}，继续靠后台核实订单`);
                }
            }

            // 后台审核（本地订单）——不强依赖 orderNo，按金额+时间窗口兜底匹配，
            // 前台没返回订单号（报错场景）也照样能核实到后台是否真的创建了订单。
            // 测试环境一次发起可能被后台生成不止一笔候选订单：遍历本次时间窗口内全部
            // 匹配的未到账订单逐笔确认补单，累计金额凑够这次要充的 amount 就停，不要
            // 只处理第一笔就退出（否则剩下的会一直挂 Wait，留成脏订单）。
            let auditSuccess = false;
            let auditedAmount = 0;
            for (let retry = 0; retry < 5; retry++) {
                if (retry > 0) console.log(`[FrontRecharge] LocalUSDT 第${retry}次重试后台审核...`);
                sleep(3);
                const startTime = rechargeRequestTime - 60000;
                const endTime = Date.now() + 60000;
                const orders = getLocalRechargeOrderPageList(adminToken, userId, startTime, endTime, forceTenant);
                if (orders && orders.length > 0) {
                    orders.sort((a, b) => b.createTime - a.createTime);
                    for (let order of orders) {
                        if (auditedAmount >= amount) break;
                        const matched = (orderNo && order.orderNo === orderNo) ||
                            (order.amount === amount && order.createTime >= (rechargeRequestTime - 120000));
                        if (matched && (order.rechargeState === 'Wait' || order.rechargeState === 'PendingReview')) {
                            const auditRes = manualAuditLocalRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount, 'auto-audit', forceTenant);
                            if (auditRes) {
                                auditSuccess = true;
                                auditedAmount += Number(order.amount) || 0;
                                console.log(`[FrontRecharge] LocalUSDT ✅ 确认补单 ${order.orderNo}(${order.amount})，累计 ${auditedAmount}/${amount}`);
                            }
                        }
                    }
                }
                if (auditSuccess) break;
            }

            if (auditSuccess) {
                console.log(`[FrontRecharge] ✅ LocalUSDT 充值完整流程成功，金额: ${amount}`);
                return { success: true, amount: amount, method: 'frontend', message: `通道: ${name}` };
            } else {
                console.warn(`[FrontRecharge] LocalUSDT 后台审核失败，尝试下一个通道`);
                continue;
            }
        }

        if (rechargeType !== 'LocalEWallet') {
            minAmt = Math.max(minAmt, 1000);
        }
        maxAmt = Math.max(minAmt, Math.min(maxAmt, targetAmount));

        // 使用目标金额或在范围内随机
        const amount = Math.min(targetAmount, maxAmt);

        console.log(`[FrontRecharge] ========================================`);
        console.log(`[FrontRecharge] 尝试通道 [${i + 1}/${categories.length}]`);
        console.log(`[FrontRecharge]   - 名称: ${name}`);
        console.log(`[FrontRecharge]   - 类型: ${rechargeType}`);
        console.log(`[FrontRecharge]   - 金额: ${amount}`);
        console.log(`[FrontRecharge] ========================================`);

        const payload = {
            rechargeCategoryId: categoryId,
            amount: amount,
            rechargeType: rechargeType,
        };

        if (rechargeType === 'LocalEWallet') {
            payload.customerInfo = {
                accountNo: "467687777878978",
                holderName: "tester"
            };
        } else if (rechargeType === 'LocalBankCard') {
            payload.customerInfo = {
                accountNo: generateRandomAccountNo(),
                holderName: generateRandomHolderName()
            };
        }

        // 发起充值请求
        const response = depositRecharge(userToken, payload);
        if (!response) {
            console.warn(`[FrontRecharge] 充值请求无响应，尝试下一个通道`);
            continue;
        }

        const code = response.code;
        const msgCode = response.msgCode;
        const msg = response.msg || "";

        // 检测商品模式：经典发起不被支持(10049) → 置全局标志并立即改走商品流程
        if (msgCode === 10049) {
            console.warn(`[FrontRecharge] 检测到商品模式(msgCode 10049 Unsupport recharge mode)，切换到商品模式`);
            useGoodsMode = true;
            return goodsFrontendRecharge(userToken, adminToken, userId, targetAmount, backendRechargeWithTenant, { forceTenant });
        }

        console.log(`[FrontRecharge] 充值响应详情:`);
        console.log(`[FrontRecharge]   - code: ${code}`);
        console.log(`[FrontRecharge]   - msgCode: ${msgCode}`);
        console.log(`[FrontRecharge]   - msg: ${msg}`);
        //console.log(`[FrontRecharge]   - 完整响应: ${JSON.stringify(response)}`);

        // 测试环境约定：前台返回的错误信息不可信，只认后台是否真的创建了充值订单
        // （用户原话"不管前台的充值的结果是报的什么错误，都应该先忽略，先去对应的
        // 商户后台查询充值订单是否有这个发起充值的订单，只要发起了订单就代表成功"）。
        // isApiSuccess 只决定"要不要先提交凭证"，不再决定要不要去后台核实。
        const isApiSuccess = (code === 0 || msg === "Sorry, The system is busy, please try again later! code: 10003");

        console.log(`[FrontRecharge]   - 前台是否判定为成功: ${isApiSuccess}${isApiSuccess ? '' : '（不代表未发起，继续核实后台订单）'}`);

        // 记录充值请求的时间戳作为基准
        const rechargeRequestTime = Date.now();
        console.log(`[FrontRecharge] 充值请求时间: ${new Date(rechargeRequestTime).toISOString()}`);

        // 从响应中提取订单信息（前台报错时可能拿不到，不影响后续按金额+时间窗口核实）
        const orderNo = response.data?.orderNo;
        const orderCreateTime = response.data?.createTime;

        console.log(`[FrontRecharge] 订单号: ${orderNo || '(前台未返回，待后台核实)'}, 订单创建时间: ${orderCreateTime || '-'}`);

        // LocalEWallet / LocalBankCard 需要先提交凭证——只有前台判定成功且拿到订单号
        // 才提交；凭证提交失败也不再 continue，只是打警告，照样走后台核实订单。
        if (isApiSuccess && rechargeType === 'LocalEWallet' && orderNo && orderCreateTime) {
            console.log(`[FrontRecharge] LocalEWallet 充值，先提交凭证...`);
            sleep(1);

            const certResult = submitCertificate(userToken, orderNo, orderCreateTime, "", 2);
            if (certResult && (certResult.code === 0 || certResult.msgCode === 0)) {
                console.log(`[FrontRecharge] ✅ 凭证提交成功`);
            } else {
                console.warn(`[FrontRecharge] ⚠️ 凭证提交失败: ${JSON.stringify(certResult)}，继续靠后台核实订单`);
            }
        }

        if (isApiSuccess && rechargeType === 'LocalBankCard' && orderNo && orderCreateTime) {
            console.log(`[FrontRecharge] LocalBankCard 充值，提交凭证...`);
            sleep(1);

            let txId = '';
            for (let i = 0; i < 12; i++) txId += Math.floor(Math.random() * 10);
            const certResult = submitCertificate(userToken, orderNo, orderCreateTime, txId, 1);
            if (certResult && (certResult.code === 0 || certResult.msgCode === 0)) {
                console.log(`[FrontRecharge] ✅ LocalBankCard 凭证提交成功`);
            } else {
                console.warn(`[FrontRecharge] ⚠️ LocalBankCard 凭证提交失败: ${JSON.stringify(certResult)}，继续靠后台核实订单`);
            }
        }

        // 后台审核轮询（增加重试次数和等待时间）——不管前台 isApiSuccess 真假都执行：
        // 测试环境只认后台是否真的发起了订单，前台报错不代表订单没创建。
        // 测试环境一次发起可能被后台生成不止一笔候选订单：遍历本次时间窗口内全部
        // 匹配的未到账订单逐笔确认补单，按这次要充的 amount 累计金额、凑够就停，
        // 不要只处理第一笔就退出（否则剩下的会一直挂 Wait，留成脏订单）。
        let auditSuccess = false;
        let auditedAmount = 0;

        for (let retry = 0; retry < 5; retry++) {
            if (retry > 0) {
                console.log(`[FrontRecharge] 第${retry}次重试后台审核...`);
            }

            sleep(3);

            console.log(`[FrontRecharge] DEBUG: rechargeType = "${rechargeType}", 类型: ${typeof rechargeType}`);

            if (rechargeType === 'LocalEWallet' || rechargeType === 'LocalBankCard') {
                // 查询本地订单（使用固定的时间基准）
                const queryTime = Date.now();
                const startTime = rechargeRequestTime - (1 * 60 * 1000);  // 充值请求前1分钟
                const endTime = queryTime + (1 * 60 * 1000);              // 当前查询时间后1分钟

                console.log(`[FrontRecharge] 查询订单时间范围: ${new Date(startTime).toISOString()} ~ ${new Date(endTime).toISOString()}`);

                const orders = getLocalRechargeOrderPageList(adminToken, userId, startTime, endTime, forceTenant);
                let matchedCount = 0;

                if (orders && orders.length > 0) {
                    console.log(`[FrontRecharge] 查询到 ${orders.length} 个本地订单`);

                    // 按创建时间倒序排序，优先匹配最新订单
                    orders.sort((a, b) => b.createTime - a.createTime);

                    for (let order of orders) {
                        if (auditedAmount >= amount) break; // 已凑够这次要充的金额，不再多同意

                        console.log(`[FrontRecharge]   订单: ${order.orderNo}, 金额: ${order.amount}, 状态: ${order.rechargeState}, 创建时间: ${new Date(order.createTime).toISOString()}`);

                        // 匹配条件：orderNo 一致，或金额相同+订单创建时间在充值请求前最多120秒内
                        // （前台报错拿不到 orderNo 时靠金额+时间窗口兜底）+ 状态为 Wait 或 PendingReview
                        // 注意：服务器生成订单的时间通常早于本地收到响应后的时间，且可能有服务器时间误差，因此要留有时间余量
                        const matched = (orderNo && order.orderNo === orderNo) ||
                            (order.amount === amount && order.createTime >= (rechargeRequestTime - 120000));
                        if (matched && (order.rechargeState === 'Wait' || order.rechargeState === 'PendingReview')) {
                            matchedCount++;
                            console.log(`[FrontRecharge] ✅ 匹配到候选订单: ${order.orderNo}，确认补单`);
                            const auditRes = manualAuditLocalRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount, 'auto-audit', forceTenant);
                            if (auditRes) {
                                auditSuccess = true;
                                auditedAmount += Number(order.amount) || 0;
                                console.log(`[FrontRecharge] ✅ 本地订单审核成功 ${order.orderNo}(${order.amount})，累计 ${auditedAmount}/${amount}`);
                            }
                        }
                    }
                    if (matchedCount === 0) {
                        console.warn(`[FrontRecharge] 第${retry + 1}次查询未匹配到本地订单，订单数: ${orders.length}`);
                    }
                } else {
                    console.warn(`[FrontRecharge] 第${retry + 1}次查询未找到任何本地订单`);
                }

            } else {
                // 查询三方订单（使用固定的时间基准）
                const orders = getRechargeOrderPageList(adminToken, userId, "ThirdRecharge", forceTenant);
                let matchedCount = 0;

                if (orders && orders.length > 0) {
                    console.log(`[FrontRecharge] 查询到 ${orders.length} 个三方订单`);

                    // 按创建时间倒序排序，优先匹配最新订单
                    orders.sort((a, b) => b.createTime - a.createTime);

                    for (let order of orders) {
                        if (auditedAmount >= amount) break; // 已凑够这次要充的金额，不再多同意

                        console.log(`[FrontRecharge]   订单: ${order.orderNo}, 金额: ${order.amount}, 创建时间: ${new Date(order.createTime).toISOString()}`);

                        // 匹配条件：orderNo 一致，或金额相同+订单创建时间在充值请求前最多120秒内
                        const matched = (orderNo && order.orderNo === orderNo) ||
                            (order.amount === amount && order.createTime >= (rechargeRequestTime - 120000));
                        if (matched) {
                            matchedCount++;
                            console.log(`[FrontRecharge] ✅ 匹配到候选三方订单: ${order.orderNo}，确认补单`);
                            const auditRes = manualAuditRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount, 'auto-audit', forceTenant);
                            if (auditRes) {
                                auditSuccess = true;
                                auditedAmount += Number(order.amount) || 0;
                                console.log(`[FrontRecharge] ✅ 三方订单审核成功 ${order.orderNo}(${order.amount})，累计 ${auditedAmount}/${amount}`);
                            }
                        }
                    }
                    if (matchedCount === 0) {
                        console.warn(`[FrontRecharge] 第${retry + 1}次查询未匹配到三方订单`);
                    }
                } else {
                    console.warn(`[FrontRecharge] 第${retry + 1}次查询未找到任何三方订单`);
                }
            }

            if (auditSuccess) break;
        }

        if (auditSuccess) {
            console.log(`[FrontRecharge] ✅ 前台充值完整流程成功，金额: ${amount}, 通道: ${name}`);
            return { success: true, amount: amount, method: 'frontend', message: `通道: ${name}` };
        } else {
            console.warn(`[FrontRecharge] 后台核实无匹配订单（前台${isApiSuccess ? '判定成功但未查到订单' : `报错 code=${code} msgCode=${msgCode}，后台也确实没有发起`}），尝试下一个通道`);
            continue;
        }
    }

    console.warn(`[FrontRecharge] 所有前台充值通道均失败`);
    return { success: false, amount: 0, method: 'frontend', message: '所有通道均失败' };
}

/**
 * 后台充值流程（兜底方案）
 * @param {string} adminToken - 管理员token
 * @param {number} userId - 用户ID
 * @param {number} amount - 充值金额
 * @param {string} remark - 备注
 * @returns {object} { success: boolean, amount: number, method: string, message: string }
 */
export function backendRecharge(adminToken, userId, amount, remark = 'Auto Backend Recharge', forceTenant = false) {
    console.log(`[BackendRecharge] 开始后台充值，用户ID: ${userId}, 金额: ${amount}`);

    const result = manualRecharge(adminToken, userId, amount, 1, remark, 3, forceTenant);

    if (result && result.success) {
        console.log(`[BackendRecharge] ✅ 后台充值成功，金额: ${amount}`);
        return { success: true, amount: amount, method: 'backend', message: '后台人工充值' };
    } else {
        console.error(`[BackendRecharge] ❌ 后台充值失败`);
        return { success: false, amount: 0, method: 'backend', message: '后台充值失败' };
    }
}

/**
 * 混合充值策略：优先前台充值，失败则后台充值兜底
 * @param {object} options - 充值参数
 * @param {string} options.userToken - 用户token（前台充值需要）
 * @param {string} options.adminToken - 管理员token（必需）
 * @param {number} options.userId - 用户ID（必需）
 * @param {number} options.amount - 充值金额（必需）
 * @param {boolean} options.frontendFirst - 是否优先前台充值，默认true
 * @param {string} options.remark - 后台充值备注
 * @returns {object} { success: boolean, amount: number, method: string, message: string }
 */
export function hybridRecharge(options) {
    const {
        userToken,
        adminToken,
        userId,
        amount,
        frontendFirst = true,
        remark = 'Hybrid Recharge',
        forceTenant = false
    } = options;

    if (!adminToken || !userId || !amount) {
        console.error(`[HybridRecharge] 缺少必需参数: adminToken, userId, amount`);
        return { success: false, amount: 0, method: 'none', message: '参数不完整' };
    }

    console.log(`[HybridRecharge] 开始混合充值策略，用户ID: ${userId}, 金额: ${amount}`);

    // 策略1: 优先前台充值（如果有userToken且frontendFirst为true）
    if (frontendFirst && userToken) {
        console.log(`[HybridRecharge] 尝试前台充值...`);
        const frontResult = frontendRecharge(userToken, adminToken, userId, amount, forceTenant);

        if (frontResult.success) {
            console.log(`[HybridRecharge] ✅ 前台充值成功`);
            return frontResult;
        }

        console.log(`[HybridRecharge] 前台充值失败，切换到后台充值兜底...`);
    }

    // 策略2: 后台充值兜底
    console.log(`[HybridRecharge] 使用后台充值...`);
    const backResult = backendRecharge(adminToken, userId, amount, remark, forceTenant);

    if (backResult.success) {
        console.log(`[HybridRecharge] ✅ 后台充值成功`);
        return backResult;
    }

    console.error(`[HybridRecharge] ❌ 所有充值方式均失败`);
    return { success: false, amount: 0, method: 'all_failed', message: '前后台充值均失败' };
}

/**
 * 批量充值（支持多个用户）
 * @param {Array} users - 用户列表 [{ userToken, userId, amount }, ...]
 * @param {string} adminToken - 管理员token
 * @param {object} options - 充值选项
 * @returns {object} { total: number, success: number, failed: number, results: Array }
 */
export function batchRecharge(users, adminToken, options = {}) {
    const { frontendFirst = true, remark = 'Batch Recharge' } = options;

    console.log(`[BatchRecharge] 开始批量充值，用户数: ${users.length}`);

    const results = [];
    let successCount = 0;
    let failedCount = 0;

    for (let i = 0; i < users.length; i++) {
        const user = users[i];
        console.log(`\n[BatchRecharge] [${i + 1}/${users.length}] 处理用户ID: ${user.userId}`);

        const result = hybridRecharge({
            userToken: user.userToken,
            adminToken: adminToken,
            userId: user.userId,
            amount: user.amount,
            frontendFirst: frontendFirst,
            remark: remark
        });

        results.push({
            userId: user.userId,
            ...result
        });

        if (result.success) {
            successCount++;
        } else {
            failedCount++;
        }

        sleep(1);
    }

    console.log(`\n[BatchRecharge] 批量充值完成: 总数=${users.length}, 成功=${successCount}, 失败=${failedCount}`);

    return {
        total: users.length,
        success: successCount,
        failed: failedCount,
        results: results
    };
}

/**
 * 【埋点压测专用】仅发起前台充值请求 (不含审核)
 * 副本逻辑：包含跳过 LocalUSDT 的特殊需求
 */
export function eventBatchFrontendRechargeRequest(userToken, targetAmount) {
    const categories = getRechargeCategoryList(userToken);
    if (!categories || categories.length === 0) return { success: false, message: '获取通道失败' };

    // 优先非 LocalEWallet (保持原排序逻辑)
    categories.sort((a, b) => {
        if (a.rechargeType === 'LocalEWallet' && b.rechargeType !== 'LocalEWallet') return 1;
        if (a.rechargeType !== 'LocalEWallet' && b.rechargeType === 'LocalEWallet') return -1;
        return 0;
    });

    for (let category of categories) {
        const { id: categoryId, rechargeType, name } = category;

        const amount = rechargeType === 'LocalUSDT'
            ? getRandomAmount(50, 300)
            : Math.min(targetAmount, category.maxAmount || targetAmount);

        const payload = { rechargeCategoryId: categoryId, amount: amount, rechargeType: rechargeType };
        if (rechargeType === 'LocalEWallet') {
            payload.customerInfo = { accountNo: "467687777878978", holderName: "tester" };
        } else if (rechargeType === 'LocalBankCard') {
            payload.customerInfo = {
                accountNo: generateRandomAccountNo(),
                holderName: generateRandomHolderName()
            };
        }

        const response = depositRecharge(userToken, payload);
        const isApiSuccess = response && (response.code === 0 || response.msg === "Sorry, The system is busy, please try again later! code: 10003");

        if (isApiSuccess) {
            const orderNo = response.data?.orderNo;
            const orderCreateTime = response.data?.createTime || Date.now();
            if (rechargeType === 'LocalEWallet' && orderNo) {
                submitCertificate(userToken, orderNo, orderCreateTime, "", 2);
            } else if (rechargeType === 'LocalBankCard' && orderNo) {
                let txId = '';
                for (let i = 0; i < 12; i++) txId += Math.floor(Math.random() * 10);
                submitCertificate(userToken, orderNo, orderCreateTime, txId, 1);
            } else if (rechargeType === 'LocalUSDT' && orderNo) {
                submitCertificate(userToken, orderNo, orderCreateTime, generateUsdtTransactionId(), 1);
            }
            console.log(`[EventBatch] 充值请求提交成功: ${orderNo}, 类型: ${rechargeType}`);
            return { success: true, orderNo, amount, rechargeType, createTime: orderCreateTime, name };
        }
    }
    return { success: false, message: '所有可用前台通道尝试失败' };
}

/**
 * 【埋点压测专用】批量审核用户所有待处理订单
 * 支持“连续充值 -> 连续审核”场景
 * @param {boolean} [forceTenant=false] - 同 getLocalRechargeOrderPageList 的 forceTenant
 */
export function eventBatchAuditUserOrders(adminToken, userId, forceTenant = false) {
    console.log(`[EventBatchAudit] 开始为用户 ${userId} 审核所有挂起订单...`);
    let auditedCount = 0;

    // 1. 处理本地订单 (查询范围 10 分钟内)
    const localOrders = getLocalRechargeOrderPageList(adminToken, userId, Date.now() - 600000, Date.now() + 60000, forceTenant);
    if (localOrders && localOrders.length > 0) {
        for (let order of localOrders) {
            if (order.rechargeState === 'Wait' || order.rechargeState === 'PendingReview') {
                console.log(`[EventBatchAudit] 匹配到本地待审核订单: ${order.orderNo}`);
                if (manualAuditLocalRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount, 'auto-audit', forceTenant)) {
                    auditedCount++;
                }
            }
        }
    }

    // 2. 处理三方订单
    const thirdOrders = getRechargeOrderPageList(adminToken, userId, "ThirdRecharge", forceTenant);
    if (thirdOrders && thirdOrders.length > 0) {
        for (let order of thirdOrders) {
            console.log(`[EventBatchAudit] 匹配到三方待审核订单: ${order.orderNo}`);
            if (manualAuditRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount, 'auto-audit', forceTenant)) {
                auditedCount++;
            }
        }
    }
    return auditedCount;
}
