/**
 * 前台充值相关 API 接口封装
 */

import { sendRequest, sendQueryRequest } from '../common/request.js';
import { httpClient } from '../../../libs/http/client.js';
import { getTimeRandom } from '../../utils/utils.js';
import { ENV_CONFIG, getEnvByTenantId } from '../../../config/envconfig.js';

const apiRechargeCategoryList = '/api/Recharge/GetRechargeCategoryList';
const apiDepositRecharge = '/api/Recharge/DepositRecharge';
const apiGoodsDepositRecharge = '/api/Recharge/GoodsDepositRecharge';
const apiSubmitCertificate = '/api/Recharge/SubmitCertificate';
const apiGetLocalRechargeOrderDetail = '/api/Recharge/GetLocalRechargeOrderDetail';

/**
 * 查询本地充值订单详情 (前台)
 * 2026-11-30 新增：用于「水平越权(IDOR)」专项验证——该接口请求体只有
 * orderNo + createTime，不含任何 userId/memberId 字段，身份只靠 Authorization
 * token。此函数本身不做任何归属判断，只负责发请求，越权与否由调用方结合
 * 后台查询结果判断。
 * @param {string} token - 前台用户 token（用哪个账号的 token 测，就传哪个）
 * @param {string} orderNo - 订单号
 * @param {number} createTime - 订单创建时间（毫秒时间戳）
 * @param {boolean} [forceTenant=false]
 * @returns {object|null} 成功时直接是 data（订单详情：amount/rechargeState/certificates等）；
 *   被拒绝/查无此单时是完整响应体（含 msgCode/msg）
 */
export function getLocalRechargeOrderDetail(token, orderNo, createTime, forceTenant = false) {
    const tag = 'GetLocalRechargeOrderDetail';
    const payload = { orderNo, createTime };
    return sendRequest(payload, apiGetLocalRechargeOrderDetail, tag, true, token, forceTenant);
}

/**
 * 获取充值分类列表
 * @param {string} token - 前台用户 token
 * @returns {Array|null} 充值分类数组，失败返回 null
 */
export function getRechargeCategoryList(token) {
    const tag = 'GetRechargeCategoryList';
    const payload = {};

    // 改用 sendRequest，避免 sendQueryRequest 附加的 pageNo, pageSize 导致签名错误
    const response = sendRequest(payload, apiRechargeCategoryList, tag, true, token);

    // sendQueryRequest 返回的可能是解析后的 data 或完整响应对象
    if (!response) {
        console.error(`[${tag}] 获取充值通道列表失败: 响应为空`);
        return null;
    }

    // 根据抓包数据，响应为 { data: [...], code: 0, msg: "Succeed", msgCode: 0 }
    // 如果 response 直接就是数组，说明 sendQueryRequest 已经提取了 data.list 或类似结构
    if (Array.isArray(response)) {
        return response;
    }

    // 如果包含 data 数组
    if (response.data && Array.isArray(response.data)) {
        return response.data;
    }

    return response;
}

/**
 * 提交充值请求 (DepositRecharge)
 * @param {string} token - 前台用户 token
 * @param {object} payload - 充值参数，包含 rechargeCategoryId, amount, rechargeType 等
 * @returns {object|null} 包含完整响应，用于判断 msgCode
 */
export function depositRecharge(token, payload) {
    const tag = 'DepositRecharge';
    const timeData = getTimeRandom();

    // 动态获取当前运行的机场(租户)配置以生成前台 URL
    const tenantIdStr = __ENV.TENANT_ID || ENV_CONFIG.TENANTID;
    const currentEnv = getEnvByTenantId(tenantIdStr);
    const frontBaseUrl = currentEnv.BASE_DESK_URL || "https://arplatsaassit4.club";

    // LocalBankCard / LocalUSDT 的 returnUrl/urlInfo 顺序与其他通道相反
    const isLocalBankCard = payload.rechargeType === 'LocalBankCard';
    const isLocalUSDT = payload.rechargeType === 'LocalUSDT';
    const useAltUrlOrder = isLocalBankCard || isLocalUSDT;
    const returnUrl = useAltUrlOrder
        ? `${frontBaseUrl},status/rechargeStatus`
        : `${frontBaseUrl}/#/main`;
    const urlInfo = useAltUrlOrder
        ? `${frontBaseUrl}/#/main`
        : `${frontBaseUrl},status/rechargeStatus`;

    // 组装完整的请求数据，补充必需字段（去掉内部用的 rechargeType 字段）
    const { rechargeType: _rt, ...restPayload } = payload;
    const requestData = {
        returnUrl,
        urlInfo,
        vendorId: 0,
        language: timeData.language,
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp,
        ...restPayload
    };

    // 这里由于 sendRequest 会根据 msgCode === 0 来判断成功与否，
    // 而充值成功可能是 code: -2, msgCode: 41，我们需要使用底层的 httpClient 以便获取完整响应进行自定义判断
    if (token) {
        httpClient.setAuthToken(token);
    }

    const response = httpClient.post(
        apiDepositRecharge,
        requestData,
        {
            params: {
                tags: { type: tag, name: `${tag}_request` }
            }
        },
        true // isDesk
    );

    if (!response || !response.body) {
        console.error(`[${tag}] 充值请求失败: 无响应体`);
        return null;
    }

    let parsedBody = null;
    try {
        parsedBody = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
    } catch (e) {
        console.error(`[${tag}] 响应体解析失败: ${e.message}`);
        return null;
    }

    return parsedBody;
}

/**
 * 商品模式充值发起 (GoodsDepositRecharge)
 * 商品模式下前台只能充值 goodsList 里的固定金额，充值方式与金额均以 id 指定。
 * 发起响应仅含 redirectUrl 等、不含 orderNo，成功与否需由后台「查今天订单 + 补单」判断。
 * @param {string} token              - 前台用户 token
 * @param {number} rechargeGoodsId    - 商品(金额)id，对应 goodsList[].id
 * @param {number} rechargeCategoryId - 充值方式id，对应 supportCategories[].id
 * @param {object} [extraFields={}]   - 2026-11-30 新增：参数篡改专项验证用，额外塞入请求体
 *   的字段（放在标准字段之后展开，同名字段会覆盖标准值，比如传 {amount: 500} 或
 *   {userId: 123} ）。正常业务调用不传这个参数，不影响现有调用方。
 * @returns {object|null} 解析后的响应体（含 code/msgCode），无响应返回 null
 */
export function goodsDepositRecharge(token, rechargeGoodsId, rechargeCategoryId, extraFields = {}) {
    const tag = 'GoodsDepositRecharge';
    const timeData = getTimeRandom();

    // 动态获取当前租户前台域名，拼接 returnUrl / urlInfo（商品方式非 Local，用默认顺序）
    const tenantIdStr = __ENV.TENANT_ID || ENV_CONFIG.TENANTID;
    const currentEnv = getEnvByTenantId(tenantIdStr);
    const frontBaseUrl = currentEnv.BASE_DESK_URL || 'https://arplatsaassit4.club';

    const requestData = {
        rechargeCategoryId: rechargeCategoryId,
        rechargeGoodsId: rechargeGoodsId,
        returnUrl: `${frontBaseUrl}/#/main`,
        urlInfo: `${frontBaseUrl},status/rechargeStatus`,
        vendorId: 0,
        language: timeData.language,
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp,
        ...extraFields
    };

    if (token) {
        httpClient.setAuthToken(token);
    }

    const response = httpClient.post(
        apiGoodsDepositRecharge,
        requestData,
        { params: { tags: { type: tag, name: `${tag}_request` } } },
        true // isDesk
    );

    if (!response || !response.body) {
        console.error(`[${tag}] 商品充值请求失败: 无响应体`);
        return null;
    }

    try {
        return typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
    } catch (e) {
        console.error(`[${tag}] 响应体解析失败: ${e.message}`);
        return null;
    }
}

/**
 * 生成12位随机数字字符串（transactionId）
 * @returns {string}
 */
function generate12DigitTransactionId() {
    let result = '';
    for (let i = 0; i < 12; i++) {
        result += Math.floor(Math.random() * 10);
    }
    return result;
}

/**
 * 生成随机银行卡号（18位数字）
 * @returns {string}
 */
export function generateRandomAccountNo() {
    let result = '';
    for (let i = 0; i < 18; i++) {
        result += Math.floor(Math.random() * 10);
    }
    return result;
}

/**
 * 生成随机开户名（3-8位随机大写字母）
 * @returns {string}
 */
export function generateRandomHolderName() {
    const len = 3 + Math.floor(Math.random() * 6); // 3~8
    let result = '';
    for (let i = 0; i < len; i++) {
        result += String.fromCharCode(65 + Math.floor(Math.random() * 26));
    }
    return result;
}

/**
 * 生成64位随机十六进制字符串（LocalUSDT transactionId）
 * 符合正则 ^[0-9a-fA-F]{64}$
 * @returns {string}
 */
export function generateUsdtTransactionId() {
    const chars = '0123456789abcdef';
    let result = '';
    for (let i = 0; i < 64; i++) {
        result += chars[Math.floor(Math.random() * 16)];
    }
    return result;
}

/**
 * 提交本地充值凭证 (SubmitCertificate)
 * 用于 LocalEWallet / LocalBankCard 通道
 * - LocalEWallet: 第一次传空字符串，失败重试传12位随机数字
 * - LocalBankCard: 直接传12位随机数字，无需重试
 * @param {string} token - 前台用户 token
 * @param {string} orderNo - 订单号
 * @param {number} createTime - 订单创建时间 (毫秒时间戳)
 * @param {string} transactionId - 交易ID（LocalEWallet 传 ""，LocalBankCard 传随机12位）
 * @param {number} maxRetries - 最大重试次数，默认2次（LocalBankCard 传1即可）
 * @returns {object|null}
 */
export function submitCertificate(token, orderNo, createTime, transactionId = "", maxRetries = 2) {
    const tag = 'SubmitCertificate';

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const timeData = getTimeRandom();

        // 第一次使用传入的 transactionId（通常为空），后续重试使用12位随机数字
        const currentTransactionId = attempt === 1 ? transactionId : generate12DigitTransactionId();

        const payload = {
            orderNo: orderNo,
            createTime: createTime,
            transactionId: currentTransactionId,
            language: timeData.language,
            random: timeData.random,
            signature: '',
            timestamp: timeData.timestamp
        };

        console.log(`[${tag}] 第${attempt}次提交凭证，transactionId: "${currentTransactionId}"`);

        if (token) {
            httpClient.setAuthToken(token);
        }

        const response = httpClient.post(
            apiSubmitCertificate,
            payload,
            {
                params: {
                    tags: { type: tag, name: `${tag}_request_${attempt}` }
                }
            },
            true // isDesk
        );

        if (!response || !response.body) {
            console.error(`[${tag}] 第${attempt}次提交失败: 无响应体`);
            if (attempt < maxRetries) {
                console.log(`[${tag}] 准备重试...`);
                continue;
            }
            return null;
        }

        let parsedBody = null;
        try {
            parsedBody = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
        } catch (e) {
            console.error(`[${tag}] 第${attempt}次响应体解析失败: ${e.message}`);
            if (attempt < maxRetries) {
                console.log(`[${tag}] 准备重试...`);
                continue;
            }
            return null;
        }

        // 检查响应是否成功
        if (parsedBody && (parsedBody.code === 0 || parsedBody.msgCode === 0)) {
            console.log(`[${tag}] ✅ 第${attempt}次提交成功`);
            return parsedBody;
        } else {
            console.warn(`[${tag}] 第${attempt}次提交返回错误: code=${parsedBody.code}, msgCode=${parsedBody.msgCode}, msg=${parsedBody.msg}`);
            if (attempt < maxRetries) {
                console.log(`[${tag}] 准备使用随机 transactionId 重试...`);
                continue;
            }
            return parsedBody; // 最后一次尝试，返回结果即使失败
        }
    }

    return null;
}
