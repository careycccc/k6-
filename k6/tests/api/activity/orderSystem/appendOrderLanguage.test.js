/**
 * 可直接执行的入口：给当前租户（__ENV.TENANT_ID）的工单类型批量补全指定语言翻译。
 *
 * 用法：
 *   k6 run -e TENANT_ID=3008 -e TARGET_LANG=id k6/tests/api/activity/orderSystem/appendOrderLanguage.test.js
 *
 * TARGET_LANG 不传时默认 'id'（印尼语）。新开一个只支持别的语言的站点时，
 * 改传对应 code 即可（需先在 oderyconfig.js/createOrder.js/createOrdersystem.js/
 * languageConfig.js/tenantLanguageConfig.js 里补好该语言的翻译配置，见
 * appendOrderLanguage.js 顶部注释）。
 */
import { AdminLogin } from '../../login/adminlogin.test.js';
import { appendOrderLanguage } from './appendOrderLanguage.js';
import { logger } from '../../../../libs/utils/logger.js';

export const options = { vus: 1, iterations: 1 };

export default function () {
    const tenantId = __ENV.TENANT_ID;
    const targetLang = __ENV.TARGET_LANG || 'id';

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

    const result = appendOrderLanguage({ token, forceTenant: true }, targetLang, { onlyIds });
    logger.info(`[appendOrderLanguage.test] 结果: ${JSON.stringify(result)}`);
}
