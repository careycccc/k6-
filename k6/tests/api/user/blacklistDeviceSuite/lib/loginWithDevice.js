/**
 * blacklistDeviceSuite/lib/loginWithDevice.js
 * 支持指定 deviceId(设备号)/browserId(浏览器指纹) 的前台密码登录（/api/Home/Login）。
 *
 * 不复用 k6/tests/api/recharge/rechargeLevel.service.js 的 loginWithPassword——那个
 * 函数把 browserId 写死成随机生成，没开放覆盖参数，且是项目里多处共用的函数，不应该
 * 为了这一个验证套件去改它。这里专门为了验证"指定设备号/浏览器指纹能否登录"这个场景
 * 照着它的payload结构另外写一份，互不影响。
 */
import { sendRequest } from '../../../common/request.js';
import { generateCryptoRandomString } from '../../../../utils/utils.js';

/**
 * 2026-11-28 补充（用户截图+明确说明）：deviceId/browserId 不是"注册时二选一、永久
 * 互斥"——而是：第一次用某个客户端类型登录/注册时才写入那一类的值；只要**后来**用
 * **另一类**客户端类型登录过一次，"注册"那一行就会回填补上那另一类的值（截图实锤：
 * 某会员注册浏览器指纹=4d0c21ed...、注册设备号=165cb0541eaf543b，且注册设备号和
 * 最后登录设备完全相同——说明设备号是后来才登录补上、回填进注册行的，不是注册时就有）。
 * 所以这里 browserId 必须能区分"调用方没传(用随机值兜底，模拟一次普通浏览器登录，
 * 多数用例不关心具体指纹值时用)"和"调用方显式传了空字符串(模拟一次纯设备/App登录，
 * 刻意不带浏览器指纹，用来测试"引入一个全新类型"这类场景)"——不能用参数默认值
 * `browserId=''`一刀切，那样没法区分"真的要传空"和"没传"。所以这里 browserId 不设
 * 默认值，用 `browserId === undefined` 判断调用方是否传了这个参数。
 *
 * @param {string} userName - 手机号账号
 * @param {string} [password='qwer1234']
 * @param {string} [deviceId=''] - 指定设备号，不传则为空字符串
 * @param {string} [browserId] - 指定浏览器指纹；**不传(undefined)**则随机生成32位
 *   （和项目其它登录函数默认行为一致，大多数用例用这个）；**显式传`''`**则真的发送
 *   空字符串、不会被随机值兜底（专门用来模拟"这次登录完全不带浏览器指纹"的场景）
 * @returns {{ok:boolean, token:(string|null), raw:*}}
 */
export function loginWithDevice(userName, password = 'qwer1234', deviceId = '', browserId) {
    const api = '/api/Home/Login';
    const tag = 'BlacklistDeviceLogin';

    const resolvedBrowserId = browserId === undefined ? generateCryptoRandomString(32) : browserId;
    const payload = {
        userName,
        password,
        loginType: 'Mobile',
        deviceId: deviceId || '',
        browserId: resolvedBrowserId,
        packageName: ''
    };

    const response = sendRequest(payload, api, tag, true);

    if (response && typeof response === 'string' && response.length > 10) {
        return { ok: true, token: response, raw: response };
    }
    if (response && response.token) {
        return { ok: true, token: response.token, raw: response };
    }
    return { ok: false, token: null, raw: response };
}
