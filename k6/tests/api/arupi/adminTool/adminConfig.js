/**
 * AR Wallet 后台运维工具（ar-wallet-test.arbpay.xin）的配置。
 *
 * 这是跟 ../arupiApi.js（会员直登录那套 /ar-auth/oauth/token + /ar-wallet/sellCenter/*，
 * 域名 apiarb-sit.35456462.com / arwallet-sit.35456462.com）完全不同的另一套系统：
 *   - 2026-12-01 实测发现，真实的"卖单拆单"现在是通过这个后台工具手动/批量下单的，
 *     工具内部用商户签名身份代会员调用同一个旧撮合后端（响应里还能看到旧系统的
 *     `code:"1"`/`platformOrder` 字段），不需要会员自己的手机号密码。
 *   - 鉴权是管理员账密 -> POST /admin/login -> Bearer <admin_access_token>（JWT），
 *     跟会员RSA加密登录是两码事。
 *   - 下单字段（抓包 + 读前端打包JS源码 MemberManagement-*.js 逐一核对确认，非猜测）：
 *     POST /sell/create
 *     { member_id, amount, upiId, upiAddress, sellMemberId, orderType:"BATCH",
 *       environment, merchant_profile_id }
 *
 * 管理员账号密码属于真实凭据（哪怕只是SIT环境），不写进代码/样例文件。
 * 优先级：命令行 -e ARUPI_ADMIN_USERNAME/ARUPI_ADMIN_PASSWORD > 项目根目录 .env 里的同名键。
 */

import { getEnvValue } from '../../../../config/envFileLoader.js';

export const ADMIN_BASE_URL = __ENV.ARUPI_ADMIN_BASE_URL || 'http://ar-wallet-test.arbpay.xin/api/v1';

export const ADMIN_USERNAME = __ENV.ARUPI_ADMIN_USERNAME || getEnvValue('ARUPI_ADMIN_USERNAME', '');
export const ADMIN_PASSWORD = __ENV.ARUPI_ADMIN_PASSWORD || getEnvValue('ARUPI_ADMIN_PASSWORD', '');

/** 对应后台"当前商户环境/商户画像"——目前实测登录后默认就是这一组 */
export const ENVIRONMENT = __ENV.ARUPI_ADMIN_ENVIRONMENT || 'SIT';
export const MERCHANT_PROFILE_ID = __ENV.ARUPI_ADMIN_MERCHANT_PROFILE_ID || 'legacy-sit-default';

/**
 * 批量卖出的金额区间：对应前端 SellDialog 组件里 ge() 的生成规则——
 * [minAmount, maxAmount] 区间内按100为步长随机取值（跟前端UI默认值一致：100~5000）。
 */
export const SELL_MIN_AMOUNT = Number(__ENV.ARUPI_ADMIN_SELL_MIN_AMOUNT || 1000);
export const SELL_MAX_AMOUNT = Number(__ENV.ARUPI_ADMIN_SELL_MAX_AMOUNT || 2000);

/** 只想对某一个具体会员批量压测时指定它的 username（即会员手机号/登录名），不填则轮询整份会员列表 */
export const TARGET_MEMBER_USERNAME = __ENV.ARUPI_ADMIN_SELL_MEMBER_USERNAME || '';

/** 批量卖出的并发VU数 / 总笔数（对应 k6 shared-iterations executor） */
export const SELL_VUS = Number(__ENV.ARUPI_ADMIN_SELL_VUS || 3);
export const SELL_ORDER_COUNT = Number(__ENV.ARUPI_ADMIN_SELL_COUNT || 10);
