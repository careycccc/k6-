/**
 * 添加用户钱包相关接口 - 多租户版本
 * 支持：银行卡、电子钱包、PIX、USDT、UPI
 */

import { check, sleep } from 'k6';
import { tenantRequest } from '../../../libs/http/tenantRequest.js';
import { randomString as generateRandomString, randomDigits as generateNumberString } from '../../../libs/common/random.js';

// 2026-12-23 命名/质量改造：本文件是绑卡/绑钱包的API封装（库函数，非独立脚本）。
// addUserBank/addUserWallet/addUserPix/addUserUsdt/addUserUpi（走后台
// /api/Users/AddUserWallet）是已知"假成功"接口（msgCode=0但data=13001不落库，
// 见下方373行起的注释和 memory admin-add-wallet-silent-fail）——其中 addUserBank/
// addUserWallet/addUserUsdt 现在已无任何调用方(纯遗留死代码)，addUserPix/addUserUpi
// 仍被 withdraw.test.js 按用户明确要求继续走后台方式调用(见该文件332-334行注释)。
// 这5个函数故意不补 check()：加上 msgCode===0 的健康检查只会制造一个掩盖"不落库"
// 真相的虚假绿色通过，与"覆盖要真实"的要求相悖。真正需要校验"是否真的生效"的地方
// 是 addFrontWithdrawWalletRaw（前台真实落库接口）和 addAllWallets/addAllWalletsByFront
// 里已有的"后台实查确认"逻辑，这两处补了 check()。

/**
 * 获取银行字典列表
 * @param {string} adminToken - 后台管理员token
 * @param {string} type - 类型（1=银行卡，2=电子钱包等）
 * @param {boolean} [forceTenant=false] - adminToken 是商户自己登录拿到的（非集团token）时传 true，
 *   否则集团模式下会被自动路由去集团域名，token/域名错配报 "Account type does not match the
 *   admin site"（2026-11-07 实测踩坑，见 libs/http/groupRouting.js 顶部注释）
 * @returns {string|null} 返回随机选择的银行代码
 */
export function getBankCode(adminToken, type = '1', forceTenant = false) {
    const api = '/api/Bankdictionary/GetBankDictionarySelect';
    const tag = 'GetBankCode';

    const payload = {
        type: type
    };

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    const reqOk = response && response.msgCode === 0 && !!response.data;
    check(response, { [`[${tag}] 请求应成功`]: () => reqOk });
    if (!reqOk) {
        console.error(`[${tag}] 获取银行字典失败:`, response);
        return null;
    }

    const bankList = response.data;

    if (!Array.isArray(bankList) || bankList.length === 0) {
        console.error(`[${tag}] 银行列表为空`);
        return null;
    }

    // 取前5项或实际长度（如果少于5项）
    const maxItems = Math.min(5, bankList.length);
    const selectedList = bankList.slice(0, maxItems);

    // 随机选择一个
    const randomIndex = Math.floor(Math.random() * selectedList.length);
    const selectedBank = selectedList[randomIndex];

    console.log(`[${tag}] 银行列表总数: ${bankList.length}, 取前 ${maxItems} 项`);
    console.log(`[${tag}] 随机选择: ${selectedBank.code} - ${selectedBank.name}`);

    return selectedBank.code;
}

/**
 * 生成随机邮箱
 * @returns {string}
 */
function generateRandomEmail() {
    const domains = [
        "gmail.com", "yahoo.com", "hotmail.com", "outlook.com",
        "163.com", "126.com", "qq.com", "sina.com",
        "foxmail.com", "sohu.com", "139.com", "189.com",
        "aliyun.com", "protonmail.com", "icloud.com",
        "aol.com", "zoho.com", "mail.com", "inbox.com"
    ];
    const usernameLen = 6 + Math.floor(Math.random() * 7); // 6-12
    const username = generateRandomString(usernameLen);
    const domain = domains[Math.floor(Math.random() * domains.length)];
    return `${username}@${domain}`;
}

/**
 * 生成银行卡号（带Luhn校验）
 * @param {number} length - 卡号长度（10-19位）
 * @param {string} prefix - 前缀（默认"4"）
 * @returns {string}
 */
function generateBankCard(length = 18, prefix = '4') {
    if (length < 10 || length > 19) {
        throw new Error('卡号长度必须在10-19位之间');
    }

    // 生成除校验位外的所有数字
    let card = prefix;
    const neededDigits = length - prefix.length - 1;

    for (let i = 0; i < neededDigits; i++) {
        card += Math.floor(Math.random() * 10);
    }

    // 计算Luhn校验位
    const checkDigit = calculateLuhnCheckDigit(card);
    return card + checkDigit;
}

/**
 * 计算Luhn校验位
 * @param {string} partialCard - 不含校验位的卡号
 * @returns {number}
 */
function calculateLuhnCheckDigit(partialCard) {
    let sum = 0;
    const length = partialCard.length;

    for (let i = 0; i < length; i++) {
        let digit = parseInt(partialCard[length - 1 - i]);

        if ((length % 2 === 0 && i % 2 === 1) || (length % 2 === 1 && i % 2 === 0)) {
            digit *= 2;
            if (digit > 9) {
                digit -= 9;
            }
        }
        sum += digit;
    }

    return (10 - (sum % 10)) % 10;
}

/**
 * 生成IFSC代码
 * @returns {string}
 */
export function generateIFSC() {
    const bankCodes = [
        "SBIN", "HDFC", "ICIC", "AXIS", "KKBK",
        "BARB", "CANB", "INDB", "KARB", "CNRB",
        "SCBL", "MAHB", "VIJB", "IOBA", "FDRL",
        "IBKL", "UCOB"
    ];

    const bankCode = bankCodes[Math.floor(Math.random() * bankCodes.length)];
    const middleNum = "0";

    // 生成6位分行代码（大写字母+数字）
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let branchCode = '';
    for (let i = 0; i < 6; i++) {
        branchCode += chars.charAt(Math.floor(Math.random() * chars.length));
    }

    return bankCode + middleNum + branchCode;
}

/**
 * 生成TRON USDT地址
 * @returns {string}
 */
export function generateTRONAddress() {
    const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const length = 34;

    let address = 'T'; // TRON地址前缀
    for (let i = 0; i < length - 1; i++) {
        address += base58Alphabet.charAt(Math.floor(Math.random() * base58Alphabet.length));
    }

    return address;
}

/**
 * 生成UPI格式地址
 * @returns {string}
 */
function generateUPIFormat() {
    // 10位随机电话号码
    const phoneNumber = generateNumberString(10);

    // 4-8位随机银行名称
    const bankNameLength = 4 + Math.floor(Math.random() * 5);
    const chars = "abcdefghijklmnopqrstuvwxyz";
    let bankName = '';
    for (let i = 0; i < bankNameLength; i++) {
        bankName += chars.charAt(Math.floor(Math.random() * chars.length));
    }

    return `${phoneNumber}@${bankName}`;
}

/**
 * 添加银行卡
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {boolean}
 */
export function addUserBank(adminToken, userId, forceTenant = false) {
    const api = '/api/Users/AddUserWallet';
    const tag = 'AddUserBank';

    // 先获取银行代码
    const bankCode = getBankCode(adminToken, '1', forceTenant);
    if (!bankCode) {
        console.error(`[${tag}] ❌ 无法获取银行代码，跳过添加银行卡`);
        return false;
    }

    const payload = {
        bankCode: bankCode,
        cardNo: generateBankCard(18),
        mobileNo: generateNumberString(12),
        email: generateRandomEmail(),
        ifscCode: generateIFSC(),
        userId: userId,
        walletType: 1 // 1表示银行卡
    };

    console.log(`[${tag}] 请求参数:`, JSON.stringify(payload, null, 2));

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    // console.log(`[${tag}] 响应状态码: ${response.status}`);
    // console.log(`[${tag}] 响应msgCode: ${response.msgCode}`);
    // console.log(`[${tag}] 响应msg: ${response.msg}`);
    // console.log(`[${tag}] 完整响应:`, JSON.stringify(response, null, 2));

    if (!response || response.msgCode !== 0) {
        console.error(`[${tag}] ❌ 添加银行卡失败`);
        return false;
    }

    console.log(`[${tag}] ✅ 添加银行卡成功`);
    return true;
}

/**
 * 添加电子钱包
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {boolean}
 */
export function addUserWallet(adminToken, userId, forceTenant = false) {
    const api = '/api/Users/AddUserWallet';
    const tag = 'AddUserWallet';

    // 获取电子钱包代码（type=2）
    const bankCode = getBankCode(adminToken, '2', forceTenant);
    if (!bankCode) {
        console.error(`[${tag}] ❌ 无法获取电子钱包代码，跳过添加电子钱包`);
        return false;
    }

    const payload = {
        bankCode: bankCode,
        mobileNo: generateNumberString(12),
        userId: userId,
        walletType: 2 // 2表示电子钱包
    };

    console.log(`[${tag}] 请求参数:`, JSON.stringify(payload, null, 2));

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    console.log(`[${tag}] 响应状态码: ${response.status}`);
    console.log(`[${tag}] 响应msgCode: ${response.msgCode}`);
    console.log(`[${tag}] 响应msg: ${response.msg}`);
    //console.log(`[${tag}] 完整响应:`, JSON.stringify(response, null, 2));

    if (!response || response.msgCode !== 0) {
        console.error(`[${tag}] ❌ 添加电子钱包失败`);
        return false;
    }

    console.log(`[${tag}] ✅ 添加电子钱包成功`);
    return true;
}

/**
 * 添加PIX
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {boolean}
 */
export function addUserPix(adminToken, userId, forceTenant = false) {
    const api = '/api/Users/AddUserWallet';
    const tag = 'AddUserPix';

    const payload = {
        mobileNo: generateNumberString(10, true), // 10位数字，不能0开头
        pixWalletType: 'Phone',
        userId: userId,
        walletType: 3 // 3表示PIX
    };

    console.log(`[${tag}] 请求参数:`, JSON.stringify(payload, null, 2));

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    console.log(`[${tag}] 响应状态码: ${response.status}`);
    console.log(`[${tag}] 响应msgCode: ${response.msgCode}`);
    console.log(`[${tag}] 响应msg: ${response.msg}`);
    //console.log(`[${tag}] 完整响应:`, JSON.stringify(response, null, 2));

    if (!response || response.msgCode !== 0) {
        console.error(`[${tag}] ❌ 添加PIX失败`);
        return false;
    }

    console.log(`[${tag}] ✅ 添加PIX成功`);
    return true;
}

/**
 * 添加USDT
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {boolean}
 */
export function addUserUsdt(adminToken, userId, forceTenant = false) {
    const api = '/api/Users/AddUserWallet';
    const tag = 'AddUserUsdt';

    const address = generateTRONAddress();

    const payload = {
        address: address,
        aliasAddress: address,
        networkType: 'TRC20',
        userId: userId,
        walletType: 4 // 4表示USDT
    };

    console.log(`[${tag}] 请求参数:`, JSON.stringify(payload, null, 2));

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    console.log(`[${tag}] 响应状态码: ${response.status}`);
    console.log(`[${tag}] 响应msgCode: ${response.msgCode}`);
    console.log(`[${tag}] 响应msg: ${response.msg}`);
    //console.log(`[${tag}] 完整响应:`, JSON.stringify(response, null, 2));

    if (!response || response.msgCode !== 0) {
        console.error(`[${tag}] ❌ 添加USDT失败`);
        return false;
    }

    console.log(`[${tag}] ✅ 添加USDT成功`);
    return true;
}

/**
 * 添加UPI
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {boolean}
 */
export function addUserUpi(adminToken, userId, forceTenant = false) {
    const api = '/api/Users/AddUserWallet';
    const tag = 'AddUserUpi';

    const payload = {
        upiId: generateUPIFormat(),
        userId: userId,
        walletType: 5 // 5表示UPI
    };

    const response = tenantRequest(api, payload, { token: adminToken, isDesk: false, forceTenant });

    if (!response || response.msgCode !== 0) {
        console.error(`[${tag}] 添加UPI失败:`, response);
        return false;
    }

    console.log(`[${tag}] ✅ 添加UPI成功`);
    return true;
}

// ============================================================
// 前台添加钱包（/api/Withdraw/AddUserWithdrawWallet，会员 token）
// 后台 /api/Users/AddUserWallet 现在返回 msgCode=0、data=13001 但不落库，改走前台接口
// ============================================================

/** 随机字母名字（holderName） */
function generateHolderName() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    let name = 'name';
    for (let i = 0; i < 2 + Math.floor(Math.random() * 4); i++) name += chars.charAt(Math.floor(Math.random() * chars.length));
    return name;
}

/**
 * msgCode=13 Too frequent access 时退避重试，返回原始细节不简化成 boolean——
 * 「已绑满」(10030银行卡/10031电子钱包/10032USDT/10039UPI) 和「真正绑定成功」
 * 都是 ok=true，但 alreadyFull 区分开，验证"绑定数量上限"功能必须靠这个字段，
 * 不能用下面包装出的 addFrontBankCard 等 boolean 版本（那层会把两者都当 true）。
 */
function addFrontWithdrawWalletRaw(userToken, payload, tag) {
    console.log(`[${tag}] 请求参数:`, JSON.stringify(payload));
    let response = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
        response = tenantRequest('/api/Withdraw/AddUserWithdrawWallet', payload, { token: userToken, isDesk: true });
        if (!response || response.msgCode !== 13) break;
        console.warn(`[${tag}] 访问太频繁，${attempt * 3}s 后重试 (${attempt}/4)`);
        sleep(attempt * 3);
    }
    const msgCode = response && response.msgCode;
    const msg = response && response.msg;
    // 已绑满（10030 银行卡 / 10031 电子钱包 / 10032 USDT），已有可用钱包；UPI 达到
    // 数量上限走的是完全不同的错误码 10039"You have already bound the UPI,
    // please contact customer service to modify"（2026-11-06 UAT 实测确认，不是
    // 和前三者同模式的 10033——这里原先按命名规律瞎猜的 10033 在UAT上从未出现过）
    if ([10030, 10031, 10032, 10039].includes(msgCode)) {
        check(response, { [`[${tag}] 前台绑定应成功(或已绑满)`]: () => true });
        console.log(`[${tag}] ⚠️ 已绑满(msgCode=${msgCode} msg=${msg})，本次未新增`);
        return { ok: true, alreadyFull: true, msgCode, msg };
    }
    const reqOk = response && msgCode === 0;
    check(response, { [`[${tag}] 前台绑定应成功(或已绑满)`]: () => reqOk });
    if (!reqOk) {
        console.error(`[${tag}] ❌ 添加失败: msgCode=${msgCode} msg=${msg}`);
        return { ok: false, alreadyFull: false, msgCode, msg };
    }
    console.log(`[${tag}] ✅ 添加成功`);
    return { ok: true, alreadyFull: false, msgCode, msg };
}

/** 包装成 boolean（兼容原有调用方：唯一性验证等场景不关心"是否因为已绑满才成功"） */
function addFrontWithdrawWallet(userToken, payload, tag) {
    return addFrontWithdrawWalletRaw(userToken, payload, tag).ok;
}

/** 会员已有真实姓名时 holderName 必须一致（否则 10035 Full name is not match） */
export function getFrontRealName(userToken) {
    const response = tenantRequest('/api/Withdraw/GetWithdrawBasicInfo', {}, { token: userToken, isDesk: true });
    return (response && response.data && response.data.realName) || '';
}

/**
 * 前台添加银行卡：accountNo 18位、mobileNo 10位
 * @param {string} userToken
 * @param {string} [bankCode]
 * @param {string} [holderName]
 * @param {string} [cardNo] - 指定卡号（不传则随机生成）。用于"多个用户绑定同一张卡"
 *   这类唯一性验证场景——不指定就每次调用都会生成不同的卡号，没法测同卡冲突。
 * @param {string} [ifscCode] - 指定IFSC（不传则随机生成）。用于"IFSC自动校验"场景——
 *   需要精确控制前4位对应的银行命中情况（唯一/多条/无命中），不能用随机值。
 */
export function addFrontBankCard(userToken, bankCode = 'INR10125', holderName = '', cardNo = '', ifscCode = '') {
    return addFrontWithdrawWallet(userToken, {
        bankCode: bankCode,
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: cardNo || generateNumberString(18, true),
        mobileNo: generateNumberString(10, true),
        ifscCode: ifscCode || generateIFSC(),
        withdrawType: 'BankCard'
    }, 'AddFrontBankCard');
}

/** 同 addFrontBankCard，返回 {ok, alreadyFull, msgCode, msg} 而非简化的 boolean */
export function addFrontBankCardRaw(userToken, bankCode = 'INR10125', holderName = '', cardNo = '', ifscCode = '') {
    return addFrontWithdrawWalletRaw(userToken, {
        bankCode: bankCode,
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: cardNo || generateNumberString(18, true),
        mobileNo: generateNumberString(10, true),
        ifscCode: ifscCode || generateIFSC(),
        withdrawType: 'BankCard'
    }, 'AddFrontBankCard');
}

/**
 * 前台添加电子钱包：accountNo 10位且不能0开头
 * @param {string} userToken
 * @param {string} [bankCode]
 * @param {string} [holderName]
 * @param {string} [accountNo] - 指定账号（不传则随机生成）。用于"多个用户绑定同一个账号"
 *   这类唯一性验证场景——不指定每次调用都会生成不同账号，没法测同账号冲突。
 */
export function addFrontEWallet(userToken, bankCode = 'ceshiyong', holderName = '', accountNo = '') {
    return addFrontWithdrawWallet(userToken, {
        bankCode: bankCode,
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: accountNo || generateNumberString(10, true),
        withdrawType: 'EWallet'
    }, 'AddFrontEWallet');
}

/** 同 addFrontEWallet，返回 {ok, alreadyFull, msgCode, msg} 而非简化的 boolean */
export function addFrontEWalletRaw(userToken, bankCode = 'ceshiyong', holderName = '', accountNo = '') {
    return addFrontWithdrawWalletRaw(userToken, {
        bankCode: bankCode,
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: accountNo || generateNumberString(10, true),
        withdrawType: 'EWallet'
    }, 'AddFrontEWallet');
}

/**
 * 前台添加 USDT：aliasAddress 为随机字母备注
 * @param {string} userToken
 * @param {string} [address] - 指定USDT地址（不传则随机生成）。用于"多个用户绑定同一个地址"
 *   这类唯一性验证场景。
 */
export function addFrontUsdt(userToken, address = '') {
    return addFrontWithdrawWallet(userToken, {
        networkType: 'TRC20',
        usdtAddress: address || generateTRONAddress(),
        aliasAddress: generateRandomString(6),
        withdrawType: 'USDT'
    }, 'AddFrontUsdt');
}

/** 同 addFrontUsdt，返回 {ok, alreadyFull, msgCode, msg} 而非简化的 boolean */
export function addFrontUsdtRaw(userToken, address = '') {
    return addFrontWithdrawWalletRaw(userToken, {
        networkType: 'TRC20',
        usdtAddress: address || generateTRONAddress(),
        aliasAddress: generateRandomString(6),
        withdrawType: 'USDT'
    }, 'AddFrontUsdt');
}

/**
 * 前台添加 UPI（2026-11-03 实测确认：后台 /api/Users/AddUserWallet walletType=5
 * 返回 msgCode=0 但不落库，和银行卡当初发现的"假成功"是同一个问题；UPI 要真正
 * 生效必须走这个前台接口）。accountNo 格式固定是"手机号@银行名称"。
 */
export function addFrontUpi(userToken, holderName = '') {
    return addFrontWithdrawWallet(userToken, {
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: generateUPIFormat(),
        withdrawType: 'UPI'
    }, 'AddFrontUpi');
}

/** 同 addFrontUpi，返回 {ok, alreadyFull, msgCode, msg} 而非简化的 boolean */
export function addFrontUpiRaw(userToken, holderName = '') {
    return addFrontWithdrawWalletRaw(userToken, {
        holderName: holderName || getFrontRealName(userToken) || generateHolderName(),
        accountNo: generateUPIFormat(),
        withdrawType: 'UPI'
    }, 'AddFrontUpi');
}

/**
 * 批量添加所有类型的钱包
 * @param {string} adminToken - 后台管理员token
 * @param {string} userId - 用户ID
 * @param {string} userToken - 会员token（传了就走前台接口添加银行卡/电子钱包/USDT，推荐）
 * @param {boolean} [forceTenant=false] - adminToken 是商户自己登录拿到的（非集团token）时传 true，
 *   同 getBankCode 的说明
 * @returns {boolean} 是否全部成功
 */
export function addAllWallets(adminToken, userId, userToken = null, forceTenant = false) {
    const tag = 'AddAllWallets';

    if (userToken) return addAllWalletsByFront(adminToken, userId, userToken, forceTenant);

    console.log(`[${tag}] ========== 开始为用户 ${userId} 添加所有钱包类型 ==========`);

    // 顺序添加所有钱包类型，记录每个结果
    const results = {};

    console.log(`\n[${tag}] --- 1/4 添加银行卡 ---`);
    results.bank = addUserBank(adminToken, userId, forceTenant);

    console.log(`\n[${tag}] --- 2/4 添加电子钱包 ---`);
    results.wallet = addUserWallet(adminToken, userId, forceTenant);

    console.log(`\n[${tag}] --- 3/4 添加PIX ---`);
    results.pix = addUserPix(adminToken, userId, forceTenant);

    console.log(`\n[${tag}] --- 4/4 添加USDT ---`);
    results.usdt = addUserUsdt(adminToken, userId, forceTenant);

    // 统计结果
    const successCount = Object.values(results).filter(r => r === true).length;
    const totalCount = Object.keys(results).length;

    console.log(`\n[${tag}] ========== 钱包添加汇总 ==========`);
    console.log(`[${tag}] 银行卡: ${results.bank ? '✅ 成功' : '❌ 失败'}`);
    console.log(`[${tag}] 电子钱包: ${results.wallet ? '✅ 成功' : '❌ 失败'}`);
    console.log(`[${tag}] PIX: ${results.pix ? '✅ 成功' : '❌ 失败'}`);
    console.log(`[${tag}] USDT: ${results.usdt ? '✅ 成功' : '❌ 失败'}`);
    console.log(`[${tag}] 总计: ${successCount}/${totalCount} 接口返回成功`);

    // AddUserWallet 可能返回 msgCode=0 却没落库（如 data=13001），以后台 GetWallet 实查为准
    const actual = getUserWalletCount(adminToken, userId, forceTenant);
    console.log(`[${tag}] 后台实查已绑钱包: ${JSON.stringify(actual)}`);
    const reallyAdded = !(actual && actual.total === 0);
    check(actual, { [`[${tag}] 后台实查应有至少一条钱包落库`]: () => reallyAdded });
    if (!reallyAdded) {
        console.error(`[${tag}] ❌ 接口返回成功但后台查不到任何钱包，添加实际未生效`);
        return false;
    }

    return successCount === totalCount;
}

/** 前台接口添加 银行卡/电子钱包/USDT，bankCode 用后台字典随机取（取不到用默认值），最后后台实查确认 */
function addAllWalletsByFront(adminToken, userId, userToken, forceTenant = false) {
    const tag = 'AddAllWallets';
    console.log(`[${tag}] ========== 前台接口为用户 ${userId} 添加钱包 ==========`);

    const bankCode = (adminToken && getBankCode(adminToken, '1', forceTenant)) || 'INR10125';
    const ewalletCode = (adminToken && getBankCode(adminToken, '2', forceTenant)) || 'ceshiyong';

    // 已有真实姓名就沿用；没有则随机一个，银行卡和电子钱包用同一个名字
    const holderName = getFrontRealName(userToken) || generateHolderName();
    console.log(`[${tag}] holderName: ${holderName}`);

    const results = {};
    results.bank = addFrontBankCard(userToken, bankCode, holderName);
    sleep(3); // 连续添加会 Too frequent access
    results.ewallet = addFrontEWallet(userToken, ewalletCode, holderName);
    sleep(3);
    results.usdt = addFrontUsdt(userToken);

    console.log(`[${tag}] 银行卡: ${results.bank ? '✅' : '❌'}  电子钱包: ${results.ewallet ? '✅' : '❌'}  USDT: ${results.usdt ? '✅' : '❌'}`);
    if (adminToken) {
        const actual = getUserWalletCount(adminToken, userId, forceTenant);
        console.log(`[${tag}] 后台实查已绑钱包: ${JSON.stringify(actual)}`);
        const reallyAdded = !(actual && actual.total === 0);
        check(actual, { [`[${tag}] 后台实查应有至少一条钱包落库`]: () => reallyAdded });
        if (!reallyAdded) {
            console.error(`[${tag}] ❌ 接口返回成功但后台查不到任何钱包，添加实际未生效`);
            return false;
        }
    }
    return results.bank && results.ewallet && results.usdt;
}

/**
 * 后台查询用户已绑定的钱包数量（/api/Users/GetWallet）
 * @param {boolean} [forceTenant=false] - 同 getBankCode
 * @returns {{bank:number, ewallet:number, pix:number, usdt:number, upi:number, total:number}|null}
 */
export function getUserWalletCount(adminToken, userId, forceTenant = false) {
    const response = tenantRequest('/api/Users/GetWallet', { userId: userId }, { token: adminToken, isDesk: false, forceTenant });
    const reqOk = response && response.msgCode === 0 && !!response.data;
    check(response, { '[GetUserWalletCount] 请求应成功': () => reqOk });
    if (!reqOk) return null;
    const d = response.data;
    const len = a => (Array.isArray(a) ? a.length : 0);
    const c = {
        bank: len(d.usersWalletbankList),
        ewallet: len(d.usersWalletElectronicWalletList),
        pix: len(d.userPixWalletList),
        usdt: len(d.usersWalletVirtualCurrencyList),
        upi: len(d.usersWalletUpiList)
    };
    c.total = c.bank + c.ewallet + c.pix + c.usdt + c.upi;
    return c;
}
