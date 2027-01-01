/**
 * 测试账号提现模拟出款 —— 账号创建 / 登录 / 反查 API 封装
 *
 * 真实接口来源：2026-12-31 用户直接提供的 AddUsers 请求/响应原文：
 *   请求 {"addUserList":[{"account":"911231199721","userType":1,"password":"qwer1234",
 *        "remark":"测试账号001","registerType":1}]}
 *   响应 {"data":[],"msgParameters":null,"code":0,"msg":"Succeed","msgCode":0}
 * 注意 data 是空数组——AddUsers 成功不会直接返回新建用户的 userId，必须再用
 * GetPageList 按 account 反查一次（跟 autoWithdrawFullVerify.js 里 getUserListItem()
 * 的反查模式一致）。
 *
 * userType 就是账号类型字段：1=测试账号（本次用户给出的真实 payload），0=正式账号
 * （项目里 collect-tagged-users.js / auditG3Verify.js 等既有脚本用
 * GetPageList({userType:[0]}) 过滤正式会员，与本次新信息互相印证，不是本文件自行假设）。
 *
 * 签名机制说明：tenantRequest() 内部会自动补 random/language/timestamp/signature
 * （见 libs/http/tenantRequest.js），本文件不需要也不应该手写签名。
 */

import { check, sleep } from 'k6';
import { tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { generateCryptoRandomString } from '../../../utils/utils.js';

const TAG = 'TestAccountApi';

/**
 * 后台创建测试账号（/api/Users/AddUsers）
 * @param {string} adminToken 后台管理员 token
 * @param {string} account 账号（手机号格式，含区号）
 * @param {string} [password='qwer1234']
 * @param {string} [remark='测试账号模拟提现-k6自动化']
 * @param {string|null} [tenantId=null]
 * @param {boolean} [forceTenant=false]
 * @returns {{ok:boolean, raw:object}}
 */
export function addTestUser(adminToken, account, password = 'qwer1234', remark = '测试账号模拟提现-k6自动化', tenantId = null, forceTenant = false) {
    const api = '/api/Users/AddUsers';
    const tag = `${TAG}.AddTestUser`;

    const payload = {
        addUserList: [
            { account, userType: 1, password, remark, registerType: 1 }
        ]
    };

    console.log(`[${tag}] 创建测试账号: ${account}`);
    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, tenantId, forceTenant });

    const ok = response && response.msgCode === 0;
    check(response, { [`[${tag}] 创建测试账号应成功`]: () => ok });
    if (!ok) {
        console.error(`[${tag}] ❌ 创建测试账号失败: ${account}`, JSON.stringify(response));
    } else {
        console.log(`[${tag}] ✅ 创建测试账号成功: ${account}`);
    }

    return { ok, raw: response };
}

/**
 * 按 account 精确反查用户信息（创建后用于拿 userId，因为 AddUsers 的 data 恒为空数组）。
 * 带重试——新注册/新创建账号不会立即出现在 GetPageList 结果里（项目既有踩坑记录，
 * 见 usdtWithdrawLimitVerify.js 的 getUserId 同款重试模式），实测确认 AddUsers 创建
 * 测试账号同样存在这个延迟。
 * @param {string} adminToken
 * @param {string} account
 * @param {string|null} [tenantId=null]
 * @param {boolean} [forceTenant=false]
 * @param {number} [retries=4]
 * @returns {object|null} GetPageList 返回的用户列表项（含 userId、account、userType 等）
 */
export function findUserByAccount(adminToken, account, tenantId = null, forceTenant = false, retries = 4) {
    const api = '/api/Users/GetPageList';
    const tag = `${TAG}.FindUserByAccount`;

    const payload = { account, pageNo: 1, pageSize: 20, orderBy: 'Desc' };

    for (let i = 0; i <= retries; i++) {
        const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, tenantId, forceTenant });

        const ok = response && response.msgCode === 0;
        if (!ok) {
            console.error(`[${tag}] ❌ 查询用户请求失败(第${i + 1}次): ${account}`, JSON.stringify(response));
        } else {
            const list = (response.data && response.data.list) || [];
            const user = list.find(u => u.account === account) || list[0];
            if (user) {
                check(response, { [`[${tag}] 查询用户应成功`]: () => true });
                console.log(`[${tag}] ✅ 反查到用户: account=${user.account} userId=${user.userId} userType=${user.userType}`);
                return user;
            }
        }
        if (i < retries) {
            console.warn(`[${tag}] 账号${account}暂时查不到(第${i + 1}次)，2s后重试`);
            sleep(2);
        }
    }

    check(null, { [`[${tag}] 查询用户应成功`]: () => false });
    console.error(`[${tag}] ❌ 账号${account}连续${retries + 1}次都查不到，放弃`);
    return null;
}

/**
 * 前台密码登录（/api/Home/Login），测试账号创建后走和正式账号完全相同的登录接口
 * @param {string} userName 账号
 * @param {string} [password='qwer1234']
 * @param {string|null} [tenantId=null]
 * @returns {{ok:boolean, token:(string|null), raw:*}}
 */
export function loginFrontendUser(userName, password = 'qwer1234', tenantId = null) {
    const api = '/api/Home/Login';
    const tag = `${TAG}.LoginFrontendUser`;

    const payload = {
        userName,
        password,
        loginType: 'Mobile',
        deviceId: '',
        browserId: generateCryptoRandomString(32),
        packageName: ''
    };

    const response = tenantRequest(api, payload, { isDesk: true, tenantId });

    // 和项目里其它登录封装一致：成功时 data.token 是真正的 token 字段
    const token = response && response.data && response.data.token ? response.data.token : null;
    const ok = !!token;
    check(response, { [`[${tag}] 登录应成功`]: () => ok });
    if (!ok) {
        console.error(`[${tag}] ❌ 登录失败: ${userName}`, JSON.stringify(response));
        return { ok: false, token: null, raw: response };
    }

    console.log(`[${tag}] ✅ 登录成功: ${userName}`);
    return { ok: true, token, raw: response };
}

/**
 * 一步到位：创建测试账号 + 反查 userId + 前台登录，供每个用例函数开头调用
 * （"一个测试用例一个全新测试账号"，所以每次都新建，不传入已有 account）
 * @param {string} adminToken 后台管理员 token
 * @param {string} account 全新生成的账号（调用方负责保证唯一，不在本函数内生成）
 * @param {string} [password='qwer1234']
 * @param {string} [remark='测试账号模拟提现-k6自动化']
 * @param {string|null} [tenantId=null]
 * @param {boolean} [forceTenant=false]
 * @returns {{ok:boolean, account:string, userId:(number|null), token:(string|null)}}
 */
export function setupTestAccount(adminToken, account, password = 'qwer1234', remark = '测试账号模拟提现-k6自动化', tenantId = null, forceTenant = false) {
    const tag = `${TAG}.SetupTestAccount`;

    const createResult = addTestUser(adminToken, account, password, remark, tenantId, forceTenant);
    if (!createResult.ok) {
        return { ok: false, account, userId: null, token: null };
    }

    const user = findUserByAccount(adminToken, account, tenantId, forceTenant);
    if (!user) {
        console.error(`[${tag}] ❌ 创建成功但反查不到用户: ${account}`);
        return { ok: false, account, userId: null, token: null };
    }

    const loginResult = loginFrontendUser(account, password, tenantId);
    if (!loginResult.ok) {
        console.error(`[${tag}] ❌ 创建+反查成功但前台登录失败: ${account}`);
        return { ok: false, account, userId: user.userId, token: null };
    }

    console.log(`[${tag}] ✅ 测试账号就绪: account=${account} userId=${user.userId} userType=${user.userType}`);
    return { ok: true, account, userId: user.userId, token: loginResult.token };
}
