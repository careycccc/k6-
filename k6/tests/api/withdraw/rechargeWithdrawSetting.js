/**
 * 充值/提现相关后台配置项（钱包绑定唯一性开关等）
 *
 * 统一走 /api/RechargeWithdrawSetting/UpdateSetting，用 settingKey 区分具体配置项，
 * value1 传 "1"/"0" 控制开启/关闭（2026-11-03 实测确认，银行卡唯一性开启已验证成功）。
 */

import { check } from 'k6';
import { sendRequest } from '../common/request.js';

const TAG = 'RechargeWithdrawSetting';

// 2026-12-23 命名/质量改造：本文件是后台配置开关的API封装（库函数，非独立脚本），被
// usdtWithdrawLimitVerify.js/walletUniquenessVerify.js/bindCountLimitVerify.js 等多个
// 验证脚本依赖。这里补的是"配置写入接口调用成功"基础健康检查，不是业务判定——配置是否
// 真正生效由调用方自己的验证脚本去查询确认。

/** 四种绑定唯一性开关对应的 settingKey */
export const UNIQUE_SETTING_KEY = {
    bank: 'IsBindBankUnique',
    usdt: 'IsBindUSDTUnique',
    ewallet: 'IsBindEWalletUnique',
    upi: 'IsBindUPIUnique'
};

/**
 * 更新单个配置项
 * @param {string} adminToken
 * @param {string} settingKey - 如 'IsBindBankUnique'
 * @param {boolean} enabled - true=开启(value1:"1")，false=关闭(value1:"0")
 * @param {boolean} [forceTenant=false] - 强制走商户自己的域名，不套集团路由（2026-11-19
 *   新增，默认false不影响现有调用方）。集团token对这类后台配置写接口是否有权限未逐一
 *   验证，但商户自己的管理员token对自己商户的配置理应有完整权限，改传true更安全。
 * @returns {boolean}
 */
export function updateRechargeWithdrawSetting(adminToken, settingKey, enabled, forceTenant = false) {
    const payload = { settingKey, value1: enabled ? '1' : '0' };
    const res = sendRequest(payload, '/api/RechargeWithdrawSetting/UpdateSetting', TAG, false, adminToken, forceTenant);
    const ok = res && res.msgCode === 0;
    check(res, { [`[${TAG}] 更新${settingKey}应成功`]: () => ok });
    if (!ok) {
        console.error(`[${TAG}] ❌ 更新失败 settingKey=${settingKey} enabled=${enabled}: ${JSON.stringify(res)}`);
        return false;
    }
    console.log(`[${TAG}] ✅ ${settingKey} 已设为 ${enabled ? '开启' : '关闭'}`);
    return true;
}

/**
 * 设置银行卡绑定唯一性开关
 * @param {string} adminToken
 * @param {boolean} enabled
 * @param {boolean} [forceTenant=false] - 同 updateRechargeWithdrawSetting 的 forceTenant
 */
export function setBankUniqueness(adminToken, enabled, forceTenant = false) {
    return updateRechargeWithdrawSetting(adminToken, UNIQUE_SETTING_KEY.bank, enabled, forceTenant);
}

/** 设置USDT地址绑定唯一性开关 */
export function setUsdtUniqueness(adminToken, enabled, forceTenant = false) {
    return updateRechargeWithdrawSetting(adminToken, UNIQUE_SETTING_KEY.usdt, enabled, forceTenant);
}

/** 设置电子钱包绑定唯一性开关 */
export function setEWalletUniqueness(adminToken, enabled, forceTenant = false) {
    return updateRechargeWithdrawSetting(adminToken, UNIQUE_SETTING_KEY.ewallet, enabled, forceTenant);
}

/** 设置UPI绑定唯一性开关 */
export function setUpiUniqueness(adminToken, enabled, forceTenant = false) {
    return updateRechargeWithdrawSetting(adminToken, UNIQUE_SETTING_KEY.upi, enabled, forceTenant);
}

/** "前N次提现禁用USDT"开关对应的 settingKey（2026-12-17 新增需求） */
export const USDT_WITHDRAW_LIMIT_KEY = 'IsLimitUSDTWithdrawBySuccessCount';

/**
 * 设置"前N次提现禁用USDT"开关
 *
 * 和其它开关不同：开启时除了 value1="1"，还要带 value2=N（禁用次数）。后台页面上
 * N 的输入框标了"正整数，1-99"，但 2026-12-17 实测确认后端只真正校验了"必须是
 * 正整数(>=1)"，value2=100（超过UI标注的上限）一样会设置成功——这不是本函数的
 * bug，是后端本身没有卡上限，调用方如果传了>99的值也会被后端接受。
 *
 * @param {string} adminToken
 * @param {boolean} enabled - true=开启，false=关闭
 * @param {number} [n] - 禁用次数，enabled=true 时必填（整数>=1）
 * @param {boolean} [forceTenant=false] - 同 updateRechargeWithdrawSetting
 * @returns {boolean}
 */
export function setUsdtWithdrawLimitBySuccessCount(adminToken, enabled, n, forceTenant = false) {
    const tag = 'RechargeWithdrawSetting';
    if (enabled && (n === undefined || n === null)) {
        console.error(`[${tag}] ❌ 开启 ${USDT_WITHDRAW_LIMIT_KEY} 时必须传 n(禁用次数)`);
        return false;
    }
    const payload = { settingKey: USDT_WITHDRAW_LIMIT_KEY, value1: enabled ? '1' : '0' };
    if (enabled) payload.value2 = String(n);
    const res = sendRequest(payload, '/api/RechargeWithdrawSetting/UpdateSetting', tag, false, adminToken, forceTenant);
    const ok = res && res.msgCode === 0;
    check(res, { [`[${tag}] 设置USDT提现限制应成功`]: () => ok });
    if (!ok) {
        console.error(`[${tag}] ❌ 设置USDT提现限制失败 enabled=${enabled} n=${n}: ${JSON.stringify(res)}`);
        return false;
    }
    console.log(`[${tag}] ✅ USDT提现限制已设为 ${enabled ? `开启(N=${n})` : '关闭'}`);
    return true;
}
