/**
 * 压测脚本的账号池加载器 —— 给 k6/tests/performance/ 下的多 VU 压测脚本用
 * （normal-load.test.js / spike.test.js / stress.test.js / endurance.test.js），
 * 避免多个 VU 共用同一个账号登录导致互相顶 token。
 *
 * 和 k6/tests/api/arupi/accountPool.js 是同一套模式（SharedArray + open()，
 * 默认读仓库自带的 sample 占位文件，真实数据用环境变量指向真实文件，不直接
 * 覆盖 sample 文件本身）——这个模式在那边已经验证过可用，这里不是另起一套。
 *
 * CSV 格式：第一行固定表头 `userName,password`（可选第三列 `userId`——充值/提现等
 * 场景需要 userId 参数，第三列缺失时该行 `userId` 为 `undefined`，不影响只读
 * userName/password 的既有调用方），之后每行一个账号。
 * 路径优先级：-e ACCOUNTS_CSV=真实文件路径 > 默认的 k6/data/csv/accounts.sample.csv
 *   （sample 文件是提交进仓库的假数据占位，只用来验证压测脚本本身能跑通；
 *    真实压测前把真实账号池 CSV 放到任意路径，用 ACCOUNTS_CSV 指向它——
 *    这个真实文件不要提交进 git，.gitignore 已经排除了默认的
 *    k6/data/csv/accounts.csv 这个文件名，但如果你用别的文件名/路径，
 *    记得自己确认没有被意外加进 git）。
 *
 * ⚠️ k6 的 open() 相对路径是相对"调用方脚本"而不是本文件，见下面常量定义处的
 *    详细说明——这不是无关紧要的实现细节，直接决定了默认值能不能生效。
 *
 * 用法：
 *   import { loadAccounts, getAccount } from '../../../data/loader/accountLoader.js';
 *   const ACCOUNTS = loadAccounts();           // 只在 init 阶段调一次(SharedArray 要求)
 *   const account = getAccount(ACCOUNTS);      // VU 执行阶段调，每次取一个 {userName, password, userId?}
 */

/* global open */
// open() 是 k6 init 阶段的全局函数，和 accountPool.js 同样的理由单独声明一下，
// 不改公共 eslint 配置(只在 **/*.test.js 里关了 no-undef，这个文件是被
// .test.js import 的普通模块)。
import { SharedArray } from 'k6/data';

// ⚠️ 已用 `k6 inspect` 实测确认：当前 k6 版本里 open() 的相对路径基准是"最外层执行
// 脚本(调用方 .test.js)"所在目录，不是定义这个 open() 调用的本文件(accountLoader.js)
// 自身所在目录——k6 自己在运行时也打印了这条迁移警告("relative to X, but in the
// future will be... relative to the module/file it is written in")，说明这是当前
// 版本的真实历史行为，不是我们猜的。目前 4 个调用方(normal-load/spike/stress/
// endurance.test.js)都在 k6/tests/performance/{load,stress,endurance}/ 下，到
// k6/data/csv/ 的相对路径深度一致，才能用同一个默认值；新增调用方如果目录深度不同，
// 这个默认值不会自动适配，必须显式传 -e ACCOUNTS_CSV=真实路径（或相对自己的新相对路径）。
const ACCOUNTS_FILE = __ENV.ACCOUNTS_CSV || '../../../data/csv/accounts.sample.csv';

function loadCsvAccounts(path) {
    return new SharedArray('loadTestAccounts', function () {
        const content = open(path);
        const lines = content
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('#'));
        // 第一行固定表头 userName,password(,userId 可选)，跳过它
        const dataLines = lines[0] && /^userName\s*,\s*password/i.test(lines[0]) ? lines.slice(1) : lines;
        return dataLines
            .map((line) => {
                const [userName, password, userId] = line.split(',').map((s) => s.trim());
                return { userName, password, userId: userId || undefined };
            })
            .filter((acc) => acc.userName && acc.password);
    });
}

/** 只在 init 阶段调一次（k6 SharedArray 的要求），返回账号数组。 */
export function loadAccounts() {
    return loadCsvAccounts(ACCOUNTS_FILE);
}

/**
 * 按 VU + ITER 双维度轮询取一个账号，保证不同 VU 大概率分到不同起始账号
 * （跨度 1000 是为了在账号池较小时也能错开不同 VU 的起点，不是随手拍的数字——
 * 只要账号池长度小于 1000，不同 VU 的起始下标就不会撞车）。
 */
export function getAccount(accounts) {
    if (!accounts || accounts.length === 0) {
        throw new Error('[accountLoader] 账号池为空，请检查 ACCOUNTS_CSV 指向的文件内容，或确认默认的 accounts.sample.csv 存在');
    }
    const idx = (((__VU - 1) * 1000 + __ITER) % accounts.length + accounts.length) % accounts.length;
    return accounts[idx];
}
