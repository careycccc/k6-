/**
 * 团队充值投注测试脚本
 * 
 * 使用方法：
 * k6p -e TENANT_ID=3101 -e TARGET_UID=113788 runTeamRechargeAndBet.test.js
 * 
 * 环境变量：
 * - TENANT_ID: 租户ID（可选，默认3004）
 * - TARGET_UID: 目标用户ID（必需）
 * - RECHARGE_CHANCE: 充值几率 0-1（可选，默认0.5即50%）
 */

// # 基本使用
// k6p -e TENANT_ID=3004 -e TARGET_UID=171670 runTeamRechargeAndBet.test.js

// # 自定义充值几率（70%）
// k6p -e TENANT_ID=3004 -e TARGET_UID=139785 -e RECHARGE_CHANCE=0.9 runTeamRechargeAndBet.test.js


import { AdminLogin } from '../login/adminlogin.test.js';
import { runTeamRechargeAndBet } from './teamRechargeAndBet.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../config/envconfig.js';

export function setup() {
    console.log('[Setup] 开始管理员登录...');

    const tenantId = __ENV.TENANT_ID || '3004';

    // 切换租户环境
    if (tenantId !== '3004') {
        const targetEnv = getEnvByTenantId(tenantId);
        if (targetEnv) {
            Object.assign(ENV_CONFIG, targetEnv);
            console.log(`[Setup] 切换到租户 ${tenantId}`);
        }
    }

    const adminToken = AdminLogin(true, tenantId);
    if (!adminToken) {
        throw new Error('管理员登录失败');
    }
    // 查用户账号(GetUserAccount)商户管理员账号没权限，必须走集团(见
    // sixearn/multiThread/step3_action.js 同款注释)。未被集团覆盖的租户
    // 会自动降级成商户token，不影响兼容性。
    const groupToken = AdminLogin(false, tenantId);

    console.log('[Setup] ✅ 管理员登录成功\n');

    return { token: adminToken, groupToken, tenantId: tenantId };
}

export const options = {
    scenarios: {
        team_recharge_bet: {
            executor: 'per-vu-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '2h'
        },
    },
};

/**
 * @param {object} data
 */
export default function (data) {
    const targetUid = __ENV.TARGET_UID;

    if (!targetUid) {
        console.error('❌ 请通过环境变量 TARGET_UID 指定目标用户ID');
        return;
    }

    const rechargeChance = __ENV.RECHARGE_CHANCE ? parseFloat(__ENV.RECHARGE_CHANCE) : 0.5;

    // 切换租户环境（VU中需要重新切换）
    // @ts-ignore
    if (data.tenantId !== '3004') {
        // @ts-ignore
        const targetEnv = getEnvByTenantId(data.tenantId);
        if (targetEnv) {
            Object.assign(ENV_CONFIG, targetEnv);
        }
    }

    console.log(`\n目标用户ID: ${targetUid}`);
    console.log(`充值几率: ${(rechargeChance * 100).toFixed(0)}%\n`);

    const rebateChance = __ENV.REBATE_CHANCE ? parseFloat(__ENV.REBATE_CHANCE) : 0.2;

    // 执行团队充值和投注
    runTeamRechargeAndBet(parseInt(targetUid), data, {
        rechargeChance: rechargeChance,
        rebateChance: rebateChance,
        delayMs: 1000
    });
}
