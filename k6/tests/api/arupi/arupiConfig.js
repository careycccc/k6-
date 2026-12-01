/**
 * ARUPI（arwallet/arb 钱包交易所）压测配置。
 *
 * 这是一套跟项目现有租户体系（3001-3007，走 k6/config/envconfig.js 的 ENV_<租户ID>_*）
 * 完全独立的外部系统：域名是 apiarb-sit.35456462.com / arwallet-sit.35456462.com，鉴权是
 * /ar-auth/oauth/token + RSA 加密密码（不是项目自己的 MD5 签名体系），业务接口在 /ar-wallet/
 * 下。因此没有塞进 envconfig.js 的数字租户映射，单独放在这个文件里，用自己的环境变量
 * （ARUPI_* 前缀）覆盖，不走 .env / ENV_<租户ID>_* 这套机制。
 *
 * 源脚本：卖单拆单.jmx（JMeter），6 个 ThreadGroup 对应本目录 sellOrderSplit.test.js 里
 * 的 setup() + 4 个 scenario。
 */

/** 域名可通过环境变量覆盖，默认沿用 jmx 里的 SIT 域名 */
export const BASE_URL = __ENV.ARUPI_BASE_URL || 'https://apiarb-sit.35456462.com';
export const WALLET_ORIGIN = __ENV.ARUPI_WALLET_ORIGIN || 'https://arwallet-sit.35456462.com';

/** 登录接口固定走 Basic member:member（jmx 原样） */
export const LOGIN_BASIC_AUTH = 'Basic bWVtYmVyOm1lbWJlcg==';

/**
 * 登录密码 RSA 公钥（SubjectPublicKeyInfo，PEM 去头尾/去换行后的 Base64）。
 * 这是服务端公开发给所有客户端用来加密登录密码的公钥，不是密钥/密码，可以提交到代码库。
 * 来源：jmx 里 JSR223PreProcessor「登录密码 RSA 加密」脚本的默认值；也支持用
 * ARUPI_LOGIN_PUBLIC_KEY 环境变量覆盖，方便 SIT 轮换公钥后不用改代码。
 */
export const LOGIN_PUBLIC_KEY_B64 = __ENV.ARUPI_LOGIN_PUBLIC_KEY ||
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnzA9WqxhJ/07yXMOaprWV27URPslJjQ6Ye1tpXXom77J9wD/HzYnUQx4sVfLy9AaCoXRqCMxM8+djTPwnY0+/9k52c94Cd2qTOXC6qo4nC/77aRyaIbb24KulifUKFZ6X4/cYF3ugMyyI2eK12uFWF/GYEfc121YETKdbaEB5eFlPHUaSw27QNo+eNuF8zdTC2JRPPBIZ3oa+Nj4Xh3iQ6bXmGNH7BXRlrlhG4pLX1XiP0K1guHxVsjCcqdBx366gu3J1a4EyFOabI+hwhbsNp+zms4L3Q37SHfz3SsOJ0i4delKwxgxeRNWUzqZGluDXXRbfwXkBA14iQSEuLKXuwIDAQAB';

/** jmx 里登录用的默认密码（同样是写死在 jmx 自己的 User Defined Variables 里的测试环境值，非密钥） */
export const DEFAULT_LOGIN_PASSWORD = __ENV.ARUPI_LOGIN_PASSWORD || 'Abc12345';

/**
 * jmx 各 HTTPSamplerProxy 上原样抓包的设备/环境相关头。这些值是某一次具体抓包时的快照
 * （比如 deviceid 在「卖出前校验」里甚至直接是字符串 "undefined"），不是按账号动态计算出来的，
 * 这里原样保留以求转换忠实；如果后端其实不校验这些值，可以按需精简。
 */
export const COMMON_HEADERS = {
  'accept': 'application/json, text/plain, */*',
  'accept-language': 'zh-CN,zh;q=0.9',
  'content-type': 'application/json',
  'devicecode': 'ed47738bc33c3d28a6cda7501d0a311c',
  'deviceid': 'fXUse3ahJIwpwujbAbQpFf:APA91bFIAH30eQ-XQf_7ZJpdRty_X8lzNhj1P1orNOEa5vHMt1uqrrTMnC-24WOJNGZYuvu6QnjdVspOU-054FVenkC7jreJNqrRJgQsCgYOKORI7bU2nGw',
  'devicetype': '3',
  'language': '3',
  'origin': WALLET_ORIGIN,
  'referer': WALLET_ORIGIN + '/',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36'
};

/**
 * 「卖出前校验」/「取消卖单」里 jmx 抓包带了一个固定 memberid 头，但登录/获取UPI/卖出/
 * 买入等接口都没有带——明显是某次抓包时浏览器自身状态里残留的值，不是按当前登录账号算出来的，
 * 大概率是抓包操作留下的噪音而非真实业务契约。这里按需保留为可覆盖常量，默认沿用 jmx 原值；
 * 如果压测时发现跟后端权限校验有冲突，直接把这两个用到它的请求头去掉即可。
 */
export const LEGACY_MEMBERID_HEADER = __ENV.ARUPI_LEGACY_MEMBERID || '10000062775';

/** 各 scenario 的 VU 数 / 节奏，默认沿用 jmx 原 ThreadGroup 配置，可用环境变量覆盖做小流量试跑 */
export const SCENARIO_CONFIG = {
  // ThreadGroup「卖出拆单-有登录接口」：200线程/120秒爬坡/总时长360秒
  sellWithLogin: {
    vus: Number(__ENV.ARUPI_SELL_LOGIN_VUS || 200),
    rampUp: __ENV.ARUPI_SELL_LOGIN_RAMPUP || '120s',
    holdFor: __ENV.ARUPI_SELL_LOGIN_HOLD || '240s' // 总时长360s = 120s爬坡 + 240s持续
  },
  // ThreadGroup「卖出拆单-无登录接口」：200线程/120秒爬坡/总时长360秒
  sellWithToken: {
    vus: Number(__ENV.ARUPI_SELL_TOKEN_VUS || 200),
    rampUp: __ENV.ARUPI_SELL_TOKEN_RAMPUP || '120s',
    holdFor: __ENV.ARUPI_SELL_TOKEN_HOLD || '240s'
  },
  // ThreadGroup「撮合内部订单-买入」：200线程/30秒爬坡/总时长600秒
  matchBuyOrders: {
    vus: Number(__ENV.ARUPI_BUY_VUS || 200),
    rampUp: __ENV.ARUPI_BUY_RAMPUP || '30s',
    holdFor: __ENV.ARUPI_BUY_HOLD || '570s'
  },
  // ThreadGroup「卖单取消」：200线程/30秒爬坡，jmx 没设置 Scheduler/Duration（人工停止），
  // 这里给一个默认总时长方便直接跑，可用 ARUPI_CANCEL_HOLD 调整
  cancelSellOrders: {
    vus: Number(__ENV.ARUPI_CANCEL_VUS || 200),
    rampUp: __ENV.ARUPI_CANCEL_RAMPUP || '30s',
    holdFor: __ENV.ARUPI_CANCEL_HOLD || '570s'
  }
};

/** setup() 阶段预先登录多少个账号去换token（对应 jmx「获取卖单/买单用户token」两个 ThreadGroup），
 *  默认跟对应 scenario 的 VU 数一致，保证每个 VU 都能分到一个独立 token */
export const SETUP_SELL_ACCOUNT_COUNT = Number(__ENV.ARUPI_SETUP_SELL_ACCOUNTS || SCENARIO_CONFIG.sellWithToken.vus);
export const SETUP_BUY_ACCOUNT_COUNT = Number(__ENV.ARUPI_SETUP_BUY_ACCOUNTS || SCENARIO_CONFIG.matchBuyOrders.vus);
