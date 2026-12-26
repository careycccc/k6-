/**
 * scriptHub/server/proxyGate.js
 *
 * "是否真的要给这次脚本执行挂代理"的统一决策闸门——routes.js 的三条执行路径
 * (runner.js/liveRunner.js/distributedRunner.js)在 spawn 子进程之前都要过一遍
 * 这里，而不是各自分别判断，否则三份规则容易写歪/不同步。
 *
 * === 白名单门槛(规则0，2026-12-25新增，优先于下面三条) ===
 * 全项目系统性核实(递归追踪每个脚本的依赖链，找"是否调用 AdminLogin/
 * tenantAdminLogin/backendLogin"或"是否以 isDesk:false 打后台域名"这两类
 * 证据)后发现：scriptHub 注册的脚本里，绝大多数(哪怕是"注册造数"类脚本)都会
 * 在某个环节用到后台管理接口(查会员列表核对结果、后台审核充值/提现、集团登录
 * 核验层级……)。而后台系统登录需要本地IP加白——这不是"概率性失败"，是业务层面
 * 的硬性限制，不管换多少个免费代理都必然失败(实测验证过：backendLogin 请求
 * 换了两个不同代理依然 100% 报 EOF)。
 * 所以这里反过来做白名单：默认所有脚本都不支持代理，只有脚本注册表条目显式
 * 声明 proxyAllowed:true(经过上述核实、确认全程只打会员前台接口/测试站，不碰
 * 任何后台域名)才会继续往下走人数/预检判断。没有这个标记的脚本，哪怕用户在
 * 卡片上勾选了"开启代理"，也会被这里直接拦下改走本地IP——跟前端"干脆不渲染
 * 这个复选框"是配套的两道保险，不是只靠前端隐藏。
 *
 * === 用户原话约定的三条规则(白名单门槛通过之后才生效) ===
 * 1. 用户在卡片上勾选"开启代理"才会进这个流程，没勾直接不走代理(跟改造前完全
 *    一致，不碰现状)。
 * 2. "预计这次会注册超过20个新账号就不走代理"——免费代理有次数和时效性，大批量
 *    场景用它风险极高(大概率跑到一半就挂)，不如老实用本地IP。这个"预计人数"
 *    不是靠猜字段名(不同脚本字段名五花八门，有的是简单相加 TEAM1_TOTAL+
 *    TEAM2_TOTAL，有的是相乘 TEAM_COUNT×TEAM_TOTAL)，而是要求脚本注册表条目
 *    自己在 estimateAccountCount(formValues) 里显式算清楚——这跟
 *    distributedRunner.js 给参数打 distributable:true 标记是同一个设计思路
 *    (由脚本自己声明，而不是由框架去猜)。没声明这个函数的脚本，视为"预计
 *    人数未知"，不做人数限制，完全尊重用户的勾选。
 * 3. "代理进程级，运行中途挂了没有保底机制"——这是 k6/浏览器环境都一样的硬限制
 *    (HTTP_PROXY/HTTPS_PROXY 在进程启动那一刻被固定，运行期间改不了)，这里能
 *    做的只是"执行前预检"：真用目标业务域名(不是 httpbin 这种通用测试站)实测
 *    一下候选代理能不能通，不行就换一个，最多试 MAX_PRECHECK_ATTEMPTS 次；一旦
 *    真正开始跑了，中途代理挂了就是这次执行失败，不做任何"失败后自动换代理/
 *    自动不带代理重跑"的兜底——这类脚本大多不是幂等的(建树/转线/注册)，自动
 *    重跑有造出重复/脏数据的风险，宁可让用户在结果里看到"执行失败"自己决定
 *    要不要去掉开关重跑，也不要悄悄做有风险的事。
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { getRandomWorkingProxy, testUrlThroughProxy } = require('./proxyPoolStore');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ENV_FILE_PATH = path.join(REPO_ROOT, '.env');

const PROXY_MAX_ACCOUNT_THRESHOLD = 20; // 用户明确给的数字
const MAX_PRECHECK_ATTEMPTS = 5; // 跟"连续5次放弃"这个项目既有习惯数字保持一致
const PRECHECK_TIMEOUT_MS = 8000;

/**
 * 读脚本注册表条目自己声明的"预计这次会注册多少新账号"函数；没声明返回 null
 * (= 未知，不做人数限制)。formValues 读不到的字段/非数字一律按 0 算，不是
 * 抛错中断整个决策流程。
 */
function estimateAccountCount(scriptEntry, formValues) {
    if (typeof scriptEntry.estimateAccountCount !== 'function') return null;
    try {
        const n = scriptEntry.estimateAccountCount(formValues || {});
        return (typeof n === 'number' && !Number.isNaN(n)) ? n : null;
    } catch (e) {
        // 脚本自己的估算函数写挂了，视为"未知"，不要因为这个旁路判断的 bug
        // 影响到脚本本身能不能正常执行(不走代理)。
        return null;
    }
}

/**
 * 预检目标业务域名——只有 formValues 里有单一的 TENANT_ID 字段时才能确定查哪个
 * 租户(多租户字段如 TENANT_IDS 逗号分隔，或完全没有租户概念的脚本，查不到就
 * 退化成"不做二次业务域名探测"，只信任 getRandomWorkingProxy 自身的可用性，
 * 不是强行猜一个域名出来)。优先用 BASE_DESK_URL(前台)，因为注册走的是前台接口。
 *
 * 注意：这里没有 require/import k6/config/envconfig.js——那是 k6 脚本用的
 * ES Module 语法(`import ... from`)，k6 自己的 goja/sobek 引擎支持 ESM，但
 * scriptHub server 是跑在普通 Node.js(CommonJS)上的，项目根 package.json
 * 写死 "type":"commonjs"，Node 无法把这份 .js 当 ESM 加载(实测验证过，具名/
 * 默认 import 两种写法都会在真正执行到 `import` 语句时报
 * "Cannot use import statement outside a module"，不是语法上可以绕过的)；
 * 改 envconfig.js 的扩展名或新增 k6/package.json 覆盖 type 字段都是侵入性
 * 改动既有目录结构，CLAUDE.md 红线也明确把这个文件列为不能碰的核心配置文件。
 * 改用项目 devDependencies 里现成的 dotenv 包，用 dotenv.parse(只读解析，不
 * 调用 config()，不会写入/修改 process.env 或 .env 文件本身)直接取
 * ENV_<tenantId>_BASE_DESK_URL/BASE_ADMIN_URL 这两个字段——跟 envconfig.js
 * 的 buildTenantEnv() 读的是完全同一份 .env 原始数据，不是另起一份硬编码的
 * 域名映射表，只是换了一条同样只读、但不需要跨 ESM/CJS 边界的取值路径。
 */
function resolveTargetUrlForPrecheck(formValues) {
    const tenantId = formValues && formValues.TENANT_ID;
    if (!tenantId) return null;
    try {
        const raw = fs.readFileSync(ENV_FILE_PATH);
        const parsed = dotenv.parse(raw);
        const prefix = `ENV_${tenantId}`;
        const url = parsed[`${prefix}_BASE_DESK_URL`] || parsed[`${prefix}_BASE_ADMIN_URL`];
        return url || null;
    } catch (e) {
        // .env 不存在/读取失败：退化成"不做二次业务域名探测"，不抛错中断整个
        // 决策流程——和 estimateAccountCount() 的异常处理同一个设计哲学。
        return null;
    }
}

/**
 * 核心决策函数：返回 { useProxy, proxy, note }。
 *   useProxy=false 时 proxy 必为 null，note 说明"为什么没走代理"(用户没勾/人数
 *   超标/预检连续失败)供前端如实展示，不是悄悄降级让用户以为开了代理。
 */
async function resolveProxyForRun(scriptEntry, formValues, useProxyRequested) {
    if (scriptEntry.proxyAllowed !== true) {
        // 未进白名单：不管用户是否勾选，一律视为"没有可用的代理选项"，note 只在
        // 用户确实勾选了的情况下才展示(没勾选时跟改造前一样保持 note:null，不
        // 用一条用户没主动触发的提示打扰他)。
        return {
            useProxy: false,
            proxy: null,
            note: useProxyRequested
                ? '该脚本未在代理白名单中(涉及后台管理接口，后台系统登录需本地IP加白，无法走代理)，已按本地IP执行'
                : null,
        };
    }

    if (!useProxyRequested) {
        return { useProxy: false, proxy: null, note: null };
    }

    const estimated = estimateAccountCount(scriptEntry, formValues);
    if (estimated !== null && estimated > PROXY_MAX_ACCOUNT_THRESHOLD) {
        return {
            useProxy: false,
            proxy: null,
            note: `预计本次约注册 ${estimated} 个新账号，超过代理模式上限 ${PROXY_MAX_ACCOUNT_THRESHOLD} 个，自动改走本地IP`,
        };
    }

    const targetUrl = resolveTargetUrlForPrecheck(formValues);

    for (let attempt = 1; attempt <= MAX_PRECHECK_ATTEMPTS; attempt++) {
        const candidate = await getRandomWorkingProxy();
        if (!candidate.ok) continue; // 代理池这次没测出可用的，直接算这次预检尝试失败，换下一次

        if (!targetUrl) {
            // 查不到单一租户的目标域名(多租户/无租户概念脚本)：不做二次业务域名探测，
            // 只信任 getRandomWorkingProxy 自身"刚测过能通某个通用目标"的结论。
            return { useProxy: true, proxy: candidate.proxy, note: null };
        }

        const precheck = await testUrlThroughProxy(candidate.proxy.ip, candidate.proxy.port, targetUrl, PRECHECK_TIMEOUT_MS);
        if (precheck.ok) {
            return { useProxy: true, proxy: candidate.proxy, note: null };
        }
    }

    return {
        useProxy: false,
        proxy: null,
        note: `连续 ${MAX_PRECHECK_ATTEMPTS} 次代理预检均未通过目标业务域名的连通性测试，自动改走本地IP`,
    };
}

/**
 * k6 自身(Go runtime)跟官方基础设施通信用的域名——"自动扩展解析"功能在判定
 * 脚本依赖的扩展(如 k6/x/faker)本地二进制不满足时，会联网 POST
 * https://ingest.k6.io/builder/api/v1/build 构建一个自定义二进制，这个请求跟
 * 被测业务完全无关，但 HTTP_PROXY/HTTPS_PROXY 是进程级全局生效的，会被同一份
 * 免费代理无差别转发——实测过免费代理连不通这个域名，报
 * "unexpected EOF"，k6 在真正跑到 default()/业务逻辑之前就直接失败退出。
 * NO_PROXY 里写不带协议的域名，Go 标准 httpproxy 包会匹配该域名及其所有子域，
 * 所以写 k6.io 就能排除 ingest.k6.io(以及未来可能用到的其他 *.k6.io 子域)。
 */
const K6_INFRA_NO_PROXY_DOMAIN = 'k6.io';

/** proxy 为 null 时返回空对象(不注入任何代理环境变量)。 */
function buildProxyEnvOverrides(proxy) {
    if (!proxy) return {};
    const proxyUrl = `http://${proxy.ip}:${proxy.port}`;
    const existingNoProxy = process.env.NO_PROXY || process.env.no_proxy || '';
    const noProxy = existingNoProxy
        ? `${existingNoProxy},${K6_INFRA_NO_PROXY_DOMAIN}`
        : K6_INFRA_NO_PROXY_DOMAIN;
    return { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: noProxy, no_proxy: noProxy };
}

module.exports = {
    PROXY_MAX_ACCOUNT_THRESHOLD,
    MAX_PRECHECK_ATTEMPTS,
    estimateAccountCount,
    resolveTargetUrlForPrecheck,
    resolveProxyForRun,
    buildProxyEnvOverrides,
};
