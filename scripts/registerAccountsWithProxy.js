#!/usr/bin/env node

/**
 * 批量注册账号 —— 支持"开启免费代理IP"开关的命令行入口
 *
 * 用途跟 scripts/register-account-k6.js 一致("批量造账号")，但新增了一个 --useProxy
 * 开关：开启后走 k6/services/proxyRegisterOrchestrator.js 的"3个新账号一组、换一次
 * 代理IP、遇到疑似代理原因失败换IP重试、连续5次换IP仍失败就彻底放弃代理改走本地IP"
 * 这套编排逻辑；不开(默认)时行为等价于一次性直接跑完，跟原来的 register-account-k6.js
 * 没有本质区别，只是改走统一的 worker 脚本。
 *
 * 用法：
 *   node scripts/registerAccountsWithProxy.js --tenant=3004 --type=phone --count=5
 *   node scripts/registerAccountsWithProxy.js --tenant=3004 --type=phone --count=9 --useProxy=true
 *   node scripts/registerAccountsWithProxy.js --tenant=3004 --type=email --count=3 --password=Qwer12345 --useProxy=true
 *
 * 本文件是纯 Node CommonJS 脚本(项目 package.json "type":"commonjs")，直接 require
 * proxyRegisterOrchestrator.js(同为纯 Node 模块)，自己不碰任何 k6/'k6' 相关 import——
 * 这正是 scripts/register-account.js 当初想做但做不到的事(那个文件 import 了
 * registerService.js，而 registerService.js 依赖 'k6' 这个只存在于 k6 沙箱里的全局
 * 模块，纯 node 运行时找不到这个包，实际从未能跑通，见 2026-12-25 的调研结论)。
 */

const { registerAccountsWithProxySwitch } = require('../k6/services/proxyRegisterOrchestrator.js');

function parseArgs() {
    const args = process.argv.slice(2);
    const params = {
        tenant: '3004',
        type: 'phone',
        count: 1,
        password: 'qwer1234',
        useProxy: false,
        countryCode: null,
    };

    args.forEach((arg) => {
        const [rawKey, rawValue] = arg.replace(/^--/, '').split('=');
        if (!rawKey) return;
        const value = rawValue === undefined ? 'true' : rawValue;
        if (rawKey === 'count') {
            params.count = parseInt(value, 10);
        } else if (rawKey === 'useProxy') {
            params.useProxy = value === 'true' || value === '1';
        } else if (rawKey === 'countryCode') {
            params.countryCode = value;
        } else if (rawKey === 'tenant' || rawKey === 'type' || rawKey === 'password') {
            params[rawKey] = value;
        }
    });

    return params;
}

async function main() {
    try {
        const params = parseArgs();

        if (!['3001', '3002', '3003', '3004', '3005', '3006', '3007'].includes(params.tenant)) {
            throw new Error(`无效的租户ID: ${params.tenant}`);
        }
        if (!['phone', 'email'].includes(params.type)) {
            throw new Error(`无效的注册类型: ${params.type}，必须是 phone 或 email`);
        }
        if (!params.count || params.count < 1 || params.count > 100) {
            throw new Error(`无效的注册数量: ${params.count}，必须在 1-100 之间`);
        }

        console.log(`========================================`);
        console.log(`[批量注册] 租户=${params.tenant} 类型=${params.type} 数量=${params.count} 开代理=${params.useProxy}`);
        console.log(`========================================`);

        const outcome = await registerAccountsWithProxySwitch({
            tenantId: params.tenant,
            registerType: params.type,
            count: params.count,
            password: params.password,
            countryCode: params.countryCode,
            useProxy: params.useProxy,
        });

        const result = {
            success: true,
            count: outcome.accounts.length,
            accounts: outcome.accounts,
            businessFailures: outcome.businessFailures,
            proxyAbandoned: outcome.proxyAbandoned,
            tenant: params.tenant,
            type: params.type,
        };

        console.log('__RESULT_START__');
        console.log(JSON.stringify(result, null, 2));
        console.log('__RESULT_END__');

        process.exit(0);
    } catch (error) {
        const errorResult = {
            success: false,
            error: error.message,
            stack: error.stack,
        };

        console.error('__ERROR_START__');
        console.error(JSON.stringify(errorResult, null, 2));
        console.error('__ERROR_END__');

        process.exit(1);
    }
}

main();
