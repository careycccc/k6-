/**
 * 批量并发投注模块
 *
 * 背景：bet.js 的 postBet/betWingo 是同步 http.post，一次只能投一笔，无法模拟
 * "多个会员同一时刻并发下注"的场景。本模块复用 postBet 完全相同的 payload/签名
 * 构造逻辑，改用 k6 原生 http.batch() 一次性并发发出多笔投注请求。
 *
 * 用法：调用方自己先完成"准备阶段"（getBetToken + isBet 取期号），把结果打包成
 * plans 数组传进来，本模块只负责"最后一步提交"的真并发。
 *
 * 2026-12-30 新增，配合 ranking tiebreak 多轮+并发造数需求。
 */

import http from 'k6/http';
import { getTimeRandom } from '../../utils/utils.js';
import { SignedHttpClient } from '../../../libs/utils/signature.js';

const LOTTERY_BASE_URL = 'https://sit-lotteryh5.wmgametransit.com';

/**
 * 并发批量投注。
 * @param {Array<object>} plans - 每项 { key, gameCode, amount, betMultiple, betContent, issueNumber, betToken, gameBaseUrl }
 *   key 由调用方指定（建议用 userId），用于从返回结果里按 key 取回对应的响应。
 * @returns {Object} key -> { ok, code, msgCode, msg, raw, httpStatus }
 */
export function postBetBatch(plans) {
  if (!plans || plans.length === 0) return {};

  const requests = plans.map((p) => {
    const prefix = p.gameCode.split('_')[0];
    const apiArg = prefix + 'Bet';
    const api = '/api/Lottery/' + apiArg;
    const timeData = getTimeRandom();

    const payload = {
      gameCode: p.gameCode,
      issueNumber: p.issueNumber,
      amount: p.amount,
      betMultiple: p.betMultiple,
      betContent: p.betContent,
      language: 'en',
      random: timeData.random,
      signature: '',
      timestamp: timeData.timestamp
    };

    const signClient = new SignedHttpClient();
    const signedData = signClient.signData(payload);

    const headers = {
      Authorization: `Bearer ${p.betToken}`,
      'Content-Type': 'application/problem+json; charset=UTF-8',
      Referer: p.gameBaseUrl + '/',
      Origin: p.gameBaseUrl,
      Accept: 'application/json, text/plain, */*'
    };

    return {
      method: 'POST',
      url: LOTTERY_BASE_URL + api,
      body: JSON.stringify(signedData),
      params: { headers, tags: { name: apiArg } }
    };
  });

  console.log(`[BetBatch] 🚀 并发提交 ${requests.length} 笔投注`);
  const responses = http.batch(requests);

  const results = {};
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i];
    const response = responses[i];
    if (!response) {
      results[p.key] = { ok: false, httpStatus: null, raw: null, error: 'no_response' };
      continue;
    }
    if (response.status === 200 && response.body) {
      try {
        const result = JSON.parse(response.body);
        const ok = result.code === 0 && result.msgCode === 0 && result.msg === 'Succeed';
        results[p.key] = { ok, code: result.code, msgCode: result.msgCode, msg: result.msg, raw: result, httpStatus: response.status };
        console.log(`[BetBatch] ${ok ? '✅' : '❌'} key=${p.key} gameCode=${p.gameCode} issue=${p.issueNumber} -> ${result.msg}`);
      } catch (e) {
        results[p.key] = { ok: false, httpStatus: response.status, raw: null, error: 'parse_error: ' + e.message };
      }
    } else {
      results[p.key] = { ok: false, httpStatus: response.status, raw: null, error: 'http_status_' + response.status };
      console.error(`[BetBatch] ❌ key=${p.key} HTTP失败 status=${response.status}`);
    }
  }
  return results;
}
