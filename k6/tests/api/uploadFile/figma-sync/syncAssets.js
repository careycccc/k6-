#!/usr/bin/env node
/**
 * 统一同步入口：从Figma抓图 → 更新对应商户后台模块的图片/内容
 *
 * 用法:
 *   node syncAssets.js --tenant=<商户ID> --figma=<Figma活动页链接> --module=active [选项]
 *
 * 必填参数:
 *   --tenant=<id>      商户/租户ID，如 3006
 *   --figma=<url>      Figma文件链接(从中解析fileKey，不要求精确到某个node，带不带node-id都行)
 *   --module=<name>    要同步的后台模块，当前只支持 active(系统活动/活动咨询)
 *
 * 可选参数:
 *   --languages=bn,en  要处理的语言，逗号分隔 (对应 k6 -e LANGUAGES=)。不传时自动按商户
 *                       计算默认值：该商户的主语言(config/tenantLanguageConfig.js 里
 *                       TENANT_LANGUAGES[tenant]数组第一个) + 英语，不包含中文zh——
 *                       zh是测试账号自己看的后台语言，不是给该商户真实用户用的语言。
 *   --exclude=28,29    要跳过、不触碰的 pageType 列表，逗号分隔 (对应 k6 -e EXCLUDE_PAGETYPES=)
 *   --dry-run          只做到"打印下载计划"为止，不实际下载/不触碰后台
 *
 * 核心设计(关键约束，不要在后续迭代中违背)：
 *   "Figma图层名→该用哪张图"这件事的匹配准确率，经实测对这类"活动_XXX_YYY"式页面
 *   不可靠(18个里9个自动候选实际是整页截图，必须人工逐张核实)，所以本工具不做"运行时
 *   动态匹配"，而是按 fileKey 去读已经人工审核确认过的缓存配置
 *   (tasks/mappings/<fileKey>.json)。某个fileKey第一次使用时，缓存必然不存在——这不是
 *   bug，是设计使然：此时本脚本会明确报错并说明需要先人工走一遍探索+审核流程产出这份
 *   配置，而不是假装"自动匹配"蒙混过关。缓存一旦生成，同一fileKey(即便给不同商户用，
 *   只要是同一套Figma换肤母版)后续调用才是真正全自动的。
 *
 * 模块扩展点：MODULE_HANDLERS 是模块名→处理器的映射，新增模块(如未来的"工单")在这里
 * 注册一个新的 handler 即可，不需要改动上面的通用流程(解析参数→找缓存→下载→分发更新)。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function parseArgs() {
    const args = {};
    process.argv.slice(2).forEach((arg) => {
        if (arg === '--dry-run') { args['dry-run'] = true; return; }
        const m = arg.match(/^--([^=]+)=(.*)$/);
        if (m) args[m[1]] = m[2];
    });
    return args;
}

/** 从Figma URL解析fileKey，兼容 /design/ 和 /file/ 两种格式，不要求带node-id */
function extractFileKey(figmaUrl) {
    const m = figmaUrl.match(/figma\.com\/(?:design|file)\/([a-zA-Z0-9]+)/);
    if (!m) throw new Error(`无法从URL解析出Figma fileKey，确认链接里包含 /design/<fileKey>/ 或 /file/<fileKey>/ 这种格式: ${figmaUrl}`);
    return m[1];
}

/**
 * 未显式传 --languages 时，按商户自动算默认语言：该商户的主语言(如3006的bn/3007的ur) + 英语。
 * 不包含zh——zh只是测试账号自己用的后台语言，真实商户用户不看中文。
 *
 * config/tenantLanguageConfig.js 用 export 语法写(供k6自己的转译引擎加载)，而本项目
 * package.json 全局是 "type":"commonjs"，Node原生CommonJS/动态import()都无法直接加载
 * 这个文件(试过动态import()，Node按package.json判成CJS去解析、在"export"处报语法错误)。
 * 为避免另开一份重复的"租户→语言"映射(两处配置迟早会改歧)，这里直接读取该文件源码文本，
 * 解析出 TENANT_LANGUAGES 对象字面量(用Function求值——输入是项目自身受信任的配置文件，
 * 不是外部输入，风险可控)，保持单一数据源；若该文件的导出结构发生变化导致解析失败，这里
 * 会直接报错，不会静默吞掉变化、算出一个错的默认值。
 */
function getDefaultLanguagesForTenant(tenantId) {
    const configPath = path.join(__dirname, '../../../../config/tenantLanguageConfig.js');
    const src = fs.readFileSync(configPath, 'utf8');
    const m = src.match(/export const TENANT_LANGUAGES\s*=\s*(\{[\s\S]*?\n\});/);
    if (!m) {
        throw new Error(`无法从 ${configPath} 解析出 TENANT_LANGUAGES，该文件格式可能已变化；可先显式传 --languages 绕开`);
    }
    // eslint-disable-next-line no-new-func -- 对自身仓库受信任配置文件的对象字面量求值，非外部输入
    const TENANT_LANGUAGES = new Function(`return ${m[1]};`)();
    const langs = TENANT_LANGUAGES[String(tenantId)];
    const primaryLang = (langs && langs[0]) || 'en';
    // 用Set去重：若某商户主语言恰好就是en，避免拼成"en,en"
    return Array.from(new Set([primaryLang, 'en'])).join(',');
}

function run(cmd, cmdArgs, cwd) {
    console.log(`\n$ ${cmd} ${cmdArgs.join(' ')}`);
    // 不用shell:true——它会让参数不经转义直接拼进shell命令行，对来自命令行的
    // --tenant/--figma等参数值存在命令注入风险。node/k6都是可执行文件，不经shell
    // 包装也能正常被spawnSync找到并执行，不需要shell。
    const result = spawnSync(cmd, cmdArgs, { cwd, encoding: 'utf8', stdio: 'inherit' });
    if (result.error) {
        console.error(`执行失败: ${result.error.message}`);
        return false;
    }
    return result.status === 0;
}

/**
 * module处理器注册表。新增模块(如未来的"工单")在这里加一项即可，
 * 通用流程(找缓存→下载→调用handler.update)不用改。
 */
const MODULE_HANDLERS = {
    active: {
        label: '系统活动(活动咨询)',
        mappingDir: path.join(__dirname, 'tasks/mappings'),
        downloadScript: path.join(__dirname, 'downloadSystemActiveBanners.js'),
        dispatchScript: path.join(__dirname, '../../activity/systemActive/createSystemActive_dispatch.js'),
        update(tenantId, { languages, exclude }) {
            const k6Args = ['run', '--summary-mode=disabled', '-q', '-e', `TENANT_ID=${tenantId}`];
            if (languages) k6Args.push('-e', `LANGUAGES=${languages}`);
            if (exclude) k6Args.push('-e', `EXCLUDE_PAGETYPES=${exclude}`);
            k6Args.push(this.dispatchScript);
            return run('k6', k6Args, path.dirname(this.dispatchScript));
        },
    },
    // worksheet: { ... } // 工单模块后续在这里补充实现
};

function main() {
    const args = parseArgs();
    const { tenant, figma, module: moduleName, exclude } = args;
    let languages = args.languages;
    const dryRun = !!args['dry-run'];

    if (!tenant || !figma || !moduleName) {
        console.error('用法: node syncAssets.js --tenant=<商户ID> --figma=<Figma链接> --module=active [--languages=bn,en] [--exclude=28,29] [--dry-run]');
        process.exit(1);
    }

    if (!languages) {
        try {
            languages = getDefaultLanguagesForTenant(tenant);
        } catch (e) {
            console.error(`按商户自动计算默认语言失败: ${e.message}`);
            process.exit(1);
        }
        console.log(`未指定--languages，按商户${tenant}自动计算默认语言(本商户语言+英语): ${languages}`);
    }

    const handler = MODULE_HANDLERS[moduleName];
    if (!handler) {
        console.error(`未知 --module=${moduleName}，当前已实现: ${Object.keys(MODULE_HANDLERS).join(', ')}`);
        process.exit(1);
    }

    let fileKey;
    try {
        fileKey = extractFileKey(figma);
    } catch (e) {
        console.error(e.message);
        process.exit(1);
    }

    console.log(`===== 同步任务 =====`);
    console.log(`商户: ${tenant}`);
    console.log(`模块: ${moduleName} (${handler.label})`);
    console.log(`Figma fileKey: ${fileKey}`);

    const mappingPath = path.join(handler.mappingDir, `${fileKey}.json`);
    if (!fs.existsSync(mappingPath)) {
        console.error(`\n❌ 未找到该Figma文件的映射配置: ${mappingPath}`);
        console.error(`这个fileKey还没有经过人工审核确认过"活动→图层"的匹配关系，不能假装自动匹配——`);
        console.error(`需要先对这个Figma文件走一遍扫描+人工核实流程，产出这份配置(格式参考已有的`);
        console.error(`tasks/mappings/TBdnPyme0vNtoclhFoOuZ8.json)，再重新执行本命令。`);
        process.exit(1);
    }
    console.log(`✅ 命中已缓存的映射配置: ${path.relative(__dirname, mappingPath)}`);

    // 第一步：下载图片
    console.log(`\n===== 第一步：下载图片 =====`);
    const dlArgs = [handler.downloadScript, `--mapping=${path.relative(__dirname, mappingPath)}`];
    if (dryRun) dlArgs.push('--dry-run');
    const dlOk = run('node', dlArgs, __dirname);
    if (!dlOk) { console.error('\n下载失败，终止'); process.exit(1); }

    if (dryRun) {
        console.log('\n[--dry-run] 到此为止，未触碰后台');
        return;
    }

    // 第二步：更新后台
    console.log(`\n===== 第二步：更新${handler.label} =====`);
    const upOk = handler.update(tenant, { languages, exclude });
    if (!upOk) { console.error('\n更新失败'); process.exit(1); }

    console.log('\n✅ 全部完成');
}

main();
