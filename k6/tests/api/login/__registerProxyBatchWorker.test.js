/**
 * __registerProxyBatchWorker.test.js
 *
 * "代理批量注册"编排器 (k6/services/proxyRegisterOrchestrator.js) 专用的 k6 子进程入口——
 * 只负责"这一小批(通常 ≤3 个)账号"的注册，不关心要不要换代理/连续失败几次放弃代理，
 * 那些决策全部交给调用它的外层 Node 编排器(k6 沙箱 goja/sobek 没有 child_process，脚本
 * 内部没有能力自己去 spawn 另一个 k6 子进程，所以"决定要不要/怎么切代理"这件事天生不可能
 * 发生在任何 k6 脚本内部，只能发生在"启动这个 k6 进程"的外层)。
 *
 * 不走 registerService.js 的 registerAccountsForTenant——那个函数只返回"成功账号数组"，
 * 不回传每次失败的详细原因，外层编排器没法区分"是代理问题该换IP重试"还是"业务问题该按
 * 现有规则重试/放弃"。这里改成自己维护单账号重试循环，显式保留 getLastRegisterError()。
 *
 * 用法(由编排器内部 spawn，不建议手动直接跑)：
 *   HTTP_PROXY=http://ip:port HTTPS_PROXY=http://ip:port \
 *   k6p -e TENANT=3004 -e TYPE=phone -e COUNT=3 -e PASSWORD=Qwer12345 \
 *       k6/tests/api/login/__registerProxyBatchWorker.test.js
 *
 * 环境变量：
 *   TENANT        租户ID，必填(如 3001/3002/3003/3004)
 *   TYPE          phone 或 email，默认 phone
 *   COUNT         这一批要注册几个账号，默认 1(编排器一般传 1~3)
 *   PASSWORD      密码，默认 qwer1234(项目既有规则：纯字母+数字，8~15位，不能带符号)
 *   COUNTRY_CODE  区号，不传则用租户配置里的 COUNTRY_CODE
 *   USE_PROXY     'true' 时顶层 options 打开 insecureSkipTLSVerify(配合外层编排器设置的
 *                 HTTP_PROXY/HTTPS_PROXY 环境变量一起用)——免费代理转发 HTTPS 时证书链
 *                 经常不完整/被篡改，不加这个会报 x509 证书校验失败；不开代理时不传或传
 *                 'false'，保持正常证书校验，不被这个开关影响到"不走代理"的请求。
 *
 * 输出协议(沿用项目已有的 scripts/register-account.js / register-account-k6.js 约定，
 * 用 __RESULT_START__/__RESULT_END__ 包裹一段 JSON，供外层从 stdout 里稳定切出来解析，
 * 不会被 k6 自身大量 console.log 调试信息干扰)：
 *   {
 *     requestedCount: number,       // 这一批外层要求注册几个
 *     completedCount: number,       // 已经处理完(无论成功/业务失败)的个数——
 *                                   // 不含"因疑似代理原因被中断而没来得及跑"的那些
 *     accounts: [...],              // 成功注册的账号列表，结构同 registerService 现有返回值
 *     businessFailures: [...],      // 因业务原因(密码格式/手机号重复/限流重试后仍失败等)
 *                                   // 最终放弃的账号，不计入"代理问题"
 *     proxySuspectedFailure: bool,  // 这一批是否因疑似代理/网络原因被提前中断
 *     lastErrorType: string|null,   // 中断时最后一次失败的 getLastRegisterError().type
 *     lastErrorDetail: object|null, // 对应的完整错误详情，供外层打印诊断日志
 *   }
 */
import { sleep } from 'k6';
import { phoneRegister, emailRegister, getLastRegisterError, isRateLimitError } from './register.test.js';
import { generateRandomPhone, generateRandomEmail } from '../../utils/accountGeneratorFaker.js';
import { getEnvByTenantId } from '../../../config/envconfig.js';

const TENANT = __ENV.TENANT;
const TYPE = __ENV.TYPE === 'email' ? 'email' : 'phone';
const COUNT = parseInt(__ENV.COUNT || '1', 10);
const PASSWORD = __ENV.PASSWORD || 'qwer1234';
const COUNTRY_CODE_OVERRIDE = __ENV.COUNTRY_CODE || null;

export const options = {
    vus: 1,
    iterations: 1,
    // 见文件头 USE_PROXY 说明：只在外层编排器确实设置了代理环境变量的这次子进程运行里
    // 跳过证书校验，不走代理的正常运行完全不受影响。
    insecureSkipTLSVerify: __ENV.USE_PROXY === 'true',
};

// 单账号最多重试几次——这是"业务原因"(含限流)的重试上限，跟 registerService.js 现有的
// MAX_ATTEMPTS_PER_ACCOUNT 保持一致数值，不是本次新增规则。"代理原因"不走这个重试循环，
// 直接整批中断交给外层换新代理。
const MAX_ATTEMPTS_PER_ACCOUNT = 3;
const RATE_LIMIT_BACKOFF_SEC = 8;
const NORMAL_RETRY_BACKOFF_SEC = 2;

export default function () {
    if (!TENANT) {
        throw new Error('[RegisterProxyBatchWorker] 缺少必填环境变量 TENANT');
    }

    const envConfig = getEnvByTenantId(TENANT);
    if (!envConfig) {
        throw new Error(`[RegisterProxyBatchWorker] 租户 ${TENANT} 的配置不存在`);
    }
    const finalCountryCode = COUNTRY_CODE_OVERRIDE || envConfig.COUNTRY_CODE || '91';

    const accounts = [];
    const businessFailures = [];
    let proxySuspectedFailure = false;
    let lastErrorType = null;
    let lastErrorDetail = null;
    let completedCount = 0;

    for (let i = 0; i < COUNT; i++) {
        console.log(`[RegisterProxyBatchWorker] 正在处理第 ${i + 1}/${COUNT} 个账号...`);

        let accountInfo = null;
        let giveUpReason = null; // 'business' | 'proxy'

        for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_ACCOUNT; attempt++) {
            const userName = TYPE === 'phone' ? generateRandomPhone(finalCountryCode) : generateRandomEmail();
            console.log(`[RegisterProxyBatchWorker] 生成账号(第${attempt}次尝试): ${userName}`);

            const response = TYPE === 'phone'
                ? phoneRegister(userName, null, PASSWORD)
                : emailRegister(userName, null, PASSWORD);

            if (response && response.data && response.data.token) {
                accountInfo = {
                    username: userName,
                    password: PASSWORD,
                    platform: TENANT,
                    token: response.data.token,
                    type: TYPE,
                    countryCode: TYPE === 'phone' ? finalCountryCode : null,
                    createdAt: new Date().toISOString(),
                };
                console.log(`[RegisterProxyBatchWorker] ✅ 第 ${i + 1} 个账号注册成功(第${attempt}次尝试): ${userName}`);
                break;
            }

            const err = getLastRegisterError();
            lastErrorType = err ? err.type : 'network';
            lastErrorDetail = err;

            // type==='network'(接口无响应，常见于代理连接失败/超时/被拒绝转发) 或
            // type==='parse'(响应体解析失败——已在 2026-12 实测验证过：不少免费代理会把
            // CONNECT 请求错误转发到自己内网的无关服务，返回的是网关管理页HTML而不是业务
            // JSON，解析失败正是这种情况的典型信号) —— 这两类归为"疑似代理原因"，不在本
            // worker 内部重试，直接整批中断，交给外层编排器换一个新代理。
            // type==='business'(含限流，由 isRateLimitError 细分)才走下面的本地重试循环。
            if (lastErrorType === 'network' || lastErrorType === 'parse') {
                giveUpReason = 'proxy';
                console.error(`[RegisterProxyBatchWorker] ❌ 第 ${i + 1} 个账号疑似因代理/网络原因失败(type=${lastErrorType})，不在本批内重试`);
                break;
            }

            const rateLimited = isRateLimitError(err);
            console.error(`[RegisterProxyBatchWorker] ❌ 第 ${i + 1} 个账号第${attempt}次尝试(业务原因)失败: ${userName} (${err ? `msgCode=${err.msgCode} msg=${err.msg}` : '未知错误'})`);

            if (attempt < MAX_ATTEMPTS_PER_ACCOUNT) {
                const backoffSec = rateLimited ? RATE_LIMIT_BACKOFF_SEC : NORMAL_RETRY_BACKOFF_SEC;
                console.log(`[RegisterProxyBatchWorker] ${rateLimited ? '命中限流' : '普通业务失败'}，退避${backoffSec}秒后重试`);
                sleep(backoffSec);
            } else {
                giveUpReason = 'business';
            }
        }

        if (accountInfo) {
            accounts.push(accountInfo);
            completedCount++;
            continue;
        }

        if (giveUpReason === 'proxy') {
            proxySuspectedFailure = true;
            console.error(`[RegisterProxyBatchWorker] ⛔ 第 ${i + 1} 个账号疑似代理问题，中断本批剩余 ${COUNT - i - 1} 个账号的处理`);
            break; // 不再处理这一批剩下的账号，整批结果回传给外层去换代理重试
        }

        // giveUpReason === 'business'：连续 MAX_ATTEMPTS_PER_ACCOUNT 次都是业务原因失败，
        // 放弃这一个账号，但继续处理本批里剩下的账号(这跟代理问题性质不同，换代理也救不了
        // "密码格式错误"这种确定性业务失败，没必要中断整批)。
        businessFailures.push({
            index: i + 1,
            errorType: lastErrorType,
            errorDetail: lastErrorDetail,
        });
        completedCount++;
        console.error(`[RegisterProxyBatchWorker] ❌❌ 第 ${i + 1} 个账号连续${MAX_ATTEMPTS_PER_ACCOUNT}次业务原因失败，放弃该账号`);
    }

    const result = {
        requestedCount: COUNT,
        completedCount,
        accounts,
        businessFailures,
        proxySuspectedFailure,
        lastErrorType: proxySuspectedFailure ? lastErrorType : null,
        lastErrorDetail: proxySuspectedFailure ? lastErrorDetail : null,
    };

    console.log('__RESULT_START__');
    console.log(JSON.stringify(result));
    console.log('__RESULT_END__');
    console.log(`[RegisterProxyBatchWorker] 本批处理完成: 成功${accounts.length}/${COUNT}, 业务失败放弃${businessFailures.length}, 疑似代理中断=${proxySuspectedFailure}`);
}
