/**
 * 期号获取模块
 *
 * 2026-12-01更: 原 /webapi/kv/issue/<gameCode> 接口已下线——实测在 h5.wmgametransit.com
 * 和 sit-lotteryh5.wmgametransit.com 两个域名上都返回结构化 404
 * ("Route GET:/webapi/kv/issue/<code> not found")，第三方彩票供应商侧已经改造。
 * 通过下载真实游戏前端的打包JS逐一核对接口调用点(不是猜路径)，找到并实测验证通过
 * 的替代接口：
 *   GET https://sit-lotteryh5.wmgametransit.com/api/Lottery/GetHistoryIssuePage
 *       ?gameCode=<code>&pageNo=1&pageSize=1
 * 注意：参数里不能带 lotteryCode，加了会导致 SignedHttpClient 的 MD5 签名校验不过
 * (返回 code:5 msg:"Wrong signature")。
 *
 * 鉴权实测确认：未刷新的原始 gameToken 和 GetGameList/GetBalance 刷新后的 token，
 * 对这个接口的 Authorization 效果完全等价(同一请求两种token返回结果一致)——所以本
 * 模块对外的函数签名(第一个参数仍是 gameToken)不用变，betRun.js 等全部既有调用点
 * 都不用跟着改。
 *
 * 新接口只返回"已结算历史期号"分页列表，不像旧接口那样带 startTime/endTime/
 * intervalMinute，没法再精确判断"离封盘还剩几秒"。按约定简化为：
 *   当前可投注期号 = 最近一期已结算期号 + 1 (用 BigInt 做加法——issueNumber 是17位
 *   数字串，超过 Number.MAX_SAFE_INTEGER，普通算术会精度丢失导致期号算错)。
 * 为避免刚好在"这一期也即将结算完"的边缘取号(真正在开的其实是+2甚至更晚)，isBet()
 * 固定等待 ISSUE_CONFIRM_INTERVAL_SEC 后再查一次，确认"最近已结算期号"没有变化才
 * 采用；变了就按新一轮的结果重新确认，最多重试 ISSUE_CONFIRM_MAX_RETRY 次——超过
 * 仍不稳定就直接用最后一次的结果兜底，不再像旧版那样无限递归等待。
 */

import http from 'k6/http';
import { sleep } from 'k6';
import { getTimeRandom } from '../../utils/utils.js';
import { SignedHttpClient } from '../../../libs/utils/signature.js';

/* global BigInt */
// BigInt 是 k6(sobek引擎) 原生全局；项目 .eslintrc.js 只在 **/*.test.js 里关了
// no-undef，这个文件是被 .test.js 引用的普通模块，单独声明一下，不改公共配置。

const LOTTERY_BASE_URL = 'https://sit-lotteryh5.wmgametransit.com';
const ISSUE_CONFIRM_INTERVAL_SEC = 2;
const ISSUE_CONFIRM_MAX_RETRY = 3;

/**
 * 查询最近一期已结算的 issueNumber (GetHistoryIssuePage，pageSize=1 取最新一条)。
 * @returns {string|null} 失败返回 null
 */
function queryLastSettledIssueNumber(gameToken, gameCode, gameBaseUrl) {
    const timeData = getTimeRandom();
    const params = {
        language: 'en',
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp,
        gameCode,
        pageNo: 1,
        pageSize: 1
    };

    const signClient = new SignedHttpClient();
    const signedParams = signClient.signData(params);
    const queryString = Object.entries(signedParams)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

    const headers = {
        'Authorization': `Bearer ${gameToken}`,
        'Referer': gameBaseUrl + '/',
        'Origin': gameBaseUrl,
        'Accept': 'application/json, text/plain, */*'
    };

    const response = http.get(
        `${LOTTERY_BASE_URL}/api/Lottery/GetHistoryIssuePage?${queryString}`,
        { headers, tags: { name: 'GetIssueNumber' } }
    );

    if (response.status !== 200 || !response.body) {
        console.error('[IssueNumber] 获取期号请求失败:', response.status);
        return null;
    }

    try {
        const result = JSON.parse(response.body);
        const list = result && result.data && result.data.list;
        if (!Array.isArray(list) || list.length === 0 || !list[0].issueNumber) {
            console.error('[IssueNumber] 获取期号失败:', result && result.msg);
            return null;
        }
        return String(list[0].issueNumber);
    } catch (e) {
        console.error('[IssueNumber] 解析期号响应失败:', e.message);
        return null;
    }
}

/**
 * 获取当前(推算)可投注期号：最近一期已结算期号 + 1。
 * 单次查询，不做稳定性确认——给只需要"大致期号"、自己会处理失败重试的调用方用；
 * 需要稳妥判断"能不能投"时用下面的 isBet()。
 * @param {string} gameToken - 游戏token (原始/刷新后均可，两者对这个接口等效)
 * @param {string} gameCode - 游戏代码 (如 TrxWinGo_10M)
 * @param {string} gameBaseUrl - 游戏域名 (用作Referer/Origin，跟GetGameList/GetBalance一致)
 * @returns {{issueNumber: string}|null} 期号信息，失败返回 null
 */
export function getNowBetNumber(gameToken, gameCode, gameBaseUrl) {
    const lastSettled = queryLastSettledIssueNumber(gameToken, gameCode, gameBaseUrl);
    if (!lastSettled) return null;

    const issueNumber = (BigInt(lastSettled) + 1n).toString();
    console.log(`[IssueNumber] ✅ 推算当前期号: ${issueNumber} (最近已结算: ${lastSettled})`);
    return { issueNumber };
}

/**
 * 判断是否可以下注，并返回稳妥确认过的期号。
 * @param {string} gameToken - 游戏token
 * @param {string} gameCode - 游戏代码
 * @param {string} gameBaseUrl - 游戏域名
 * @returns {{canBet: boolean, issueNumber: string}} 是否可以下注和期号
 */
export function isBet(gameToken, gameCode, gameBaseUrl) {
    let lastSettled = queryLastSettledIssueNumber(gameToken, gameCode, gameBaseUrl);
    if (!lastSettled) {
        console.error('[IssueNumber] 无法获取期号');
        return { canBet: false, issueNumber: '-1' };
    }

    for (let attempt = 1; attempt <= ISSUE_CONFIRM_MAX_RETRY; attempt++) {
        sleep(ISSUE_CONFIRM_INTERVAL_SEC);
        const confirmed = queryLastSettledIssueNumber(gameToken, gameCode, gameBaseUrl);
        if (!confirmed) {
            console.error('[IssueNumber] 确认期号稳定性时请求失败');
            return { canBet: false, issueNumber: '-1' };
        }
        if (confirmed === lastSettled) break;
        console.log(`[IssueNumber] 最近已结算期号刚变化(${lastSettled}→${confirmed})，重新确认 第${attempt}/${ISSUE_CONFIRM_MAX_RETRY}次`);
        lastSettled = confirmed;
    }

    const issueNumber = (BigInt(lastSettled) + 1n).toString();
    console.log('[IssueNumber] 可以投注，期号:', issueNumber);
    return { canBet: true, issueNumber };
}
