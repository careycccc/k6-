/**
 * blacklistDeviceSuite/lib/blacklistDeviceApi.js
 * 黑名单设备号扩展(Linear 2300)的拉黑/解除接口封装。接口细节来自用户2026-11-28
 * 两轮真实抓包，完整背景见同目录上一级的 TESTCASES.md 第六节。
 *
 * ⚠️ 安全铁律（TESTCASES.md 开头的红线）：SingleAddUser（关联拉黑）一定会连带把
 * 发起请求时的真实出口IP也拉黑——这是共享测试后台，拉黑了不解除会影响所有人。
 * 本文件的 linkedBlacklistThenReleaseIp() 把"关联拉黑 + 解除IP"包成一个不可拆分
 * 的原子操作，IP值是实时从会员自己的 GetUserDetail.registerIp 读出来的（这就是
 * 本次k6运行的真实出口IP，不依赖任何硬编码常量——历史上见过 91.72.108.2 和
 * 13.213.58.76 两个不同的值，说明这个值确实会变，不能写死）。调用方只需要用这一个
 * 函数，不要单独拆开调 singleAddUser() 再忘记调 deleteSingleBlackIP()。
 */
import { check } from 'k6';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { sendRequest } from '../../../common/request.js';

const TAG = 'BlacklistDeviceApi';

/** 拉黑单条"黑名单设备号"记录（blackContent=设备号或浏览器指纹值本身） */
export function addSingleBlackDevice(adminToken, blackContent) {
    return tenantRequest('/api/BlackUser/AddSingleBlackDevice', { blackContent }, { token: adminToken, isDesk: false });
}

/** 解除单条"黑名单设备号"记录 */
export function deleteSingleBlackDevice(adminToken, blackContent) {
    return tenantRequest('/api/BlackUser/DeleteSingleBlackDevice', { blackContent }, { token: adminToken, isDesk: false });
}

/**
 * 关联拉黑：对会员整体拉黑，一次性把该会员关联的多个黑名单维度写入（含IP）。
 * 单独调用这个函数时，调用方必须自己负责紧跟着解除IP——正常应该优先用下面的
 * linkedBlacklistThenReleaseIp()，不要直接用这个裸函数，除非你很清楚自己在做什么。
 */
export function singleAddUser(adminToken, userId, freezeCategoryType = '1,2,4,6,7,5', remark = '自动化测试-关联拉黑') {
    return tenantRequest('/api/BlackUser/SingleAddUser', { userId, freezeCategoryType, remark }, { token: adminToken, isDesk: false });
}

/** 解除单条"黑名单IP"记录 */
export function deleteSingleBlackIP(adminToken, blackContent) {
    return tenantRequest('/api/BlackUser/DeleteSingleBlackIP', { blackContent }, { token: adminToken, isDesk: false });
}

/**
 * 读取会员当前的注册IP——因为这个会员就是本次k6运行自己注册的，它的registerIp就是
 * 本次运行的真实出口IP，不随后续换设备号/浏览器指纹登录而改变（IP是网络层面的，
 * 和payload里传的deviceId/browserId是两回事）。
 */
export function getUserRealIp(adminToken, userId) {
    const res = sendRequest({ userId }, '/api/Users/GetUserDetail', TAG, false, adminToken);
    if (!res) return null;
    const src = res.registerSourceRsp || {};
    const risk = res.riskControlRsp || {};
    return src.registerIp || (risk.registerIp && risk.registerIp.account) || null;
}

/**
 * 关联拉黑 + 立刻解除IP 的原子操作，所有需要"关联拉黑"的用例都必须走这个函数，
 * 不能裸调 singleAddUser()。
 * @returns {{linkedOk:boolean, ipReleased:boolean, ip:(string|null), linkRes:object, releaseRes:object, reason:string}}
 */
export function linkedBlacklistThenReleaseIp(adminToken, userId, freezeCategoryType = '1,2,4,6,7,5', remark = '自动化测试-关联拉黑') {
    const realIp = getUserRealIp(adminToken, userId);
    if (!realIp) {
        console.error(`[${TAG}] 🚨 关联拉黑前读不到当前真实出口IP(userId=${userId})，为避免漏解除IP，放弃本次关联拉黑操作`);
        return { linkedOk: false, ipReleased: false, ip: null, linkRes: null, releaseRes: null, reason: '读不到当前出口IP，已放弃操作' };
    }

    const linkRes = singleAddUser(adminToken, userId, freezeCategoryType, remark);
    const linkedOk = !!(linkRes && linkRes.msgCode === 0);
    check(linkRes, { [`[${TAG}] 关联拉黑应成功`]: () => linkedOk });
    console.log(`[${TAG}] 关联拉黑(userId=${userId}) → ${linkedOk ? '✅成功' : '❌失败'} ${JSON.stringify(linkRes)}`);

    // 不管关联拉黑本身是否成功，都要尝试解除IP——哪怕返回失败，也可能已经部分生效
    // 拉黑了IP，解除这一步不能省、不能因为linkedOk===false就跳过。
    const releaseRes = deleteSingleBlackIP(adminToken, realIp);
    const ipReleased = !!(releaseRes && releaseRes.msgCode === 0);
    // 安全关键判定：这是共享测试环境，IP解除失败会影响所有人，必须计入k6统计，
    // 不能只靠下面的console.error日志文字（容易被忽略）
    check(releaseRes, { [`[${TAG}] 出口IP解除应成功(共享环境安全红线)`]: () => ipReleased });
    if (!ipReleased) {
        console.error(`[${TAG}] 🚨🚨🚨 严重：出口IP(${realIp})解除失败！响应=${JSON.stringify(releaseRes)} —— 这是共享测试环境，请立刻手动去后台检查这个IP是否还被拉黑，不要忽略这条报错！`);
    } else {
        console.log(`[${TAG}] ✅ 出口IP(${realIp})已解除`);
    }

    return { linkedOk, ipReleased, ip: realIp, linkRes, releaseRes, reason: '' };
}
