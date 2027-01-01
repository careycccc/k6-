/**
 * VIP等级配置查询/更新（后台接口）
 *
 * 2027-01-01 用户提供真实抓包新增，服务 testAccountSimulateWithdraw TC5 扩展场景
 * （超限额/超每日次数校验一致）。
 *
 * ⚠️ 这是全局/租户级配置：改的是"某个VIP等级"，不是"某个会员"——会影响该租户下所有
 * 处于这个VIP等级的正式会员！调用方必须遵守"先查原始完整配置 → 记录 → 改 → 测试 →
 * finally块里无条件恢复原值"的闭环，不能测完就把改过的值留在后台。
 *
 * 项目里已有 ../activity/signin/freeWeeklySuite/vipProgressHelper.js 的
 * getVipLevelConfig()，但它只裁剪返回了 {level, recharges, betCode} 三个字段，不满足
 * "改两个字段、其余字段原样回传"的要求，所以本文件的查询函数不做任何裁剪，直接返回
 * /api/VipLevel/GetVipLevelConfig 的完整原始数组。
 */

import { tenantRequest } from '../../../libs/http/tenantRequest.js';

const TAG = 'VipLevelApi';

/**
 * 查某商户VIP等级的完整原始配置数组(不裁剪任何字段)。
 * @param {string} adminToken
 * @param {string|number} tenantId
 * @param {boolean} [forceTenant=false] 默认走集团路由，和项目里 lockVipLevel/
 *   unlockVipLevel 的默认值保持一致；如果集团token对这个写接口没权限(报路由/权限类
 *   错误)，调用方自行改传 true 用商户自己的token重试。
 * @returns {Array<object>|null}
 */
export function getVipLevelConfigRaw(adminToken, tenantId, forceTenant = false) {
    const resp = tenantRequest('/api/VipLevel/GetVipLevelConfig', {}, {
        token: adminToken, isDesk: false, tenantId: String(tenantId), forceTenant,
    });
    if (!resp || resp.msgCode !== 0 || !Array.isArray(resp.data)) {
        console.error(`[${TAG}] 查VIP等级配置失败: msgCode=${resp && resp.msgCode} msg=${resp && resp.msg}`);
        return null;
    }
    return resp.data;
}

/**
 * 在 getVipLevelConfigRaw 查到的原始数组里找出指定level对应的完整配置对象。
 * @returns {object|null}
 */
export function findVipLevelConfig(configList, level) {
    return (configList || []).find((c) => Number(c.level) === Number(level)) || null;
}

/**
 * 更新某个VIP等级的完整配置(/api/VipLevel/Update)。levelPayload必须是从
 * getVipLevelConfigRaw查到的完整原始对象(可以在此基础上用展开运算符覆盖个别字段)——
 * 不要自己手拼缺字段的对象，否则会把没提及的升级奖励/打码量返水等规则意外清零。
 * @param {string} adminToken
 * @param {object} levelPayload
 * @param {boolean} [forceTenant=false] 同 getVipLevelConfigRaw
 * @returns {boolean}
 */
export function updateVipLevel(adminToken, levelPayload, forceTenant = false) {
    const resp = tenantRequest('/api/VipLevel/Update', levelPayload, {
        token: adminToken, isDesk: false, forceTenant,
    });
    const ok = !!(resp && resp.msgCode === 0);
    if (!ok) {
        console.error(`[${TAG}] 更新VIP等级level=${levelPayload && levelPayload.level}失败: msgCode=${resp && resp.msgCode} msg=${resp && resp.msg}`);
    }
    return ok;
}
