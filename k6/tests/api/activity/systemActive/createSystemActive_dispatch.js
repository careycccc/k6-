import { createSystemActive } from './createSystemActive.js';
import { logger } from '../../../../libs/utils/logger.js';
import { AdminLogin } from '../../login/adminlogin.test.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../../config/envconfig.js';

export default function () {
    // K6 requires a default function. We wrap the existing createSystemActive logic.
    const tenantId = __ENV.TENANT_ID || '3006';
    const token = AdminLogin(true, tenantId);

    if (!token) {
        logger.error(`[createSystemActive_dispatch] 后台登录失败，无法创建活动`);
        return;
    }

    // 2026-11-23修复：原来只登录拿token，没有把ENV_CONFIG切到对应租户的域名，
    // 导致后续uploadFile/sendRequest全部打到默认/集团域名，后台报"Tenant id not
    // match with domain url"(msgCode 8011)，图片上传全部静默失败、活动全部跳过。
    const envConfig = getEnvByTenantId(tenantId);
    if (tenantId !== '3004') Object.assign(ENV_CONFIG, envConfig);

    logger.info(`[createSystemActive_dispatch] Executing createSystemActive flow for platform: ${tenantId}`);

    const result = createSystemActive({ token: token });

    logger.info(`[createSystemActive_dispatch] Result: ${JSON.stringify(result)}`);
}
