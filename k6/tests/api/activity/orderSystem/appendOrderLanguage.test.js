/**
 * 可直接执行的入口：给当前租户（__ENV.TENANT_ID）的工单类型批量补全显示语言。
 *
 * 用法：
 *   # 不传 TARGET_LANG：自动按 tenantLanguageConfig.js 里这个租户配置的
 *   # 全部语言依次补全（多语言站点场景，2026-12-29 用户明确要求新增，
 *   # 见下方"多语言站点"说明）
 *   k6 run -e TENANT_ID=3004 k6/tests/api/activity/orderSystem/appendOrderLanguage.test.js
 *
 *   # 传 TARGET_LANG：只补这一种语言（单语言站点，或者只想单独修一种语言时用）
 *   k6 run -e TENANT_ID=3008 -e TARGET_LANG=id k6/tests/api/activity/orderSystem/appendOrderLanguage.test.js
 *
 * 多语言站点（2026-12-29 新增）：3008 目前只配了印尼语一种显示语言
 * （tenantLanguageConfig.js 的 TENANT_LANGUAGES['3008'] = ['id']），之前
 * 脚本只认一次跑一种语言够用；但像 3004 这类站点同时支持 hi/en/zh 三种
 * （甚至更多）语言，逐个手动换 TARGET_LANG 跑三次太麻烦，也容易漏掉某个
 * 语言。所以不传 TARGET_LANG 时，改为自动从 tenantLanguageConfig.js 的
 * getTenantDefaultLanguages(tenantId) 读出这个租户配置的全部语言，依次对
 * 每种语言各跑一遍 appendOrderLanguage()——对 3008 这种单语言站点效果不变
 * （数组里只有一个 'id'，跟之前行为完全一样），对多语言站点则一次性把
 * 每种语言都补全，不需要用户手动跑多次。
 *
 * 新语言仍需先在 oderyconfig.js/createOrder.js/createOrdersystem.js/
 * languageConfig.js/tenantLanguageConfig.js 里补好该语言的翻译配置，见
 * appendOrderLanguage.js 顶部注释。
 */
import { AdminLogin } from '../../login/adminlogin.test.js';
import { appendOrderLanguage } from './appendOrderLanguage.js';
import { getTenantDefaultLanguages } from '../../../../config/tenantLanguageConfig.js';
import { logger } from '../../../../libs/utils/logger.js';

export const options = { vus: 1, iterations: 1 };

export default function () {
    const tenantId = __ENV.TENANT_ID;

    if (!tenantId) {
        logger.error('[appendOrderLanguage.test] 未传 TENANT_ID，请用 -e TENANT_ID=xxxx 指定租户');
        return;
    }

    const token = AdminLogin(true, tenantId);
    if (!token) {
        logger.error(`[appendOrderLanguage.test] 租户 ${tenantId} 登录失败，无法继续`);
        return;
    }

    const onlyIdsEnv = __ENV.ONLY_IDS;
    const onlyIds = onlyIdsEnv ? onlyIdsEnv.split(',').map((s) => Number(s.trim())) : undefined;

    // 不传 TARGET_LANG（或者传 'all'）→ 按这个租户配置的全部语言依次补全；
    // 传了具体 code（如 'id'）→ 只补这一种。
    const targetLangEnv = __ENV.TARGET_LANG;
    const targetLangs = (!targetLangEnv || targetLangEnv === 'all')
        ? getTenantDefaultLanguages(tenantId)
        : [targetLangEnv];

    logger.info(`[appendOrderLanguage.test] 租户 ${tenantId} 本次补全语言: ${targetLangs.join(', ')}`);

    const results = [];
    for (const lang of targetLangs) {
        logger.info(`[appendOrderLanguage.test] ========== 开始补全语言 "${lang}" ==========`);
        const result = appendOrderLanguage({ token, forceTenant: true }, lang, { onlyIds });
        results.push({ lang, ...result });
        logger.info(`[appendOrderLanguage.test] 语言 "${lang}" 结果: ${JSON.stringify(result)}`);
    }

    const totalSuccess = results.reduce((sum, r) => sum + (r.successCount || 0), 0);
    const totalFailed = results.reduce((sum, r) => sum + (r.failedCount || 0), 0);
    const totalSkipped = results.reduce((sum, r) => sum + (r.skippedCount || 0), 0);
    logger.info(`[appendOrderLanguage.test] ========== 全部语言处理完成: 共 ${targetLangs.length} 种语言, 成功=${totalSuccess}, 失败=${totalFailed}, 跳过=${totalSkipped} ==========`);
    logger.info(`[appendOrderLanguage.test] 逐语言明细: ${JSON.stringify(results)}`);
}
