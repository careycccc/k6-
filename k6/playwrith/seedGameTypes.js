/**
 * 一次性种子脚本：把已经人工摸坐标验证通过的4款游戏(Limbo/Arcane Egypt/Hi-Lo/Mines)
 * 灌入 gameTypes/library.json 初始库。
 *
 * 依赖 vendor-explore-reports/ 下已有的截图文件，必须在主仓库运行(这些截图是脚本
 * 运行产物，不在worktree里)。重复运行会因为appendToLibrary检测到重复id而报错退出
 * (设计如此，避免重复种子污染库)。
 *
 * 用法: node seedGameTypes.js
 */
const path = require('path');
const { appendToLibrary } = require('./gameTypeClassifier');

const REPORTS_DIR = path.join(__dirname, 'vendor-explore-reports');
const VIEWPORT = { width: 430, height: 932 };

// 坐标全部按 VIEWPORT 换算成百分比(x/width, y/height)，详见对应验证记录里的原始像素坐标
const SEEDS = [
  {
    id: 'icg_limbo',
    screenshot: path.join(REPORTS_DIR, 'limbo_430x932.png'),
    record: {
      id: 'icg_limbo', vendor: 'ICG', gameName: 'Limbo', typeLabel: 'crash-single-click',
      viewport: VIEWPORT,
      coordRulePct: {
        skipText: 'SKIP',
        skipCoordPct: { x: 397 / 430, y: 551 / 932 },
        betCoordPct: { x: 215 / 430, y: 833 / 932 },
      },
      verifiedAt: new Date().toISOString(),
    },
  },
  {
    id: 'icg_arcaneegypt',
    screenshot: path.join(REPORTS_DIR, 'dryrun_ICG_2.png'),
    record: {
      id: 'icg_arcaneegypt', vendor: 'ICG', gameName: 'Arcane Egypt', typeLabel: 'slots-single-click',
      viewport: VIEWPORT,
      coordRulePct: {
        skipText: '',
        betCoordPct: { x: 215 / 430, y: 833 / 932 },
      },
      verifiedAt: new Date().toISOString(),
    },
  },
  {
    id: '9g_hilo',
    screenshot: path.join(REPORTS_DIR, 'dryrun_9G_0.png'),
    record: {
      id: '9g_hilo', vendor: '9G', gameName: 'Hi Lo', typeLabel: 'guess-continue-cashout',
      viewport: VIEWPORT,
      coordRulePct: {
        skipText: '',
        betCoordPct: { x: 215 / 430, y: 791 / 932 },
      },
      verifiedAt: new Date().toISOString(),
      notes: '连续猜测类，点一次BET只会生成未结算订单，需要补充猜测+CASH OUT交互才会真正结算',
    },
  },
  {
    id: '9g_mines',
    screenshot: path.join(REPORTS_DIR, 'dryrun_9G_2.png'),
    record: {
      id: '9g_mines', vendor: '9G', gameName: 'Mines', typeLabel: 'grid-pick-cashout',
      viewport: VIEWPORT,
      coordRulePct: {
        skipText: '',
        betCoordPct: { x: 243 / 430, y: 792 / 932 },
        gridCols: 5,
        gridRowPct: 373 / 932,
        cashOutCoordPct: { x: 243 / 430, y: 792 / 932 },
      },
      verifiedAt: new Date().toISOString(),
      notes: '排雷类，BET后需对每列各点一格才会真正结算；CASH OUT按钮跟BET同位置',
    },
  },
];

async function main() {
  console.log(`[SeedGameTypes] 准备写入${SEEDS.length}条种子记录...`);
  for (const seed of SEEDS) {
    try {
      await appendToLibrary(seed.record, seed.screenshot);
    } catch (e) {
      console.error(`[SeedGameTypes] ${seed.id} 写入失败: ${e.message}`);
    }
  }
  console.log('[SeedGameTypes] 完成');
}

main().catch((e) => { console.error('[SeedGameTypes] 异常:', e && e.stack ? e.stack : e); process.exitCode = 1; });
