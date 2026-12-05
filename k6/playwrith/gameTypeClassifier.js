/**
 * 游戏UI玩法类型库 —— 分类核心模块
 *
 * 职责：
 *   1. 维护 gameTypes/library.json(每条记录=一款已验证游戏的截图+坐标规则+CLIP embedding)
 *   2. classify(screenshotPath): 本地CLIP检索最相似的已知记录；分数不够时低频调用
 *      一次Claude视觉API做兜底确认；都不行就返回"未匹配"，交给调用方走人工流程。
 *   3. appendToLibrary(...): 人工摸完新游戏坐标、正式验证通过后，把这次的截图+坐标
 *      写回库里，下次遇到同类皮肤的游戏就能直接命中。
 *
 * 技术选型说明：
 *   - 本地语义检索用 @huggingface/transformers(Transformers.js) 跑CLIP
 *     (Xenova/clip-vit-base-patch32)，纯Node生态、CPU跑、不需要额外进程/Python环境。
 *     这个包是ESM-only，CommonJS文件里用动态import()加载。
 *   - 云端兜底用 @anthropic-ai/sdk 调用一次Claude视觉API，只在本地CLIP分数不够时
 *     才触发(低频)。没配置ANTHROPIC_API_KEY时这一层自动跳过，不影响主流程。
 *
 * 坐标约定：库里所有坐标都是"相对viewport宽高的百分比"(0~1)，不是绝对像素——
 * 这样换viewport尺寸也能按比例换算，是能跨样本复用的前提。
 */
const fs = require('fs');
const path = require('path');

const GAME_TYPES_DIR = path.join(__dirname, 'gameTypes');
const SCREENSHOTS_DIR = path.join(GAME_TYPES_DIR, 'screenshots');
const LIBRARY_FILE = path.join(GAME_TYPES_DIR, 'library.json');

const MATCH_THRESHOLD = parseFloat(process.env.CLIP_MATCH_THRESHOLD || '0.85');
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929';

let extractorPromise = null;
/** 懒加载CLIP特征提取pipeline，首次调用会自动下载模型文件并缓存，只做一次 */
async function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      return pipeline('image-feature-extraction', 'Xenova/clip-vit-base-patch32');
    })();
  }
  return extractorPromise;
}

/** 对一张截图算CLIP embedding(归一化向量，数组形式方便存JSON) */
async function computeEmbedding(imagePath) {
  const extractor = await getExtractor();
  const output = await extractor(imagePath, { pooling: 'mean', normalize: true });
  const arr = Array.from(output.data);
  // 实测发现pipeline的normalize:true在当前模型/版本组合下不生效(自比对点积远大于1)，
  // 这里手动补一次L2归一化兜底，确保返回的是真正的单位向量，cosineSim才会落在[-1,1]区间。
  const norm = Math.sqrt(arr.reduce((s, v) => s + v * v, 0));
  return norm > 0 ? arr.map((v) => v / norm) : arr;
}

function cosineSim(a, b) {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return dot; // 两个向量都已归一化，点积即余弦相似度
}

function ensureDirs() {
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

function loadLibrary() {
  ensureDirs();
  if (!fs.existsSync(LIBRARY_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'));
  } catch (e) {
    console.warn(`[GameTypeClassifier] library.json读取/解析失败，当作空库处理: ${e.message}`);
    return [];
  }
}

function saveLibrary(lib) {
  ensureDirs();
  fs.writeFileSync(LIBRARY_FILE, JSON.stringify(lib, null, 2));
}

/**
 * 云端兜底：把新截图 + Top候选记录的截图 + 各自typeLabel一起发给Claude视觉API，
 * 要求只回答"候选id"或"NEW"这种结构化结果，不做开放式对话。
 * 没有ANTHROPIC_API_KEY时直接返回{matchedId: null}，等效于跳过这一层。
 */
async function cloudConfirm(screenshotPath, candidateRecords) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !candidateRecords.length) return { matchedId: null, skipped: true };

  let Anthropic;
  try {
    Anthropic = require('@anthropic-ai/sdk');
  } catch (e) {
    console.warn('[GameTypeClassifier] @anthropic-ai/sdk 未安装，跳过云端兜底');
    return { matchedId: null, skipped: true };
  }
  const client = new Anthropic({ apiKey });

  const toImageBlock = (filePath) => {
    const data = fs.readFileSync(filePath).toString('base64');
    return { type: 'image', source: { type: 'base64', media_type: 'image/png', data } };
  };

  const content = [];
  content.push({ type: 'text', text: '这是一张三方博彩游戏客户端的截图(新游戏，加载完成后的初始画面)。' });
  content.push(toImageBlock(screenshotPath));
  content.push({ type: 'text', text: `下面是${candidateRecords.length}个已知"玩法类型"的参考截图，每张图后面标注它的id和类型描述。请判断新截图的玩法UI骨架(主操作按钮位置、交互方式)是否跟其中某一个高度一致(允许换了背景图/符号图案这种纯视觉皮肤差异，只看布局和交互逻辑是否一致)。` });
  candidateRecords.forEach((rec) => {
    content.push(toImageBlock(path.join(SCREENSHOTS_DIR, rec.screenshotFile)));
    content.push({ type: 'text', text: `↑候选 id="${rec.id}" typeLabel="${rec.typeLabel}"` });
  });
  content.push({ type: 'text', text: '只输出一个JSON对象，不要任何其它文字，格式严格为{"matchedId": "<候选id>"} 或 {"matchedId": null}（如果都不像任何一个候选，返回null）。' });

  const resp = await client.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 100,
    messages: [{ role: 'user', content }],
  });
  const text = (resp.content || []).map((b) => b.text || '').join('').trim();
  try {
    const parsed = JSON.parse(text.replace(/^```json\s*|```$/g, '').trim());
    return { matchedId: parsed.matchedId || null, raw: text };
  } catch (e) {
    console.warn(`[GameTypeClassifier] 云端兜底响应解析失败: ${text}`);
    return { matchedId: null, raw: text };
  }
}

/**
 * 核心分类函数。
 * 返回 { matched: true, source: 'local-clip'|'cloud-confirm', record, score }
 *   或 { matched: false, topCandidates: [...] }
 */
async function classify(screenshotPath) {
  const lib = loadLibrary();
  if (!lib.length) return { matched: false, topCandidates: [] };

  const emb = await computeEmbedding(screenshotPath);
  const ranked = lib
    .filter((r) => Array.isArray(r.embedding) && r.embedding.length)
    .map((r) => ({ record: r, score: cosineSim(emb, r.embedding) }))
    .sort((a, b) => b.score - a.score);

  if (ranked.length && ranked[0].score >= MATCH_THRESHOLD) {
    console.log(`[GameTypeClassifier] 本地CLIP命中: ${ranked[0].record.id} (score=${ranked[0].score.toFixed(4)})`);
    return { matched: true, source: 'local-clip', record: ranked[0].record, score: ranked[0].score };
  }

  console.log(`[GameTypeClassifier] 本地CLIP信心不足(最高分${ranked.length ? ranked[0].score.toFixed(4) : 'N/A'} < 阈值${MATCH_THRESHOLD})，尝试云端兜底...`);
  const top3 = ranked.slice(0, 3).map((r) => r.record);
  let cloudResult;
  try {
    cloudResult = await cloudConfirm(screenshotPath, top3);
  } catch (e) {
    console.warn(`[GameTypeClassifier] 云端兜底调用异常: ${e.message}`);
    cloudResult = { matchedId: null };
  }
  if (cloudResult.matchedId) {
    const rec = lib.find((r) => r.id === cloudResult.matchedId);
    if (rec) {
      console.log(`[GameTypeClassifier] 云端兜底命中: ${rec.id}`);
      return { matched: true, source: 'cloud-confirm', record: rec, score: null };
    }
  }
  console.log('[GameTypeClassifier] 未命中任何已知类型，判定为新游戏');
  return { matched: false, topCandidates: ranked.slice(0, 3) };
}

/**
 * 把新验证通过的样本写回库。screenshotPath是源截图路径(会被拷贝进screenshots/目录)。
 * record字段: id/vendor/gameName/typeLabel/viewport/coordRulePct/verifiedAt (embedding由本函数自动算)。
 */
async function appendToLibrary(record, screenshotPath) {
  ensureDirs();
  const lib = loadLibrary();
  if (lib.some((r) => r.id === record.id)) {
    throw new Error(`library中已存在id=${record.id}的记录，请换一个id或先删除旧记录`);
  }
  const destFile = `${record.id}.png`;
  fs.copyFileSync(screenshotPath, path.join(SCREENSHOTS_DIR, destFile));
  const embedding = await computeEmbedding(screenshotPath);
  const newRecord = { ...record, screenshotFile: destFile, embedding };
  lib.push(newRecord);
  saveLibrary(lib);
  console.log(`[GameTypeClassifier] 已写回类型库: id=${record.id}, 库当前共${lib.length}条记录`);
  return newRecord;
}

module.exports = { loadLibrary, saveLibrary, classify, appendToLibrary, computeEmbedding, cosineSim, GAME_TYPES_DIR, SCREENSHOTS_DIR, LIBRARY_FILE };
