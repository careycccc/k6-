#!/usr/bin/env node

/**
 * 给"在某个k6业务验证脚本内部顺带注册几个账号、注册完紧接着跑大量业务逻辑"这类场景
 * (项目里 70+ 个这样的脚本，比如邀请转盘审核、六级分销、充提风控等)提供的轻量辅助工具。
 *
 * === 为什么这类脚本接不了 proxyRegisterOrchestrator 那套"3个一换"的精细逻辑 ===
 * 这些脚本的注册调用是"在同一个k6进程内，注册完马上用这个账号做后续一连串业务操作"，
 * 跟 proxyRegisterOrchestrator 服务的"纯粹批量造账号、互相独立"场景不是一回事：
 *   1. k6 代理是进程级、启动时固定的(见 proxyRegisterOrchestrator.js 文件头的详细说明)，
 *      这些脚本一旦跑起来，代理设不设、设哪个，整个进程生命周期内都不能再变。
 *   2. 它们通常一次只注册1~3个账号就接着往后走完整个业务流程，根本用不上"3个新账号
 *      一换IP"这个批量规则。
 *   3. k6 沙箱没有 child_process，脚本内部没法自己去起一个新k6子进程换代理重试。
 *
 * 所以这类脚本能做到的"开关"，只能是粗粒度的："这一次整个k6进程运行要不要全程走某
 * 一个代理"——这本身是 k6 原生就支持的能力(HTTP_PROXY/HTTPS_PROXY 环境变量)，不需要
 * 改任何业务脚本代码。本工具只是省去"自己去 scriptHub 代理池页面点一下、复制IP、手
 * 动拼接命令"这几步手工操作，一键拿到可以直接粘贴执行的环境变量设置命令。
 *
 * 用法：
 *   node scripts/pickProxyEnv.js
 * 输出示例(同时给 PowerShell 和 bash 两种格式，各自复制对应的一段去跑)：
 *   # PowerShell:
 *   $env:HTTP_PROXY="http://1.2.3.4:8080"; $env:HTTPS_PROXY="http://1.2.3.4:8080"
 *   # bash/Git Bash:
 *   export HTTP_PROXY=http://1.2.3.4:8080 HTTPS_PROXY=http://1.2.3.4:8080
 *
 * 然后在同一个终端会话里紧接着跑原来的业务脚本命令即可(别忘了目标脚本的 options 里
 * 要加 insecureSkipTLSVerify: true，否则 HTTPS 请求会因证书链问题失败——这是走免费
 * 代理的已知限制，不是本工具的问题)。只验证"能不能拿到代理"，不碰任何注册/业务逻辑。
 */

const { getRandomWorkingProxy } = require('../scriptHub/server/proxyPoolStore.js');

async function main() {
    console.log('正在从免费代理池里筛选一个当前可用、延迟最低的代理IP...');
    const result = await getRandomWorkingProxy();

    if (!result.ok) {
        console.error(`❌ 没能找到可用代理：${result.reason}`);
        console.error('免费代理存活率本来就低，换个时间再试，或者直接用本地IP(不设置这两个环境变量)跑脚本。');
        process.exit(1);
    }

    const { ip, port } = result.proxy;
    const proxyUrl = `http://${ip}:${port}`;

    console.log(`✅ 已选中代理 ${proxyUrl}（延迟 ${result.latencyMs}ms，来源：${result.proxy.source}）`);
    console.log('');
    console.log('把下面对应你当前终端类型的一行复制粘贴执行，再紧接着跑你原来的 k6 命令：');
    console.log('');
    console.log('# PowerShell:');
    console.log(`$env:HTTP_PROXY="${proxyUrl}"; $env:HTTPS_PROXY="${proxyUrl}"`);
    console.log('');
    console.log('# bash / Git Bash:');
    console.log(`export HTTP_PROXY=${proxyUrl} HTTPS_PROXY=${proxyUrl}`);
    console.log('');
    console.log('⚠️ 记得目标脚本的 export const options 里要加 insecureSkipTLSVerify: true，');
    console.log('   否则走代理的 HTTPS 请求会因证书链问题失败(免费代理转发的已知限制)。');
    console.log('⚠️ 免费代理有时效性，建议拿到后尽快使用；用完想取消代理，重新打开一个终端即可。');
}

main().catch((e) => {
    console.error(`❌ 执行出错: ${e.message}`);
    process.exit(1);
});
