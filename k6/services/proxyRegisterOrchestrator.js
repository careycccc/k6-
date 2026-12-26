/**
 * k6/services/proxyRegisterOrchestrator.js
 *
 * "批量注册 + 按需走免费代理IP"的外层编排器——纯 Node.js 模块(CommonJS，跟项目
 * package.json 的 "type":"commonjs" 一致)，不在 k6 沙箱里跑。
 *
 * === 为什么必须是这个架构(不能直接在某个 k6 脚本里加个 if 分支实现) ===
 * k6 的 http 模块代理机制(HTTP_PROXY/HTTPS_PROXY)是进程级的，在 k6 进程启动时由 Go
 * runtime 的 net/http.ProxyFromEnvironment 读一次性固定下来——整个 k6 运行期间不能再
 * 修改，k6 官方 http.Params/Options 类型定义里都没有暴露任何 per-request 代理字段
 * (已用 `grep -rni proxy` 跑遍整个 node_modules/@types/k6 目录核实为空，包括顶层
 * Options 类型)。k6 沙箱(goja/sobek)本身也没有 Node.js 的 child_process 模块，脚本
 * 内部没有能力自己去 spawn 另一个带不同代理环境变量的 k6 子进程。
 *
 * 所以"3个新账号换一次IP、换IP失败重试、连续5次放弃代理走本地"这套运行时动态切换逻辑，
 * 唯一现实的实现方式是：把"决定这一批用哪个代理/要不要用代理"的决策权，从 k6 脚本内部
 * 整体搬到 k6 进程外层——本模块每次只 spawn 一个新的、只负责一小批(≤3)账号的 k6 子进程
 * (见 k6/tests/api/login/__registerProxyBatchWorker.test.js)，子进程跑完就退出，
 * 下一批可以换一套全新的代理环境变量再起一个新子进程。
 *
 * === 不开代理时完全不改变现状 ===
 * useProxy!==true 时，本模块只是把"等价于手动跑一次批量注册脚本"的动作包了一层
 * (spawn 同一个 worker 脚本，但不设任何代理环境变量、COUNT=全部数量、一次性跑完)，
 * 不引入任何新的失败模式——保证关闭开关时的行为跟不用这套编排器完全一致。
 *
 * === "3个新用户对应一个IP"的理解 ===
 * 不管这一组3个名额最终是否全部注册成功(业务原因导致的个别账号失败不算"代理问题"，
 * 换代理救不了密码格式错误这类确定性失败)，只要这一组的3个名额都已经"处理完"(worker
 * 没有因疑似代理原因被中断)，就视为这组用完了，进入下一组时正常换一个新代理——这是
 * 预防性换IP策略，不是"失败了才换"。只有当 worker 报告"疑似代理原因中断"时，才会在
 * *同一组*内换一个新代理重试剩余名额，这次重试才计入"连续失败"计数器。
 *
 * === 判断"是不是代理原因"的依据 ===
 * 直接复用 register.test.js 现成的 getLastRegisterError().type 分类(network/parse/
 * business)，不是新造的判断逻辑——network(接口无响应)和 parse(响应体解析失败，已在
 * 2026-12 实测验证过是"代理把请求错误转发到自己内网无关服务"的典型信号)视为疑似代理
 * 问题；business(含限流)走 worker 内部原有的"重试几次就放弃该账号"逻辑，不触发换代理。
 *
 * === 这套机制能覆盖项目里哪些"注册入口" ===
 * 项目里 70+ 个业务验证脚本(邀请转盘/六级分销/充提风控/性能压测等)是在同一个 k6 进程
 * 内部直接调用 register.test.js 的底层注册函数、注册完紧接着跑大量业务逻辑——这种
 * "进程内强耦合"场景技术上不可能接入"进程内动态换代理"(前面解释过的根本限制)，也用
 * 不上"3个一换"这个规则(它们通常一次只注册1~3个账号)。这套编排器服务的是"批量独立
 * 造账号"这个场景(即 scripts/register-account-k6.js 原来覆盖的定位)，不替换、也不
 * 改动 registerService.js 的现有3个导出函数(它们保持"进程内直接调用"，向后完全兼容)。
 */

const { spawn } = require('child_process');
const path = require('path');

const WORKER_SCRIPT = path.join(__dirname, '..', 'tests', 'api', 'login', '__registerProxyBatchWorker.test.js');
const PROXY_POOL_STORE = path.join(__dirname, '..', '..', 'scriptHub', 'server', 'proxyPoolStore.js');

const RESULT_START_MARKER = '__RESULT_START__';
const RESULT_END_MARKER = '__RESULT_END__';

const GROUP_SIZE = 3; // "3个新注册用户对应一个IP"——用户明确约定的分组大小
const MAX_CONSECUTIVE_PROXY_FAILURES = 5; // 连续换代理仍失败5次就彻底放弃代理模式

/**
 * spawn 一次 worker 子进程，跑 count 个账号；proxy 为 null 时不设代理环境变量。
 * @returns {Promise<object>} worker 回传的结果 JSON(见 worker 文件头注释里的字段说明)
 */
function runWorkerBatch({ tenantId, registerType, count, password, countryCode, proxy }) {
    return new Promise((resolve, reject) => {
        const args = [
            'run',
            '-e', `TENANT=${tenantId}`,
            '-e', `TYPE=${registerType}`,
            '-e', `COUNT=${count}`,
            '-e', `PASSWORD=${password}`,
        ];
        if (countryCode) {
            args.push('-e', `COUNTRY_CODE=${countryCode}`);
        }

        const env = { ...process.env };
        if (proxy) {
            const proxyUrl = `http://${proxy.ip}:${proxy.port}`;
            env.HTTP_PROXY = proxyUrl;
            env.HTTPS_PROXY = proxyUrl;
            args.push('-e', 'USE_PROXY=true');
        } else {
            // 不开代理这次运行：显式清掉可能从父进程继承来的代理环境变量，避免调用方
            // 所在终端本身设置了 HTTP_PROXY 导致"不开代理"分支被动走了代理。
            delete env.HTTP_PROXY;
            delete env.HTTPS_PROXY;
            delete env.http_proxy;
            delete env.https_proxy;
        }
        args.push(WORKER_SCRIPT);

        const child = spawn('k6', args, { env, windowsHide: true });

        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });

        child.on('error', (err) => {
            reject(new Error(`无法启动 k6 子进程: ${err.message}`));
        });

        child.on('close', (code) => {
            const startIdx = stdout.indexOf(RESULT_START_MARKER);
            const endIdx = stdout.indexOf(RESULT_END_MARKER);
            if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
                reject(new Error(
                    `worker 子进程未按约定输出结果标记(退出码${code})，无法解析结果。` +
                    `stdout末尾500字符: ${stdout.slice(-500)}` +
                    (stderr ? `\nstderr末尾500字符: ${stderr.slice(-500)}` : '')
                ));
                return;
            }
            const jsonText = stdout.slice(startIdx + RESULT_START_MARKER.length, endIdx).trim();
            try {
                resolve(JSON.parse(jsonText));
            } catch (e) {
                reject(new Error(`worker 子进程结果 JSON 解析失败: ${e.message}；原始片段: ${jsonText.slice(0, 300)}`));
            }
        });
    });
}

/**
 * 批量注册账号，按需走免费代理IP。
 *
 * @param {object} opts
 * @param {string} opts.tenantId - 租户ID
 * @param {'phone'|'email'} [opts.registerType='phone']
 * @param {number} [opts.count=1] - 总共要注册几个账号
 * @param {string} [opts.password='qwer1234']
 * @param {string|null} [opts.countryCode=null]
 * @param {boolean} [opts.useProxy=false] - 开启后走"3个一组+换代理失败重试+连续5次放弃"
 *   的代理模式；关闭(默认)时等价于一次性直接跑完，不设任何代理，行为与改造前一致。
 * @param {(msg:string)=>void} [opts.onLog=console.log] - 进度日志回调
 * @returns {Promise<{accounts:object[], businessFailures:object[], groups:object[], proxyAbandoned:boolean}>}
 */
async function registerAccountsWithProxySwitch(opts) {
    const {
        tenantId,
        registerType = 'phone',
        count = 1,
        password = 'qwer1234',
        countryCode = null,
        useProxy = false,
        onLog = console.log,
    } = opts || {};

    if (!tenantId) throw new Error('registerAccountsWithProxySwitch: tenantId 必填');
    if (!count || count < 1) throw new Error('registerAccountsWithProxySwitch: count 必须 >= 1');

    const allAccounts = [];
    const allBusinessFailures = [];
    const groupLogs = [];

    if (!useProxy) {
        onLog(`[代理注册编排器] useProxy=false，不走代理，一次性注册全部 ${count} 个账号`);
        const result = await runWorkerBatch({ tenantId, registerType, count, password, countryCode, proxy: null });
        allAccounts.push(...result.accounts);
        allBusinessFailures.push(...result.businessFailures);
        groupLogs.push({ groupIndex: 0, requestedCount: count, proxy: null, result });
        if (result.proxySuspectedFailure) {
            // 不开代理时理论上不该出现"疑似代理原因"（没设代理环境变量，network类错误更可能
            // 是真实网络问题），如实记录但不触发任何换代理逻辑，调用方可看 groups 明细判断。
            onLog(`[代理注册编排器] ⚠️ 未开代理的这次运行仍出现疑似网络原因中断，剩余 ${count - result.completedCount} 个账号未处理，请检查网络本身`);
        }
        return { accounts: allAccounts, businessFailures: allBusinessFailures, groups: groupLogs, proxyAbandoned: false };
    }

    const { getRandomWorkingProxy } = require(PROXY_POOL_STORE);

    let remaining = count;
    let consecutiveProxyFailures = 0;
    let proxyAbandoned = false;
    let groupIndex = 0;

    while (remaining > 0) {
        groupIndex++;
        const groupSize = Math.min(GROUP_SIZE, remaining);

        if (proxyAbandoned) {
            onLog(`[代理注册编排器] 第${groupIndex}组：已放弃代理模式，直接走本地IP注册 ${groupSize} 个账号`);
            const result = await runWorkerBatch({ tenantId, registerType, count: groupSize, password, countryCode, proxy: null });
            allAccounts.push(...result.accounts);
            allBusinessFailures.push(...result.businessFailures);
            groupLogs.push({ groupIndex, requestedCount: groupSize, proxy: null, abandonedProxy: true, result });
            remaining -= groupSize;
            continue;
        }

        let pendingInGroup = groupSize;
        let groupDone = false;

        while (!groupDone) {
            onLog(`[代理注册编排器] 第${groupIndex}组：正在获取一个可用代理IP...`);
            const proxyResult = await getRandomWorkingProxy();

            if (!proxyResult.ok) {
                onLog(`[代理注册编排器] ⚠️ 代理池暂时没有可用IP(${proxyResult.reason})，按一次"换代理失败"计入连续失败计数`);
                consecutiveProxyFailures++;
            } else {
                const proxy = proxyResult.proxy;
                onLog(`[代理注册编排器] 第${groupIndex}组：使用代理 ${proxy.ip}:${proxy.port}(延迟${proxyResult.latencyMs}ms)，本轮注册 ${pendingInGroup} 个账号`);

                const result = await runWorkerBatch({ tenantId, registerType, count: pendingInGroup, password, countryCode, proxy });
                allAccounts.push(...result.accounts);
                allBusinessFailures.push(...result.businessFailures);
                groupLogs.push({ groupIndex, requestedCount: pendingInGroup, proxy, result });

                if (!result.proxySuspectedFailure) {
                    // 这一轮没有因代理原因中断——哪怕里面有业务原因放弃的账号，也视为"这组
                    // 处理完了"，连续失败计数器重置，进入下一组继续换新代理。
                    consecutiveProxyFailures = 0;
                    groupDone = true;
                    break;
                }

                // 疑似代理原因中断：worker 已完成 completedCount 个，剩下的换新代理重试
                const justCompleted = result.completedCount;
                pendingInGroup = pendingInGroup - justCompleted;
                consecutiveProxyFailures++;
                onLog(
                    `[代理注册编排器] ❌ 第${groupIndex}组疑似代理原因中断(${result.lastErrorType}: ` +
                    `${result.lastErrorDetail ? result.lastErrorDetail.msg : ''})，已完成${justCompleted}个，` +
                    `剩余${pendingInGroup}个，连续失败计数=${consecutiveProxyFailures}/${MAX_CONSECUTIVE_PROXY_FAILURES}`
                );
            }

            if (consecutiveProxyFailures >= MAX_CONSECUTIVE_PROXY_FAILURES) {
                onLog(
                    `[代理注册编排器] ⛔ 连续${MAX_CONSECUTIVE_PROXY_FAILURES}次换代理仍失败，彻底放弃代理模式，` +
                    `本组剩余${pendingInGroup}个及之后所有账号改为本地IP直接注册`
                );
                proxyAbandoned = true;
                if (pendingInGroup > 0) {
                    const result = await runWorkerBatch({ tenantId, registerType, count: pendingInGroup, password, countryCode, proxy: null });
                    allAccounts.push(...result.accounts);
                    allBusinessFailures.push(...result.businessFailures);
                    groupLogs.push({ groupIndex, requestedCount: pendingInGroup, proxy: null, abandonedProxy: true, result });
                }
                groupDone = true;
            }
        }

        remaining -= groupSize;
    }

    onLog(
        `[代理注册编排器] 全部完成：共${count}个名额，成功${allAccounts.length}个，业务原因放弃${allBusinessFailures.length}个` +
        (proxyAbandoned ? '，期间已放弃代理模式改走本地IP' : '')
    );

    return { accounts: allAccounts, businessFailures: allBusinessFailures, groups: groupLogs, proxyAbandoned };
}

module.exports = { registerAccountsWithProxySwitch };
