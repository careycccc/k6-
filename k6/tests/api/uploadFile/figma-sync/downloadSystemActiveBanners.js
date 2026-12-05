#!/usr/bin/env node
/**
 * 系统活动(ActivityInformation) Banner图片下载脚本
 *
 * 用途：按 tasks/systemActiveMapping.<商户>.json 里固化的"活动→Figma node-id"映射，
 * 批量下载图片，按 pageType.png 命名，存到 ../img/systemActive/ 目录，
 * 供 uploadSystemActive.js / createSystemActive.js 读取上传。
 *
 * 设计要点：映射关系是人工探索+确认后的固定产物(不做任何运行时动态搜索/深度遍历)，
 * 全程只调用 1 次 Figma /v1/images 接口拿下载链接——这是本脚本唯一会受 Figma REST
 * API 限流影响的地方，已内置指数退避重试。真正下载图片字节走 Figma 返回的 CDN 直链，
 * 不再经过 Figma API，不受同一限流约束。
 *
 * 换商户/换Figma文件：node-id是Figma文件专属的，不能跨文件直接复用(除非该文件确认
 * 是从同一母版换肤出来的，可先抽查几个关键id)。需要先对新Figma文件重新走一遍"扫描
 * 活动页→按活动名找banner→人工核实是否单张干净图"的探索流程(不是能跳过的自动化步骤)，
 * 产出一份新的 tasks/systemActiveMapping.<商户>.json，再用 --mapping 指定使用它。
 *
 * 用法: node downloadSystemActiveBanners.js [--dry-run] [--mapping=<相对本目录的路径>]
 *   --dry-run          只打印下载计划，不实际调用API/写文件
 *   --mapping=<path>   指定映射配置文件，默认 tasks/systemActiveMapping.3006.json
 *                       例: --mapping=tasks/systemActiveMapping.3007.json
 */
const https = require('https');
const fs = require('fs');
const path = require('path');

const DRY_RUN = process.argv.includes('--dry-run');
const mappingArg = process.argv.find((a) => a.startsWith('--mapping='));
const MAPPING_RELATIVE_PATH = mappingArg ? mappingArg.slice('--mapping='.length) : 'tasks/systemActiveMapping.3006.json';

const CONFIG_PATH = path.join(__dirname, 'core/figma-sync-config.json');
const MAPPING_PATH = path.join(__dirname, MAPPING_RELATIVE_PATH);
const OUTPUT_DIR = path.join(__dirname, '../img/systemActive');

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function rawHttpsGet(url, headers) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers: headers || {} }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks) }));
        }).on('error', reject);
    });
}

/** 调用Figma API，429时指数退避重试；其它非200错误直接返回(不重试，避免对非限流错误空耗时间) */
async function figmaApiGet(apiPath, token, maxRetry = 5) {
    for (let attempt = 1; attempt <= maxRetry; attempt++) {
        const res = await rawHttpsGet(`https://api.figma.com${apiPath}`, { 'X-Figma-Token': token });
        if (res.code === 200) return { code: 200, body: res.body.toString('utf8') };
        if (res.code === 429 && attempt < maxRetry) {
            const waitMs = 15000 * attempt;
            console.log(`[限流重试] 第${attempt}次调用被限流，等待${waitMs / 1000}秒后重试...`);
            await sleep(waitMs);
            continue;
        }
        return { code: res.code, body: res.body.toString('utf8') };
    }
}

/**
 * 根据映射配置，生成本次下载计划：精确匹配项直接用；兜底项从候选池里有放回随机挑选。
 * 候选池数量通常远小于需要兜底的活动数(池子就那么几张人工核实过的干净banner)，
 * 用"不放回抽样"在池子用完后会退化成全部固定复用同一张，所以改成每次独立随机，
 * 重复是预期内的(已跟用户确认"重复无所谓")，但至少各候选能大致均匀分布，不会
 * 出现"9个兜底里8个都是同一张图"这种极端情况。
 */
function buildDownloadPlan(mapping) {
    const plan = mapping.mappings.map((m) => ({
        pageType: m.pageType,
        nodeId: m.nodeId,
        nodeName: m.nodeName,
        source: 'matched',
    }));

    const pool = mapping.fallbackPool;
    for (const fb of mapping.fallbackPageTypes) {
        const picked = pool[Math.floor(Math.random() * pool.length)];
        plan.push({
            pageType: fb.pageType,
            nodeId: picked.nodeId,
            nodeName: picked.nodeName,
            source: 'fallback',
        });
    }
    return plan;
}

async function main() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const mapping = JSON.parse(fs.readFileSync(MAPPING_PATH, 'utf8'));
    const token = config.figmaAccessToken;
    const fileKey = mapping.fileKey;

    console.log(`使用映射配置: ${MAPPING_RELATIVE_PATH}`);
    console.log(`Figma文件: ${mapping.fileName || '(未命名)'} (fileKey=${fileKey})`);

    const plan = buildDownloadPlan(mapping);

    console.log(`===== 系统活动Banner下载计划(共${plan.length}个) =====`);
    plan.forEach((p) => {
        console.log(`  pageType=${p.pageType} <- ${p.nodeName} (${p.nodeId}) [${p.source === 'matched' ? '精确匹配' : '随机兜底'}]`);
    });

    if (DRY_RUN) {
        console.log('\n[--dry-run] 预览模式，未实际调用API/下载');
        return;
    }

    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        console.log(`\n创建输出目录: ${OUTPUT_DIR}`);
    }

    // 唯一一次Figma API调用：批量拿全部node的图片下载链接
    const allIds = plan.map((p) => p.nodeId).join(',');
    console.log(`\n调用Figma images接口(1次，含${plan.length}个node-id)...`);
    const imgRes = await figmaApiGet(`/v1/images/${fileKey}?ids=${encodeURIComponent(allIds)}&format=png&scale=2`, token);

    if (imgRes.code !== 200) {
        console.error(`获取图片下载链接失败: HTTP ${imgRes.code}`);
        console.error(imgRes.body.substring(0, 500));
        process.exitCode = 1;
        return;
    }

    let imgData;
    try {
        imgData = JSON.parse(imgRes.body);
    } catch (e) {
        console.error('响应JSON解析失败:', e.message);
        process.exitCode = 1;
        return;
    }
    if (imgData.err) {
        console.error(`Figma接口返回错误: ${imgData.err}`);
        process.exitCode = 1;
        return;
    }

    // 逐个从CDN下载图片字节(不再走Figma API，不受同一限流约束)
    console.log('\n开始下载图片...');
    let successCount = 0;
    let failedCount = 0;
    const results = [];

    for (const p of plan) {
        const downloadUrl = imgData.images[p.nodeId];
        if (!downloadUrl) {
            console.error(`❌ pageType=${p.pageType}: Figma未返回下载链接(节点可能不存在或无可渲染内容)`);
            failedCount++;
            results.push({ pageType: p.pageType, success: false, reason: 'no_download_url' });
            continue;
        }
        try {
            const dl = await rawHttpsGet(downloadUrl);
            if (dl.code !== 200) throw new Error(`CDN返回HTTP ${dl.code}`);
            const outPath = path.join(OUTPUT_DIR, `${p.pageType}.png`);
            fs.writeFileSync(outPath, dl.body);
            console.log(`✅ pageType=${p.pageType} -> ${p.pageType}.png (${dl.body.length} bytes) [${p.nodeName}]`);
            successCount++;
            results.push({ pageType: p.pageType, success: true, bytes: dl.body.length });
        } catch (e) {
            console.error(`❌ pageType=${p.pageType} 下载失败: ${e.message}`);
            failedCount++;
            results.push({ pageType: p.pageType, success: false, reason: e.message });
        }
        await sleep(200); // 轻微节流，CDN一般无限流但保守一点
    }

    console.log(`\n===== 下载完成 =====`);
    console.log(`成功: ${successCount}  失败: ${failedCount}  总计: ${plan.length}`);
    console.log(`输出目录: ${OUTPUT_DIR}`);

    if (failedCount > 0) {
        console.log('\n失败明细:');
        results.filter((r) => !r.success).forEach((r) => console.log(`  pageType=${r.pageType}: ${r.reason}`));
        process.exitCode = 1;
    }
}

main().catch((e) => {
    console.error('脚本异常退出:', e && e.stack ? e.stack : e);
    process.exitCode = 1;
});
