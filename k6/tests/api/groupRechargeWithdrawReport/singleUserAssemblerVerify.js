/**
 * 单用户验证 rechargeAssembler.js 的修复（临时验证用）
 *
 * 用途：验证 rechargeAssembler.js 的 rechargeClassicOnce()/rechargeGoodsOnce()/
 * pollAndAudit() 三处修复是否生效：
 *   1. 前台充值返回报错(甚至无响应)时不再直接判定失败换通道，而是继续去后台
 *      按金额+时间窗口核实是否真的创建了订单。
 *   2. 一次发起可能被后台生成不止一笔候选订单，pollAndAudit 遍历全部匹配订单
 *      逐笔确认补单，按目标金额累计、凑够就停。
 *
 * 用法：
 *   k6p -e TENANT_ID=3004 singleUserAssemblerVerify.js
 *
 * 用户要求：只做单用户小范围验证，不跑批量脚本——本脚本注册1个新账号、用
 * assembleFiatRechargeNoUsdt() 充值1笔，然后用后台接口反查这个用户当天的
 * 充值订单，核验最终是否真的到账。
 */

import { sleep } from 'k6';
import { phoneRegister } from '../login/register.test.js';
import { generateRandomPhone } from '../../utils/accountGeneratorFaker.js';
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';
import { assembleFiatRechargeNoUsdt } from './rechargeAssembler.js';
import { getLocalRechargeOrderPageList, getRechargeOrderPageListFull } from '../recharge/backendRechargeApi.js';
import { extractList } from '../../../libs/common/index.js';

export const options = {
    vus: 1,
    iterations: 1
};

export function setup() {
    const tenantId = __ENV.TENANT_ID || '3004';
    console.log(`[SingleAssemblerVerify] 租户 ${tenantId} 商户后台登录...`);
    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) {
        throw new Error(`[SingleAssemblerVerify] 商户后台登录失败`);
    }
    console.log(`[SingleAssemblerVerify] ✅ 商户后台登录成功`);
    return { tenantId, adminToken };
}

export default function (data) {
    const { tenantId, adminToken } = data;
    const envConfig = getEnvByTenantId(tenantId);
    const countryCode = envConfig.COUNTRY_CODE || '91';
    const userName = generateRandomPhone(countryCode);

    console.log(`[SingleAssemblerVerify] ========================================`);
    console.log(`[SingleAssemblerVerify] 注册新账号: ${userName} (租户 ${tenantId})`);

    const registerResult = phoneRegister(userName, null, 'qwer1234');
    if (!registerResult || !registerResult.data || !registerResult.data.token || !registerResult.data.userId) {
        console.error(`[SingleAssemblerVerify] ❌ 注册失败，无法继续验证`);
        return;
    }

    const userToken = registerResult.data.token;
    const userId = registerResult.data.userId;
    console.log(`[SingleAssemblerVerify] ✅ 注册成功 userId=${userId}`);

    sleep(1);

    const amount = 3277;
    console.log(`[SingleAssemblerVerify] 发起单笔充值(排除USDT渠道)，目标金额: ${amount}`);

    const rechargeStart = Date.now();
    const result = assembleFiatRechargeNoUsdt(userToken, adminToken, userId, amount, { forceTenant: true });

    console.log(`[SingleAssemblerVerify] 充值结果: ${JSON.stringify(result)}`);

    // 独立核验：反查后台订单表，确认这个 userId 当天是否真的有已到账(Payed)订单，
    // 不信任 assembleFiatRechargeNoUsdt 自己返回的 success 字段，用一条独立数据源
    // 交叉验证。
    sleep(2);
    const now = Date.now();
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(now); dayEnd.setHours(23, 59, 59, 999);

    const localOrders = getLocalRechargeOrderPageList(adminToken, userId, dayStart.getTime(), dayEnd.getTime(), true) || [];
    const thirdResp = getRechargeOrderPageListFull(adminToken, { userId, startTime: dayStart.getTime(), endTime: dayEnd.getTime(), pageSize: 100, dateType: 0 }, true);
    const thirdOrders = extractList(thirdResp);

    console.log(`[SingleAssemblerVerify] -------- 独立核验：后台订单表 --------`);
    console.log(`[SingleAssemblerVerify] 本地订单 ${localOrders.length} 笔:`);
    localOrders.forEach(o => console.log(`[SingleAssemblerVerify]   ${o.orderNo} 金额=${o.amount} 状态=${o.rechargeState}`));
    console.log(`[SingleAssemblerVerify] 三方订单 ${thirdOrders.length} 笔:`);
    thirdOrders.forEach(o => console.log(`[SingleAssemblerVerify]   ${o.orderNo} 金额=${o.amount} 状态=${o.rechargeState}`));

    const paidLocal = localOrders.filter(o => o.rechargeState === 'Payed').reduce((s, o) => s + (Number(o.amount) || 0), 0);
    const paidThird = thirdOrders.filter(o => o.rechargeState === 'Payed').reduce((s, o) => s + (Number(o.amount) || 0), 0);
    const paidTotal = paidLocal + paidThird;

    console.log(`[SingleAssemblerVerify] 后台已到账合计: 本地=${paidLocal}, 三方=${paidThird}, 总计=${paidTotal}`);
    console.log(`[SingleAssemblerVerify] 耗时: ${Date.now() - rechargeStart}ms`);

    if (result.success && paidTotal > 0) {
        console.log(`[SingleAssemblerVerify] ✅✅✅ 验证通过：assembleFiatRechargeNoUsdt 判定成功，后台订单也确认已到账`);
    } else if (result.success && paidTotal === 0) {
        console.error(`[SingleAssemblerVerify] ❌ 验证不一致：判定成功，但后台未查到已到账订单，需要排查`);
    } else {
        console.error(`[SingleAssemblerVerify] ❌ 充值失败: ${result.reason}`);
    }
    console.log(`[SingleAssemblerVerify] ========================================`);
}
