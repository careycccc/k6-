/**
 * 彩票投注模块
 * 根据实际抓包重写
 * 
 * 关键点：
 * 1. 使用刷新后的最新token
 * 2. 请求发送到 sit-lotteryh5.wmgametransit.com
 * 3. Referer和Origin使用游戏域名
 */

import http from 'k6/http';
import { getTimeRandom } from '../../utils/utils.js';
import { SignedHttpClient } from '../../../libs/utils/signature.js';

/* global BigInt */

/**
 * 执行 WinGo 投注
 *
 * 2026-12-01补：期号改成"最近已结算期号+1"推算(见 issueNumber.js)后，实测 30 秒一期的
 * 游戏在新一期开奖后有约 2~4 秒才进历史列表——这个窗口里推算出的期号其实刚封盘，
 * 服务端回 "The current period is settled"(注单被拒、没有落库)。这种情况把期号再
 * +1 重试一次即可，放在这里所有调用方一起受益。
 * @param {string} gameCode - 游戏代码 (WinGo_5M, WinGo_30S, TrxWinGo_10M)
 * @param {number} amount - 投注金额
 * @param {number} betMultiple - 投注倍率
 * @param {string} betContent - 投注内容 (Color_Green, Color_Violet, Color_Red, BigSmall_Big, BigSmall_Small)
 * @param {string} issueNumber - 期号
 * @param {string} betToken - 投注token (经过完整token链刷新后的最新token)
 * @param {string} gameBaseUrl - 游戏域名
 * @returns {object} 投注响应
 */
export function betWingo(gameCode, amount, betMultiple, betContent, issueNumber, betToken, gameBaseUrl) {
    const result = postBet(gameCode, amount, betMultiple, betContent, issueNumber, betToken, gameBaseUrl);
    const settled = result && typeof result.msg === 'string' && result.msg.toLowerCase().includes('settled');
    if (!settled || !/^\d+$/.test(String(issueNumber))) return result;

    const nextIssueNumber = (BigInt(issueNumber) + 1n).toString();
    console.log(`[Bet] 期号 ${issueNumber} 已封盘(历史列表入表延迟)，改用下一期 ${nextIssueNumber} 重试一次`);
    return postBet(gameCode, amount, betMultiple, betContent, nextIssueNumber, betToken, gameBaseUrl);
}

function postBet(gameCode, amount, betMultiple, betContent, issueNumber, betToken, gameBaseUrl) {
    // 动态推断 API 参数，支持 K3, TrxWinGo, WinGo 等全系列
    const prefix = gameCode.split('_')[0];
    const apiArg = prefix + 'Bet';

    console.log(`[Bet] 动态路由匹配: ${gameCode} -> ${apiArg}`);

    const api = '/api/Lottery/' + apiArg;
    const lotteryBaseUrl = 'https://sit-lotteryh5.wmgametransit.com';

    const timeData = getTimeRandom();

    const payload = {
        gameCode: gameCode,
        issueNumber: issueNumber,
        amount: amount,
        betMultiple: betMultiple,
        betContent: betContent,
        language: 'en',
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp
    };

    // 生成签名
    const signClient = new SignedHttpClient();
    const signedData = signClient.signData(payload);

    const headers = {
        'Authorization': `Bearer ${betToken}`,
        'Content-Type': 'application/problem+json; charset=UTF-8',
        'Referer': gameBaseUrl + '/',
        'Origin': gameBaseUrl,
        'Accept': 'application/json, text/plain, */*'
    };

    //console.log('[Bet] 投注请求 URL:', lotteryBaseUrl + api);
    //console.log('[Bet] 投注参数:', JSON.stringify(signedData));

    // 2026-10-29补：直接裸调k6原生http，绕开libs/http/client.js，单独打tag——
    // 用apiArg(WinGoBet/K3Bet/TrxWinGoBet等，已经做了动态路由匹配)而不是写死
    // 一个"Bet"，否则接口耗时排行榜里会把不同游戏类型的投注全部混在一起统计，
    // 丢失"哪种游戏投注慢"这个细分信息。
    const response = http.post(lotteryBaseUrl + api, JSON.stringify(signedData), { headers, tags: { name: apiArg } });

    //console.log('[Bet] 投注响应状态:', response.status);
    //console.log('[Bet] 投注响应体:', response.body);

    if (response.status === 200 && response.body) {
        try {
            const result = JSON.parse(response.body);

            if (result.code === 0 && result.msgCode === 0 && result.msg === 'Succeed') {
                console.log('[Bet] ✅ 投注成功');
                return result;
            } else {
                console.error('[Bet] 投注失败:', result.msg);
                return result;
            }
        } catch (e) {
            console.error('[Bet] 解析投注响应失败:', e.message);
            return null;
        }
    } else {
        console.error('[Bet] 投注请求失败:', response.status, response.body);
        return null;
    }
}
