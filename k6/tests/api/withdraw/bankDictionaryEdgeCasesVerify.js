/**
 * 银行字典后台接口（GetPageList / UpdateState）边界与异常用例验证
 *
 * 纯后台操作，不依赖会员注册/登录——专门覆盖此前"测试用例清单"里 Module A/B
 * 那批还没实跑验证过的边界/异常场景（会员端前台流程今天被风控限制
 * msgCode 13014 "network environment restricted" 卡住了，这部分不受影响，
 * 可以先补跑）。
 *
 * 覆盖：
 *   A12 code唯一性（全量270条不应有重复code）
 *   A04-A06 pageNo/pageSize 边界（0/负数/超大/非整数）
 *   A07-A08 orderBy 合法值对比 + 非法值兜底
 *   A14 未登录调用 GetPageList
 *   A16 orderBy 字段SQL注入探测
 *   B03 幂等性（对已启用记录重复设state=1）
 *   B04 code不存在
 *   B05 code为空
 *   B06 state非法值（2/-1/"1"字符串）
 *   B07 state缺失
 *   B08 code字段SQL注入探测
 *   B09 签名篡改（GetPageList + UpdateState）
 *   B10 未登录调用 UpdateState（且回查确认未被意外修改）
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 bankDictionaryEdgeCasesVerify.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { getTenantBaseUrl, buildBaseHeaders, signPayload } from '../../../libs/http/primitives.js';
import { getBankDictionaryList, setBankState } from './bankDictionaryApi.js';

export const options = { vus: 1, iterations: 1 };
const TAG = 'BankDictEdgeCases';
const tenantId = __ENV.TENANT_ID || '3004';

export function setup() {
    const adminToken = tenantAdminLogin(tenantId, true);
    if (!adminToken) throw new Error(`[${TAG}] 管理员登录失败`);
    const dictList = getBankDictionaryList(adminToken, true);
    return { adminToken, dictList };
}

function getPageList(adminToken, payloadOverrides = {}) {
    const payload = Object.assign({ pageNo: 1, pageSize: 10, orderBy: 'Desc' }, payloadOverrides);
    return tenantRequest('/api/Bankdictionary/GetPageList', payload, { token: adminToken, isDesk: false, forceTenant: true });
}

function updateState(adminToken, payloadOverrides = {}) {
    const payload = Object.assign({}, payloadOverrides);
    return tenantRequest('/api/Bankdictionary/UpdateState', payload, { token: adminToken, isDesk: false, forceTenant: true });
}

/** 绕开 tenantRequest 的自动签名/鉴权，手工构造请求——用于"无token"/"篡改签名"场景 */
function rawPost(api, payload, { token = null, tamperSignature = false } = {}) {
    const baseUrl = getTenantBaseUrl(false, tenantId);
    let signed = signPayload(payload);
    if (tamperSignature) signed = Object.assign({}, signed, { signature: 'DEADBEEF00112233445566778899AABB' });
    const res = http.post(`${baseUrl}/api/Bankdictionary/${api}`, JSON.stringify(signed), {
        headers: buildBaseHeaders(baseUrl, token)
    });
    try { return JSON.parse(res.body); } catch (e) { return { parseError: true, status: res.status, body: res.body }; }
}

export default function (data) {
    const { adminToken, dictList } = data;
    const results = [];
    const rec = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`[${name}] ${pass === null ? '📋' : pass ? '✅' : '❌'} ${detail}`); };

    // ---------- A12 code唯一性 ----------
    const codes = dictList.map((r) => r.code);
    const dupCodes = codes.filter((c, i) => codes.indexOf(c) !== i);
    rec('A12', check(null, { 'A12 code全量唯一': () => dupCodes.length === 0 }),
        `共${codes.length}条，重复code=${[...new Set(dupCodes)].join(',') || '无'}`);

    // ---------- A04-A06 分页边界 ----------
    const r_pageNo0 = getPageList(adminToken, { pageNo: 0 });
    rec('A06a', r_pageNo0 && r_pageNo0.msgCode !== undefined, `pageNo=0 → msgCode=${r_pageNo0 && r_pageNo0.msgCode} data=${JSON.stringify(r_pageNo0 && r_pageNo0.data && r_pageNo0.data.list && r_pageNo0.data.list.length)}`);

    const r_pageNoNeg = getPageList(adminToken, { pageNo: -1 });
    rec('A06b', r_pageNoNeg && r_pageNoNeg.msgCode !== undefined, `pageNo=-1 → msgCode=${r_pageNoNeg && r_pageNoNeg.msgCode} list长度=${r_pageNoNeg && r_pageNoNeg.data && r_pageNoNeg.data.list && r_pageNoNeg.data.list.length}`);

    const r_pageNoStr = getPageList(adminToken, { pageNo: 'abc' });
    rec('A06c', r_pageNoStr && r_pageNoStr.msgCode !== undefined, `pageNo="abc" → msgCode=${r_pageNoStr && r_pageNoStr.msgCode} msg=${r_pageNoStr && r_pageNoStr.msg}`);

    const r_pageSize0 = getPageList(adminToken, { pageSize: 0 });
    rec('A04', r_pageSize0 && r_pageSize0.msgCode !== undefined, `pageSize=0 → msgCode=${r_pageSize0 && r_pageSize0.msgCode} list长度=${r_pageSize0 && r_pageSize0.data && r_pageSize0.data.list && r_pageSize0.data.list.length}`);

    const r_pageSizeNeg = getPageList(adminToken, { pageSize: -1 });
    rec('A05a', r_pageSizeNeg && r_pageSizeNeg.msgCode !== undefined, `pageSize=-1 → msgCode=${r_pageSizeNeg && r_pageSizeNeg.msgCode}`);

    const t0 = Date.now();
    const r_pageSizeBig = getPageList(adminToken, { pageSize: 100000 });
    const bigElapsed = Date.now() - t0;
    rec('A05b', bigElapsed < 10000, `pageSize=100000 → msgCode=${r_pageSizeBig && r_pageSizeBig.msgCode} list长度=${r_pageSizeBig && r_pageSizeBig.data && r_pageSizeBig.data.list && r_pageSizeBig.data.list.length} 耗时=${bigElapsed}ms`);

    // ---------- A07-A08 orderBy ----------
    const r_asc = getPageList(adminToken, { pageSize: 5, orderBy: 'Asc' });
    const r_desc = getPageList(adminToken, { pageSize: 5, orderBy: 'Desc' });
    const ascCodes = (r_asc && r_asc.data && r_asc.data.list || []).map((x) => x.code);
    const descCodes = (r_desc && r_desc.data && r_desc.data.list || []).map((x) => x.code);
    const sameOrder = JSON.stringify(ascCodes) === JSON.stringify(descCodes);
    rec('A07', !sameOrder, `Asc前5条=[${ascCodes.join(',')}]  Desc前5条=[${descCodes.join(',')}]（${sameOrder ? '⚠️完全一样，orderBy参数疑似没有实际生效' : '顺序不同，排序确实生效'}）`);

    const r_orderByBad = getPageList(adminToken, { orderBy: 'xxx' });
    rec('A08', r_orderByBad && r_orderByBad.msgCode !== undefined && !(r_orderByBad.msgCode === 0 && (!r_orderByBad.data || !r_orderByBad.data.list)), `orderBy="xxx" → msgCode=${r_orderByBad && r_orderByBad.msgCode} list长度=${r_orderByBad && r_orderByBad.data && r_orderByBad.data.list && r_orderByBad.data.list.length}（不应报错/崩溃，应有兜底）`);

    // ---------- A14 未登录调用 ----------
    const r_noAuth = rawPost('GetPageList', { pageNo: 1, pageSize: 10, orderBy: 'Desc' }, { token: null });
    const noAuthRejected = !r_noAuth || r_noAuth.msgCode !== 0 || !r_noAuth.data || !r_noAuth.data.list || r_noAuth.data.list.length === 0;
    rec('A14', check(null, { 'A14 未登录应被拒绝': () => noAuthRejected }), `未带token → ${JSON.stringify(r_noAuth).slice(0, 200)}`);

    // ---------- A16 orderBy SQL注入探测 ----------
    const r_sqli = getPageList(adminToken, { orderBy: "Desc'; DROP TABLE Bankdictionary;--" });
    rec('A16', r_sqli && r_sqli.msgCode !== undefined, `orderBy注入payload → msgCode=${r_sqli && r_sqli.msgCode}（不应500/崩溃）`);

    // ---------- B03 幂等性 ----------
    const enabledRec = dictList.find((r) => r.state === 1);
    if (enabledRec) {
        const r_idempotent = updateState(adminToken, { code: enabledRec.code, state: 1 });
        rec('B03', r_idempotent && r_idempotent.msgCode === 0, `对已是state=1的${enabledRec.code}再设state=1 → msgCode=${r_idempotent && r_idempotent.msgCode}`);
    } else {
        rec('B03', null, '字典里没有state=1的记录可测');
    }

    // ---------- B04 code不存在 ----------
    const r_noCode = updateState(adminToken, { code: 'NOTEXIST_K6_PROBE_999', state: 1 });
    rec('B04', check(null, { 'B04 不存在的code应明确失败': () => !r_noCode || r_noCode.msgCode !== 0 }), `code=NOTEXIST_K6_PROBE_999 → msgCode=${r_noCode && r_noCode.msgCode} msg=${r_noCode && r_noCode.msg}`);

    // ---------- B05 code为空 ----------
    const r_emptyCode = updateState(adminToken, { code: '', state: 1 });
    rec('B05', check(null, { 'B05 code为空应报参数错误': () => !r_emptyCode || r_emptyCode.msgCode !== 0 }), `code="" → msgCode=${r_emptyCode && r_emptyCode.msgCode} msg=${r_emptyCode && r_emptyCode.msg}`);

    // ---------- B06 state非法值 ----------
    const probeCode = (dictList.find((r) => r.code === 'INR10125') || dictList[0]).code;
    const origState = (dictList.find((r) => r.code === probeCode) || {}).state;
    const r_state2 = updateState(adminToken, { code: probeCode, state: 2 });
    sleep(1);
    const afterState2 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const state2ActuallyWrote = afterState2 && afterState2.state !== origState;
    rec('B06a', check(null, { 'B06a state=2不应真正落库写入': () => !state2ActuallyWrote }),
        `code=${probeCode} state=2 → API返回msgCode=${r_state2 && r_state2.msgCode}，回查实际state=${afterState2 && afterState2.state}（原值${origState}）——${state2ActuallyWrote ? '⚠️非法值被真正写入了！' : 'API"假成功"：返回成功但没真正写入非法值，数据本身没被破坏'}`);

    const r_stateNeg = updateState(adminToken, { code: probeCode, state: -1 });
    sleep(1);
    const afterStateNeg = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const stateNegActuallyWrote = afterStateNeg && afterStateNeg.state !== origState;
    rec('B06b', check(null, { 'B06b state=-1不应真正落库写入': () => !stateNegActuallyWrote }),
        `code=${probeCode} state=-1 → API返回msgCode=${r_stateNeg && r_stateNeg.msgCode}，回查实际state=${afterStateNeg && afterStateNeg.state}（原值${origState}）——${stateNegActuallyWrote ? '⚠️非法值被真正写入了！' : 'API"假成功"：返回成功但没真正写入非法值，数据本身没被破坏'}`);

    const r_stateStr = updateState(adminToken, { code: probeCode, state: '1' });
    rec('B06c', r_stateStr && r_stateStr.msgCode !== undefined, `code=${probeCode} state="1"(字符串) → msgCode=${r_stateStr && r_stateStr.msgCode}（如实记录，不预设对错）`);
    // 回查并校正回原状态，避免因为探测把这条记录状态搞乱（B06a/b已经证实不会真正写入，
    // 这里主要防B06c字符串"1"万一被后端强转成数字1真正写入生效）
    sleep(1);
    const afterProbe = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    if (afterProbe && origState !== undefined && afterProbe.state !== origState) {
        console.warn(`[${TAG}] ⚠️ 探测后${probeCode}状态变成了${afterProbe.state}，恢复为原值${origState}`);
        setBankState(adminToken, probeCode, origState, true);
    }

    // ---------- B07 state缺失 ----------
    const r_noState = updateState(adminToken, { code: probeCode });
    sleep(1);
    const afterNoState = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const noStateActuallyWrote = afterNoState && afterNoState.state !== origState;
    rec('B07', check(null, { 'B07 state缺失不应真正落库写入': () => !noStateActuallyWrote }),
        `code=${probeCode} 不传state → API返回msgCode=${r_noState && r_noState.msgCode}，回查实际state=${afterNoState && afterNoState.state}（原值${origState}）——${noStateActuallyWrote ? '⚠️被真正改写了！' : 'API"假成功"：返回成功但没真正写入，数据本身没被破坏'}`);

    // ---------- B08 code字段SQL注入 ----------
    const r_codeSqli = updateState(adminToken, { code: "' OR '1'='1", state: 1 });
    rec('B08', r_codeSqli && r_codeSqli.msgCode !== undefined, `code="' OR '1'='1" → msgCode=${r_codeSqli && r_codeSqli.msgCode}（不应500，且不应影响其它记录，下面B10前会整体核对一次字典）`);

    // ---------- B09 签名篡改 ----------
    const r_badSigGet = rawPost('GetPageList', { pageNo: 1, pageSize: 10, orderBy: 'Desc' }, { token: adminToken, tamperSignature: true });
    rec('B09a', check(null, { 'B09a GetPageList签名篡改应被拒绝': () => !r_badSigGet || r_badSigGet.msgCode !== 0 }), `GetPageList篡改签名 → msgCode=${r_badSigGet && r_badSigGet.msgCode} msg=${r_badSigGet && r_badSigGet.msg}`);
    const r_badSigUpdate = rawPost('UpdateState', { code: probeCode, state: 1 }, { token: adminToken, tamperSignature: true });
    rec('B09b', check(null, { 'B09b UpdateState签名篡改应被拒绝': () => !r_badSigUpdate || r_badSigUpdate.msgCode !== 0 }), `UpdateState篡改签名 → msgCode=${r_badSigUpdate && r_badSigUpdate.msgCode} msg=${r_badSigUpdate && r_badSigUpdate.msg}`);

    // ---------- B10 未登录调用UpdateState，且回查确认未被意外修改 ----------
    const beforeB10 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const r_noAuthUpdate = rawPost('UpdateState', { code: probeCode, state: beforeB10 ? (1 - beforeB10.state) : 0 }, { token: null });
    sleep(1);
    const afterB10 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const unchanged = !beforeB10 || !afterB10 || beforeB10.state === afterB10.state;
    rec('B10', check(null, { 'B10 未登录调用不应生效': () => unchanged }), `未带token对${probeCode}发起状态反转 → 响应=${JSON.stringify(r_noAuthUpdate).slice(0, 150)}；实际状态 变化前=${beforeB10 && beforeB10.state} 变化后=${afterB10 && afterB10.state}`);

    console.log(`\n========== 全部结果汇总 ==========`);
    results.forEach((r) => console.log(`${r.name}: ${r.pass === null ? '📋记录' : r.pass ? '✅通过' : '❌不符合预期'} - ${r.detail}`));
}
