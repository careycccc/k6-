/**
 * 前台充值业务流程测试逻辑
 */

import { sleep } from 'k6';
import { getTestSession } from '../common/session.js';
import { getRechargeCategoryList, depositRecharge, submitCertificate } from './frontendRechargeApi.js';
import { getLocalRechargeOrderPageList, manualAuditLocalRechargeOrder, getRechargeOrderPageList, manualAuditRechargeOrder } from './backendRechargeApi.js';
import { manualRecharge } from './manualRecharge.js'; // 备用后台充值
import { AdminLogin } from '../login/adminlogin.test.js'; // 后台管理员登录
import { getEnvByTenantId } from '../../../config/envconfig.js';

const tag = 'FrontendRechargeTest';

/**
 * 获取范围内的随机整数金额
 * @param {number} min 
 * @param {number} max 
 * @returns {number} 随机整数
 */
function getRandomAmount(min, max) {
    min = Math.ceil(min);
    max = Math.floor(max);
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * 执行前台充值流程
 * @param {object} session - 会话对象
 * @param {number} targetAmount - 目标充值金额（可选，用于兜底充值）
 * @returns {boolean} 是否充值成功
 */
export function runFrontendRechargeFlow(session, targetAmount) {
    const userToken = session.userToken;
    const adminToken = session.adminToken;
    const userName = session.userName;
    const userId = session.userId;

    console.log(`[${tag}] 开始前台充值流程，获取充值通道列表...`);

    // 1. 获取充值列表
    const categories = getRechargeCategoryList(userToken);

    if (!categories || !Array.isArray(categories) || categories.length === 0) {
        console.error(`[${tag}] 充值分类列表为空或获取失败`);
        // 如果没有指定金额，使用默认值 100
        const fallbackAmount = targetAmount || 100;
        fallbackToManualRecharge(adminToken, userName, userId, fallbackAmount);
        return false;
    }

    console.log(`[${tag}] 成功获取到 ${categories.length} 个充值通道。开始排序优先三方通道...`);

    // 2. 排序优先三方通道 (排除 LocalEWallet 优先)
    categories.sort((a, b) => {
        if (a.rechargeType === 'LocalEWallet' && b.rechargeType !== 'LocalEWallet') return 1;
        if (a.rechargeType !== 'LocalEWallet' && b.rechargeType === 'LocalEWallet') return -1;
        return 0;
    });

    let isSuccess = false;

    // 3. 遍历通道并尝试充值
    for (let i = 0; i < categories.length; i++) {
        sleep(3)
        const category = categories[i];
        const categoryId = category.id;
        const rechargeType = category.rechargeType;
        const name = category.name;

        let minAmt = category.minAmount || 100;
        let maxAmt = category.maxAmount || 100000;

        // 确定充值金额：优先使用用户指定的金额
        let amount;
        if (targetAmount && targetAmount > 0) {
            // 使用用户指定的金额，但需要在通道限制范围内
            amount = Math.max(minAmt, Math.min(targetAmount, maxAmt));
            if (amount !== targetAmount) {
                console.log(`[${tag}] 用户指定金额 ${targetAmount} 超出通道限制 [${minAmt}, ${maxAmt}]，调整为: ${amount}`);
            }
        } else {
            // 没有指定金额，使用随机金额
            if (rechargeType !== 'LocalEWallet') {
                minAmt = Math.max(minAmt, 1000);
            }
            maxAmt = Math.max(minAmt, Math.min(maxAmt, 5000));
            amount = getRandomAmount(minAmt, maxAmt);
        }

        console.log(`[${tag}] 尝试通道 [${i + 1}/${categories.length}]: ${name}(${rechargeType}), ID: ${categoryId}, 金额: ${amount}`);

        const payload = {
            rechargeCategoryId: categoryId,
            amount: amount,
        };

        if (rechargeType === 'LocalEWallet') {
            payload.customerInfo = {
                accountNo: "467687777878978",
                holderName: "tester"
            };
        }

        // 发起充值请求 (前台)，前台只发一次，不在前台做循环
        const response = depositRecharge(userToken, payload);

        const code = response ? response.code : undefined;
        const msgCode = response ? response.msgCode : undefined;
        const msg = (response && response.msg) || "";

        console.log(`[${tag}] 响应 => code: ${code}, msgCode: ${msgCode}, msg: "${msg}"`);

        // 充值成功的条件有两个：
        // 1. code === 0
        // 2. msg === "Sorry, The system is busy, please try again later! code: 10003"
        const isApiSuccess = !!response && (code === 0 || msg === "Sorry, The system is busy, please try again later! code: 10003");

        // 测试环境约定：前台返回的报错信息(甚至完全无响应)都不可信，真正判断
        // "是否发起成功"的唯一依据是后台是否真的创建了订单——isApiSuccess只
        // 影响日志提示，不再决定要不要去后台核实，报错/无响应也照样往下走。
        if (isApiSuccess) {
            console.log(`[${tag}] ✅ 充值受理成功! 通道: ${name}(${rechargeType}), 金额: ${amount}`);
        } else {
            console.warn(`[${tag}] 充值返回异常(无响应或 code=${code} msgCode=${msgCode} msg="${msg}")，不代表未发起，继续核实后台订单`);
        }

        // 开始对后台审核逻辑做轮询——不管前台isApiSuccess真假都执行：测试环境
        // 只认后台是否真的发起了订单，前台报错不代表订单没创建。
        // 测试环境一次发起可能被后台生成不止一笔候选订单：遍历全部匹配的未
        // 到账订单逐笔确认补单，按这次要充的amount累计凑够就停，不要只处理
        // 第一笔就退出(否则剩下的会一直挂Wait，留成脏订单)。
        let auditedAmount = 0;

        for (let retry = 0; retry < 2; retry++) {
            if (retry > 0) {
                console.log(`[${tag}] 第${retry}次未能在后台匹配到订单，等待后发起重试...`);
            }

            // 等待一会儿以确保订单写入数据库
            sleep(2);

            if (rechargeType === 'LocalEWallet') {
                // 查询本地订单
                const now = Date.now();
                const startTime = now - (60 * 60 * 1000); // 过去1小时
                const endTime = now + (60 * 60 * 1000);

                const orders = getLocalRechargeOrderPageList(adminToken, userId, startTime, endTime);

                if (orders && orders.length > 0) {
                    for (let order of orders) {
                        if (auditedAmount >= amount) break;
                        if (order.amount === amount && (order.rechargeState === 'Wait' || order.rechargeState === 'PendingReview')) {
                            console.log(`[${tag}] ✅ 后台匹配到本地充值订单 ${order.orderNo}，准备人工审核`);
                            const auditRes = manualAuditLocalRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount);
                            if (auditRes) {
                                auditedAmount += Number(order.amount) || 0;
                                console.log(`[${tag}] ✅ 确认补单 ${order.orderNo}(${order.amount})，累计 ${auditedAmount}/${amount}`);
                                // 提交凭证，支持重试（第一次失败后会使用12位随机数字作为 transactionId）
                                const certResult = submitCertificate(userToken, order.orderNo, order.createTime, "", 2);
                                if (certResult && (certResult.code === 0 || certResult.msgCode === 0)) {
                                    console.log(`[${tag}] ✅ 提交凭证成功`);
                                } else {
                                    console.warn(`[${tag}] ⚠️ 提交凭证失败，但审核已完成`);
                                }
                            } else {
                                console.warn(`[${tag}] ⚠️ 后台人工审核接口失败`);
                            }
                        }
                    }
                    if (auditedAmount === 0) {
                        console.warn(`[${tag}] ⚠️ 后台订单列表中未匹配到金额为 ${amount} 且状态为 Wait 的订单`);
                    }
                } else {
                    console.warn(`[${tag}] ⚠️ 后台未查到任何本地订单`);
                }

            } else {
                // 查询三方订单
                const orders = getRechargeOrderPageList(adminToken, userId, "ThirdRecharge");

                if (orders && orders.length > 0) {
                    for (let order of orders) {
                        if (auditedAmount >= amount) break;
                        // 金额匹配即可
                        if (order.amount === amount) {
                            console.log(`[${tag}] ✅ 后台匹配到三方订单 ${order.orderNo}，准备人工审核`);
                            const auditRes = manualAuditRechargeOrder(adminToken, order.orderNo, userId, order.createTime, order.amount);
                            if (auditRes) {
                                auditedAmount += Number(order.amount) || 0;
                                console.log(`[${tag}] ✅ 确认补单 ${order.orderNo}(${order.amount})，累计 ${auditedAmount}/${amount}`);
                            } else {
                                console.warn(`[${tag}] ⚠️ 后台人工审核三方接口失败`);
                            }
                        }
                    }
                    if (auditedAmount === 0) {
                        console.warn(`[${tag}] ⚠️ 后台订单列表中未匹配到金额为 ${amount} 的三方订单`);
                    }
                } else {
                    console.warn(`[${tag}] ⚠️ 后台未查到任何三方订单`);
                }
            }

            if (auditedAmount >= amount) break;
        } // end of backend retry

        if (auditedAmount >= amount) {
            isSuccess = true;
            break; // 如果这整个通道成功审核，跳出所有通道的遍历
        } else {
            console.error(`[${tag}] ❌ 后台查找订单并审核经过重试仍然失败，跳过该账号/通道`);
            continue; // 失败则继续下一个通道
        }
    }

    // 6. 如果所有通道都失败，触发备用机制
    if (!isSuccess) {
        console.error(`[${tag}] ❌ 所有前台充值通道尝试完毕，均未能成功充值审核。开始回退到后台人工充值...`);
        // 如果没有指定金额，使用随机金额（2000-5000）
        const fallbackAmount = targetAmount || getRandomAmount(2000, 5000);
        const fallbackSuccess = fallbackToManualRecharge(adminToken, userName, userId, fallbackAmount);
        if (fallbackSuccess) {
            isSuccess = true;
        }
    }

    return isSuccess;
}

/**
 * 备用充值：后台人工充值
 * @param {string} adminToken 
 * @param {string} userName 
 * @param {number} userId 
 * @param {number} amount 
 * @returns {boolean} 是否充值成功
 */
function fallbackToManualRecharge(adminToken, userName, userId, amount) {
    if (!userId || !adminToken) {
        console.error(`[${tag}-Fallback] 无法回退人工充值：未提供 userId 或 adminToken`);
        return false;
    }

    console.log(`[${tag}-Fallback] 开始给用户 ${userId} (${userName}) 人工充值 ${amount}...`);
    const result = manualRecharge(adminToken, userId, amount, 1, 'Auto Fallback Recharge');

    if (result && result.success) {
        console.log(`[${tag}-Fallback] ✅ 兜底成功: 人工充值 ${amount} 完毕`);
        return true;
    } else {
        console.error(`[${tag}-Fallback] ❌ 兜底失败: 人工充值出错`);
        return false;
    }
}

export default function () {
    // 可以从环境变量动态获取参数
    let userName = __ENV.TARGET_USER;
    if (!userName || userName === "undefined") {
        // 根据租户配置生成正确区号的手机号
        const tenantId = __ENV.TENANT || __ENV.TENANT_ID || '3004';
        const envConfig = getEnvByTenantId(tenantId);
        const countryCode = envConfig.COUNTRY_CODE || '91';

        userName = countryCode + Math.floor(Math.random() * 10000000000).toString().padStart(10, '0');
        console.log(`[${tag}] 未提供账号，根据租户 ${tenantId} 生成随机账号: ${userName} (区号: ${countryCode})`);
    }
    const isRegister = __ENV.IS_REGISTER === 'true';

    // 获取充值金额（如果指定）
    const targetAmount = __ENV.RECHARGE_AMOUNT ? parseInt(__ENV.RECHARGE_AMOUNT) : null;
    if (targetAmount) {
        console.log(`[${tag}] 目标充值金额: ${targetAmount}`);
    }

    console.log(`\n=================== 前台充值测试开始 ===================`);

    // 1. 获取测试会话
    const session = getTestSession(userName, isRegister);

    if (!session) {
        console.error(`会话初始化失败，终止充值测试`);
        const errorResult = {
            account: userName || '',
            password: 'qwer1234',
            userId: 0,
            status: '注册失败'
        };
        console.log(`__RECHARGE_RESULT_JSON__${JSON.stringify(errorResult)}__END__`);
        return;
    }

    // 2. 运行充值流程，传入目标金额
    const rechargeSuccess = runFrontendRechargeFlow(session, targetAmount);

    console.log(`=================== 前台充值测试结束 ===================\n`);

    // ⭐ K6集成模式：输出JSON结果给Go程序
    // 1. 无论充值成功失败，只要注册成功就必须返回账号密码
    // 2. 使用标记包裹JSON: __RECHARGE_RESULT_JSON__{...}__END__
    // 3. status字段说明: '完成'=全部成功, '充值失败'=注册成功但充值失败, '注册失败'=注册失败
    // 详见: docs/k6-go-integration-pattern.md
    const password = session.password || 'qwer1234';
    const result = {
        account: session.userName,
        password: password,
        userId: session.userId,
        status: rechargeSuccess ? '完成' : '充值失败'
    };

    // 输出特殊标记 + JSON，Go 程序可以直接解析
    console.log(`__RECHARGE_RESULT_JSON__${JSON.stringify(result)}__END__`);
}
