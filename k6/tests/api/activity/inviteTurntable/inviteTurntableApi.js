/**
 * 邀请转盘API函数
 * 封装所有邀请转盘相关的API调用
 */

import { sleep } from 'k6';
import { sendRequest } from '../../common/request.js';
import { httpClient } from '../../../../libs/http/client.js';
import { getTimeRandom } from '../../../utils/utils.js';

/**
 * 获取邀请转盘配置
 * @param {string} adminToken - 管理员token
 * @returns {object} { success: boolean, config: object, isOpen: boolean, cashToMainWallet: boolean, autoRotate: boolean }
 */
export function getInvitedWheelConfig(adminToken, forceTenant = true) {
    console.log(`[GetInvitedWheelConfig] 获取邀请转盘配置...`);

    const api = '/api/InvitedWheel/GetConfig';
    const timeData = getTimeRandom();
    const payload = {
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, { forceTenant }, false);

        if (!response || !response.body) {
            console.error('[GetInvitedWheelConfig] 响应为空');
            return { success: false };
        }

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            console.error(`[GetInvitedWheelConfig] 获取配置失败: ${parsedBody?.msg || '未知错误'}`);
            return { success: false };
        }

        const data = parsedBody.data;
        const isOpen = data.isOpenInvitedWheel?.value1 === '1';
        const cashToMainWallet = data.isInvitedWheelCashToMainWallet?.value1 === '1';
        const autoRotate = data.inviteAutoRotate?.value1 === '1';

        console.log(`[GetInvitedWheelConfig] ✅ 获取配置成功`);
        console.log(`[GetInvitedWheelConfig] 活动开关: ${isOpen ? '开启' : '关闭'}`);
        console.log(`[GetInvitedWheelConfig] 提现方式: ${cashToMainWallet ? '主钱包' : '银行卡'}`);
        console.log(`[GetInvitedWheelConfig] 自动旋转: ${autoRotate ? '开启' : '关闭'}`);

        return {
            success: true,
            config: data,
            isOpen: isOpen,
            cashToMainWallet: cashToMainWallet,
            autoRotate: autoRotate
        };

    } catch (error) {
        console.error(`[GetInvitedWheelConfig] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 更新邀请转盘配置
 * @param {string} adminToken - 管理员token
 * @param {string} settingKey - 配置键
 * @param {string} value1 - 配置值
 * @returns {object} { success: boolean }
 */
export function updateInvitedWheelConfig(adminToken, settingKey, value1, forceTenant = true) {
    console.log(`[UpdateInvitedWheelConfig] 更新配置：${settingKey} = ${value1}`);

    const api = '/api/InvitedWheel/UpdateConfig';
    const timeData = getTimeRandom();
    const payload = {
        settingKey: settingKey,
        value1: value1,
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(adminToken);
        const response = httpClient.post(api, payload, { forceTenant }, false);

        if (!response || !response.body) {
            console.error('[UpdateInvitedWheelConfig] 响应为空');
            return { success: false };
        }

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody || parsedBody.msgCode !== 0) {
            console.error(`[UpdateInvitedWheelConfig] 更新配置失败: ${parsedBody?.msg || '未知错误'}`);
            return { success: false };
        }

        console.log(`[UpdateInvitedWheelConfig] ✅ 配置更新成功: ${settingKey} = ${value1}`);
        return { success: true };

    } catch (error) {
        console.error(`[UpdateInvitedWheelConfig] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 点击4个礼物盒（开启邀请转盘）
 * @param {string} userToken - 用户token
 * @returns {object} { success: boolean, isFirstInvitedWheel: boolean }
 */
export function clickSpinInvitedWheel(userToken) {
    console.log(`[ClickSpinInvitedWheel] 点击礼物盒...`);

    const api = '/api/Activity/SpinInvitedWheel';
    const payload = {};

    try {
        const response = sendRequest(payload, api, 'ClickSpinInvitedWheel', true, userToken);

        if (!response) {
            console.error('[ClickSpinInvitedWheel] 响应为空');
            return { success: false };
        }

        // 检查响应格式
        let data = null;
        if (response.data !== undefined) {
            data = response.data;
        } else if (response.isFirstInvitedWheel !== undefined) {
            data = response;
        }

        if (!data) {
            console.error('[ClickSpinInvitedWheel] 无法解析响应数据');
            return { success: false };
        }

        const isFirstInvitedWheel = data.isFirstInvitedWheel || false;
        console.log(`[ClickSpinInvitedWheel] ✅ 成功，isFirstInvitedWheel: ${isFirstInvitedWheel}`);

        return {
            success: true,
            isFirstInvitedWheel: isFirstInvitedWheel
        };

    } catch (error) {
        console.error(`[ClickSpinInvitedWheel] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 点击分享链接，获取邀请码
 * @param {string} userToken - 用户token
 * @returns {object} { success: boolean, inviteCode: string }
 */
export function clickShareLink(userToken) {
    console.log(`[ClickShareLink] 获取邀请链接...`);

    const api = '/api/Activity/GetUserInviteLinkAddress';
    const payload = {};

    try {
        const response = sendRequest(payload, api, 'ClickShareLink', true, userToken);

        if (!response) {
            console.error('[ClickShareLink] 响应为空');
            return { success: false };
        }

        // 检查响应格式
        let data = null;
        if (response.data !== undefined) {
            data = response.data;
        } else if (response.inviteCode !== undefined) {
            data = response;
        }

        if (!data || !data.inviteCode) {
            console.error('[ClickShareLink] 无法获取邀请码');
            return { success: false };
        }

        const inviteCode = data.inviteCode;
        console.log(`[ClickShareLink] ✅ 成功，邀请码: ${inviteCode}`);

        return {
            success: true,
            inviteCode: inviteCode
        };

    } catch (error) {
        console.error(`[ClickShareLink] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 旋转转盘（带重试逻辑）
 * @param {string} userToken - 用户token
 * @param {number} maxRetries - 最大重试次数（默认3次）
 * @returns {object} { success: boolean, prizeAmount: number, isWin: boolean }
 */
export function clickSpinningTurntable(userToken, maxRetries = 3) {
    console.log(`[ClickSpinningTurntable] 旋转转盘...`);

    const api = '/api/Activity/SpinInvitedWheel';
    const payload = {};

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const response = sendRequest(payload, api, 'ClickSpinningTurntable', true, userToken);

            if (!response) {
                console.error('[ClickSpinningTurntable] 响应为空');

                // 如果还有重试次数，继续重试
                if (attempt < maxRetries) {
                    console.log(`[ClickSpinningTurntable] 等待3秒后重试 (${attempt}/${maxRetries})...`);
                    sleep(3);
                    continue;
                }

                return { success: false };
            }

            // 检查是否是"Too frequent access"错误
            if (response.msgCode === 13 || (response.msg && response.msg.includes('Too frequent access'))) {
                console.warn(`[ClickSpinningTurntable] 访问过于频繁 (${attempt}/${maxRetries})`);

                // 如果还有重试次数，等待后重试
                if (attempt < maxRetries) {
                    console.log(`[ClickSpinningTurntable] 等待3秒后重试...`);
                    sleep(3);
                    continue;
                }

                console.error('[ClickSpinningTurntable] 达到最大重试次数，仍然访问过于频繁');
                return { success: false, error: 'Too frequent access' };
            }

            // 检查响应格式
            let data = null;
            if (response.data !== undefined) {
                data = response.data;
            } else if (response.prizeAmount !== undefined) {
                data = response;
            }

            if (!data) {
                console.error('[ClickSpinningTurntable] 无法解析响应数据');

                // 如果还有重试次数，继续重试
                if (attempt < maxRetries) {
                    console.log(`[ClickSpinningTurntable] 等待3秒后重试 (${attempt}/${maxRetries})...`);
                    sleep(3);
                    continue;
                }

                return { success: false };
            }

            const prizeAmount = data.prizeAmount || 0;
            const isWin = data.isWin || false;
            console.log(`[ClickSpinningTurntable] ✅ 成功，金额: ${prizeAmount}, 中奖: ${isWin}`);

            return {
                success: true,
                prizeAmount: prizeAmount,
                isWin: isWin
            };

        } catch (error) {
            console.error(`[ClickSpinningTurntable] 异常: ${error.message}`);

            // 如果还有重试次数，继续重试
            if (attempt < maxRetries) {
                console.log(`[ClickSpinningTurntable] 等待3秒后重试 (${attempt}/${maxRetries})...`);
                sleep(3);
                continue;
            }

            return { success: false };
        }
    }

    // 理论上不会到这里，但为了安全起见
    return { success: false };
}

/**
 * 获取用户邀请转盘信息（总金额）
 * @param {string} userToken - 用户token
 * @returns {object} { success: boolean, totalPrizeAmount: number, userWheelAmount: number }
 */
export function getUserInvitedWheelInfo(userToken) {
    console.log(`[GetUserInvitedWheelInfo] 获取转盘信息...`);

    const api = '/api/Activity/GetUserInvitedWheelInfo';
    const payload = {};

    try {
        const response = sendRequest(payload, api, 'GetUserInvitedWheelInfo', true, userToken);

        if (!response) {
            console.error('[GetUserInvitedWheelInfo] 响应为空');
            return { success: false };
        }

        // 检查响应格式
        let data = null;
        if (response.data !== undefined) {
            data = response.data;
        } else if (response.invitedWheelTotalPrizeAmount !== undefined) {
            data = response;
        }

        if (!data) {
            console.error('[GetUserInvitedWheelInfo] 无法解析响应数据');
            return { success: false };
        }

        const totalPrizeAmount = data.invitedWheelTotalPrizeAmount || 0;
        const userWheelAmount = data.userInvitedWheelAmount || 0;

        console.log(`[GetUserInvitedWheelInfo] ✅ 成功，总金额: ${totalPrizeAmount}, 已旋转金额: ${userWheelAmount}`);

        return {
            success: true,
            totalPrizeAmount: totalPrizeAmount,
            userWheelAmount: userWheelAmount
        };

    } catch (error) {
        console.error(`[GetUserInvitedWheelInfo] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 点击提现按钮
 * @param {number} amount - 提现金额
 * @param {string} userToken - 用户token
 * @returns {object} { success: boolean }
 */
export function clickWheelWithdraw(amount, userToken) {
    console.log(`[ClickWheelWithdraw] 提现，金额: ${amount}`);

    const api = '/api/Activity/SumitInvitedWheelWithdraw';
    const timeData = getTimeRandom();
    const payload = {
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp,
        amount: amount
    };

    try {
        httpClient.setAuthToken(userToken);
        const response = httpClient.post(api, payload, {}, true);

        if (!response || !response.body) {
            console.error('[ClickWheelWithdraw] 响应为空');
            return { success: false };
        }

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody) {
            console.error('[ClickWheelWithdraw] 无法解析响应');
            return { success: false };
        }

        const statusCode = parsedBody.code !== undefined ? parsedBody.code : parsedBody.msgCode;
        const msg = parsedBody.msg;

        console.log(`[ClickWheelWithdraw] 响应: code=${statusCode}, msg=${msg}`);

        // 检查业务状态码
        if (statusCode === 0 || msg === 'Succeed') {
            console.log(`[ClickWheelWithdraw] ✅ 提现成功，金额: ${amount}`);
            return { success: true };
        } else {
            console.error(`[ClickWheelWithdraw] 提现失败: code=${statusCode}, msg=${msg}`);
            return { success: false, code: statusCode, msg: msg };
        }

    } catch (error) {
        console.error(`[ClickWheelWithdraw] 异常: ${error.message}`);
        return { success: false };
    }
}

/**
 * 提现到外部钱包(银行卡/USDT/电子钱包等)——区别于 clickWheelWithdraw(提现到主钱包)。
 * 2026-12-17新增：当后台 IsInvitedWheelCashToMainWallet=0(不提现到主钱包，直接提
 * 现到外部钱包)时，实测抓包确认 SumitInvitedWheelWithdraw 的payload要多带一个
 * withdrawWalletInfo 字段 {walletId, withdrawType, withdrawCategoryId, withdrawPassword}，
 * 跟常规提现 /api/Withdraw/WithdrawApply 的钱包信息字段结构一致，只是外层多包了一层
 * withdrawWalletInfo、换了个接口名。此前项目里所有调用点(含 clickWheelWithdraw 本身)
 * 都只测过 =1(提现到主钱包)这条分支，没有任何代码覆盖过这个字段，故新增而非改造
 * clickWheelWithdraw，避免影响现有十几处调用方。
 *
 * ⚠️ 2026-12-17实测踩坑：底层 httpClient 的自动签名(SignatureUtil.calculateSignature，
 * libs/utils/signature.js)只对payload顶层字段按key字母序排序后再JSON.stringify，
 * 不会递归排序嵌套对象内部的字段——而后端对 withdrawWalletInfo 这个嵌套对象的签名
 * 校验，要求其内部字段也必须严格按字母序排列(walletId < withdrawCategoryId <
 * withdrawPassword < withdrawType)，顺序错了会直接报 msgCode:3 "Wrong signature"
 * (不是什么别的业务错误，就是纯签名校验失败)。用一次性探针脚本实测确认：按原始
 * 直觉顺序{walletId,withdrawType,withdrawCategoryId,withdrawPassword}必定报
 * Wrong signature；改成字母序{walletId,withdrawCategoryId,withdrawPassword,
 * withdrawType}、withdrawCategoryId保持数字类型(不要转字符串，同样实测确认转字符串
 * 依然签名失败)，才能通过签名校验(验证时改用一个空转盘账户发真实请求，拿到的是业务层
 * msgCode:502 "The data does not exist"——不再是签名错误，是"没有可提现的转盘奖金"
 * 这个符合预期的后续业务报错，证明签名已经校验通过)。所以这里 withdrawWalletInfo
 * 对象字面量的字段书写顺序不是随手写的，不能"顺手"改成更符合直觉的顺序。
 *
 * 返回里保留原始 code/msgCode/msg（不像 clickWheelWithdraw 那样简化成单一布尔值），
 * 调用方需要精确判断是不是"USDT提现限制"拦截(msgCode===10070)还是其它失败原因。
 *
 * @param {number} amount 提现金额
 * @param {string} userToken 用户token
 * @param {string} walletId 钱包ID(addFrontUsdt/addFrontBankCard等绑定后返回的walletId)
 * @param {string} withdrawType 'USDT'/'BankCard'/...
 * @param {number} withdrawCategoryId 提现分类ID(需用 getWithdrawBasicInfo 动态查询，不能硬编码；
 *   保持数字类型，不要转字符串)
 * @param {string} withdrawPassword 提现密码
 * @returns {object} { success, code, msgCode, msg }
 */
export function clickWheelWithdrawToExternalWallet(amount, userToken, walletId, withdrawType, withdrawCategoryId, withdrawPassword) {
    console.log(`[ClickWheelWithdrawToExternalWallet] 提现到外部钱包，金额: ${amount}, 渠道: ${withdrawType}`);

    const api = '/api/Activity/SumitInvitedWheelWithdraw';
    const timeData = getTimeRandom();
    const payload = {
        random: timeData.random,
        language: timeData.language,
        signature: '',
        timestamp: timeData.timestamp,
        amount,
        // 字段顺序必须是字母序(walletId/withdrawCategoryId/withdrawPassword/withdrawType)，
        // 见上面的踩坑注释，不要"顺手"调整
        withdrawWalletInfo: { walletId, withdrawCategoryId, withdrawPassword, withdrawType }
    };

    try {
        httpClient.setAuthToken(userToken);
        const response = httpClient.post(api, payload, {}, true);

        if (!response || !response.body) {
            console.error('[ClickWheelWithdrawToExternalWallet] 响应为空');
            return { success: false };
        }

        let parsedBody;
        if (typeof response.body === 'string') {
            parsedBody = JSON.parse(response.body);
        } else {
            parsedBody = response.body;
        }

        if (!parsedBody) {
            console.error('[ClickWheelWithdrawToExternalWallet] 无法解析响应');
            return { success: false };
        }

        const { code, msgCode, msg } = parsedBody;
        console.log(`[ClickWheelWithdrawToExternalWallet] 响应: code=${code} msgCode=${msgCode} msg=${msg}`);

        return { success: code === 0 && msgCode === 0, code, msgCode, msg };

    } catch (error) {
        console.error(`[ClickWheelWithdrawToExternalWallet] 异常: ${error.message}`);
        return { success: false };
    }
}
