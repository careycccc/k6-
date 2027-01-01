/**
 * 充值/提现相关后台配置项（钱包绑定唯一性开关等）
 *
 * 统一走 /api/RechargeWithdrawSetting/UpdateSetting，用 settingKey 区分具体配置项，
 * value1 传 "1"/"0" 控制开启/关闭（2026-11-03 实测确认，银行卡唯一性开启已验证成功）。
 */

import { check } from 'k6';
import { sendRequest } from '../common/request.js';

const TAG = 'RechargeWithdrawSetting';

/**
 * 查询全部充值/提现相关后台配置项（2027-01-01 新增，用户提供真实抓包确认；同日实跑
 * 调试脚本确认接口/字段完全准确）。接口：/api/RechargeWithdrawSetting/Get，payload
 * 为空对象。返回值是一个以 settingKey 小驼峰命名的对象集合(如 isNeedWithdrawAmountCode)，
 * 每项形如 {settingKey, settingName, value1, value2}；"1"=开启/是，"0"=关闭/否。
 *
 * ⚠️ 2027-01-01 踩坑修复：sendRequest()(common/request.js 的 testCommonRequest)对"响应体
 * 含 data 字段"的接口会自动拆包直接返回 parsedBody.data 本身，不保留外层 {msgCode, data}
 * 结构(只有响应体不含 data 时才原样返回整个 parsedBody，updateRechargeWithdrawSetting/
 * UpdateSetting 属于这种)。本函数拿到的 res 已经是 data 本身，不能再判 res.msgCode/res.data，
 * 应该直接判断 res 里有没有预期字段(isNeedWithdrawAmountCode)。第一版写成了 res.msgCode===0
 * && res.data，导致永远判定失败，把真实成功的查询结果当成了失败，已用实跑调试脚本定位修复。
 * @param {string} adminToken
 * @param {boolean} [forceTenant=false] - 同 updateRechargeWithdrawSetting 的 forceTenant
 * @returns {object|null}
 */
export function getRechargeWithdrawSetting(adminToken, forceTenant = false) {
    const res = sendRequest({}, '/api/RechargeWithdrawSetting/Get', TAG, false, adminToken, forceTenant);
    const ok = res && typeof res === 'object' && !!res.isNeedWithdrawAmountCode;
    check(res, { [`[${TAG}] 查询配置应成功`]: () => ok });
    if (!ok) {
        console.error(`[${TAG}] ❌ 查询配置失败: ${JSON.stringify(res)}`);
        return null;
    }
    return res;
}

/**
 * 查"提现是否需要打码量"(IsNeedWithdrawAmountCode)开关的当前真实状态。
 * @returns {string|null} '1'=开启 '0'=关闭 null=查不到该配置项
 */
export function getWithdrawAmountCodeRequiredState(adminToken, forceTenant = false) {
    const setting = getRechargeWithdrawSetting(adminToken, forceTenant);
    const item = setting && setting.isNeedWithdrawAmountCode;
    return item ? item.value1 : null;
}

/**
 * 把"提现是否需要打码量"(IsNeedWithdrawAmountCode)开关设成 desiredOn 指定的状态，已经是
 * 目标状态则不发起写请求。2027-01-01 新增：原来只有"确保开启"(服务TC05打码量场景)，
 * 这次新增"超限额/超每日次数"场景(TC05b)需要反过来"确保关闭"，否则打码量规则会和
 * 限额/次数规则互相干扰，验证不出到底是哪条规则在拦截。
 *
 * previousValue 是改动前查到的真实状态('1'/'0'/null)——TC05和TC05b对这个开关要求的
 * 目标状态互相相反，都只应该"测完把开关恢复成自己进来前看到的样子"，不能想当然恢复成
 * 某个固定值，否则两条用例互跑会互相践踏对方依赖的前提条件。
 * @returns {{ok: boolean, wasAlreadyDesired: boolean, previousValue: string|null}}
 */
export function setWithdrawAmountCodeRequired(adminToken, desiredOn, forceTenant = false) {
    const previousValue = getWithdrawAmountCodeRequiredState(adminToken, forceTenant);
    if (previousValue === null) {
        console.error(`[${TAG}] ❌ 查不到 isNeedWithdrawAmountCode 配置项`);
        return { ok: false, wasAlreadyDesired: false, previousValue: null };
    }
    const desiredValue = desiredOn ? '1' : '0';
    if (previousValue === desiredValue) {
        console.log(`[${TAG}] ✅ 打码量开关本来就是${desiredOn ? '开启' : '关闭'}状态(value1=${previousValue})`);
        return { ok: true, wasAlreadyDesired: true, previousValue };
    }
    const updated = updateRechargeWithdrawSetting(adminToken, 'IsNeedWithdrawAmountCode', desiredOn, forceTenant);
    return { ok: updated, wasAlreadyDesired: false, previousValue };
}

/**
 * 确保"提现是否需要打码量"开关处于开启状态(TC05打码量不足场景的前置条件保障)，未开启
 * 则主动开启。保留旧函数名+旧返回字段名(wasAlreadyOn)做向后兼容，内部委托给上面新增的
 * 通用函数 setWithdrawAmountCodeRequired。
 * @returns {{ok: boolean, wasAlreadyOn: boolean}}
 */
export function ensureWithdrawAmountCodeRequired(adminToken, forceTenant = false) {
    const result = setWithdrawAmountCodeRequired(adminToken, true, forceTenant);
    return { ok: result.ok, wasAlreadyOn: result.wasAlreadyDesired };
}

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
