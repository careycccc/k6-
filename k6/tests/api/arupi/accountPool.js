/**
 * ARUPI 账号池 / 金额池加载，替代 jmx 里的 CSVDataSet
 * （../../CSV/phone_sell.csv、phone_increment.csv、amount.csv）。
 *
 * k6 没有文件写入能力，也没有 JMeter CSVDataSet 的"全局共享游标"概念，所以：
 *   - 账号池：用 SharedArray + open() 读本地 ndjson（一行一个 {"phone":"...","password":"..."}），
 *     跟项目里 k6/tests/api/groupRechargeWithdrawReport/state/accounts_3004.ndjson 的格式一致。
 *   - 金额池：用 SharedArray + open() 读一行一个数字的 txt。
 *
 * 默认读本目录下提交到仓库的 *.sample.* 占位文件（手机号是假的，仅用于验证脚本本身能跑通）。
 * 真实压测前，把真实SIT账号放到 k6/tests/api/arupi/state/ 下（已在 .gitignore 里排除，
 * 不会被提交），再用下面三个环境变量指向真实文件：
 *   ARUPI_SELL_ACCOUNTS_FILE=./state/accounts_sell.ndjson
 *   ARUPI_BUY_ACCOUNTS_FILE=./state/accounts_buy.ndjson
 *   ARUPI_AMOUNTS_FILE=./state/amounts.txt
 *
 * 只想拿一个具体账号/一个具体金额跑单次验证（不想先准备ndjson文件）时，直接用这几个
 * 单值环境变量覆盖，优先级高于上面的文件池：
 *   ARUPI_SELL_PHONE=你的手机号  ARUPI_SELL_PASSWORD=密码   （覆盖整个 sellAccounts，只剩这一个）
 *   ARUPI_BUY_PHONE=你的手机号   ARUPI_BUY_PASSWORD=密码   （覆盖整个 buyAccounts，只剩这一个）
 *   ARUPI_AMOUNT=1000                                      （覆盖整个 amounts，只剩这一个金额）
 * 比如最简单的单账号单金额验证：
 *   k6 run -e ARUPI_SELL_PHONE=91xxxxxxxxxx -e ARUPI_SELL_PASSWORD=Abc12345 -e ARUPI_AMOUNT=1000 \
 *          -e ARUPI_SELL_LOGIN_VUS=1 -e ARUPI_SELL_LOGIN_RAMPUP=1s -e ARUPI_SELL_LOGIN_HOLD=1s \
 *          k6/tests/api/arupi/sellOrderSplit.test.js
 */

/* global open */
// `open()` 是 k6 init 阶段的全局函数；项目 .eslintrc.js 只在 **/*.test.js 里关了 no-undef，
// 这个文件是被 .test.js 引用的普通模块，单独声明一下，不改公共 eslint 配置。
import { SharedArray } from 'k6/data';

function loadNdjsonAccounts(path, label) {
  return new SharedArray(label, function () {
    const content = open(path);
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => JSON.parse(line))
      .filter((acc) => acc && acc.phone && acc.password);
  });
}

function loadAmounts(path) {
  return new SharedArray('arupiAmounts', function () {
    const content = open(path);
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
  });
}

const SELL_ACCOUNTS_FILE = __ENV.ARUPI_SELL_ACCOUNTS_FILE || './accounts_sell.sample.ndjson';
const BUY_ACCOUNTS_FILE = __ENV.ARUPI_BUY_ACCOUNTS_FILE || './accounts_buy.sample.ndjson';
const AMOUNTS_FILE = __ENV.ARUPI_AMOUNTS_FILE || './amounts.sample.txt';

// 单值环境变量覆盖：给了就只用这一个，不读文件池（单账号/单金额快速验证场景）
export const sellAccounts = (__ENV.ARUPI_SELL_PHONE && __ENV.ARUPI_SELL_PASSWORD)
  ? [{ phone: __ENV.ARUPI_SELL_PHONE, password: __ENV.ARUPI_SELL_PASSWORD }]
  : loadNdjsonAccounts(SELL_ACCOUNTS_FILE, 'arupiSellAccounts');

export const buyAccounts = (__ENV.ARUPI_BUY_PHONE && __ENV.ARUPI_BUY_PASSWORD)
  ? [{ phone: __ENV.ARUPI_BUY_PHONE, password: __ENV.ARUPI_BUY_PASSWORD }]
  : loadNdjsonAccounts(BUY_ACCOUNTS_FILE, 'arupiBuyAccounts');

export const amounts = __ENV.ARUPI_AMOUNT
  ? [Number(__ENV.ARUPI_AMOUNT)]
  : loadAmounts(AMOUNTS_FILE);

/** 按索引循环取账号/金额，模拟 JMeter CSVDataSet 的 recycle=true 行为 */
export function pickCyclic(list, index) {
  if (!list || list.length === 0) return undefined;
  return list[((index % list.length) + list.length) % list.length];
}
