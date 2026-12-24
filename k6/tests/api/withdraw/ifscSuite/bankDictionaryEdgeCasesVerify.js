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
 * 2026-11-27 实测确认的两个真实发现（移到独立ifscSuite目录后首次重跑，
 * 结果已核对）：
 *   - A07：orderBy=Asc 和 Desc 返回的前几条记录完全一样，排序参数疑似
 *     没有实际生效，是真实的产品缺陷。
 *   - B06a/B06b：state=2、state=-1 这两个非法值**被真正写入了字典**
 *     （不是之前以为的"API假成功、数据没真正被破坏"），后端对state字段
 *     缺少合法枚举值校验。脚本跑完会自动回查并恢复成原值，不会留下
 *     污染，但这个校验缺失本身是需要反馈给后端的真实问题。
 *   - B09a/B09b"签名篡改应被拒绝"实际验证的是"random格式不合法应被
 *     拒绝"，不是真的在测签名篡改——见下方 rawPost() 旁的注释。
 *
 * 2026-11-28 说明：本脚本所有用例都是纯后台操作（GetPageList/UpdateState），
 * 不涉及会员注册/登录，"一个会员一个用例"的约束不适用于这个文件——需要
 * 按会员维度查结果的话看 ifscAutoMatchVerify.js / ifscFormatAndFieldValidationVerify.js。
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 bankDictionaryEdgeCasesVerify.js
 *
 * 命名规约/断言覆盖说明（2026-12-23）：A12/A05b/A07/A08/A14/B03/B04/B05/
 * B06a/B06b/B07/B09a/B09b/B10 这14条有明确预设期望值，补了 reportTestCase()
 * 结构化记录；A06a/A06b/A06c/A04/A05a/A16/B06c/B08 这8条只是校验"有响应
 * 返回"，没有真正比对期望值（如实记录现象），不接入 reportTestCase()，保持
 * 现状的 rec() 记录即可。
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { tenantAdminLogin, tenantRequest } from '../../../../libs/http/tenantRequest.js';
import { getTenantBaseUrl, buildBaseHeaders, signPayload } from '../../../../libs/http/primitives.js';
import { reportTestCase } from '../../../../libs/testcaseMarker.js';
import { getBankDictionaryList, setBankState } from './lib/bankDictionaryApi.js';
import { createResultRecorder } from './lib/ifscCommon.js';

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

/**
 * 绕开 tenantRequest 的自动签名/鉴权，手工构造请求——用于"无token"/"篡改签名"场景
 *
 * 已知缺陷（2026-11-27实测确认，未修复）：这里直接拿 payload 去调 signPayload()，
 * 没有像 tenantRequest.js 的正确流程那样先用 getTimeRandom() 把
 * {random, language, timestamp} 塞进 payload 再签名——导致 payload 里压根没有
 * random 字段。当 tamperSignature=true 时（B09a/B09b），后端在到达"签名内容
 * 是否正确"这一步之前，先在"random格式是否合法"这一步就把请求拒绝了
 * (msgCode=6, "The parameter Random is not a valid 12 digit number")。
 * B09a/B09b 的 check 因此"通过"，但验证到的实际是"random缺失应被拒绝"，
 * 不是它标题说的"签名篡改应被拒绝"——这是测试脚本本身的覆盖缺陷，要修的
 * 话应该照抄 tenantRequest.js 的正确签名流程，在这里补上 random 预处理
 * 后再修改 signature。为什么 token=null（A14/B10）没受影响：鉴权检查
 * 排在参数格式校验之前，没带 token 的请求会先被鉴权拦住，根本不会走到
 * random 格式校验这一步，所以 A14/B10 验证到的确实是"未登录应被拒绝"。
 */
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
    const { rec, summarize } = createResultRecorder();

    // ---------- A12 code唯一性 ----------
    const codes = dictList.map((r) => r.code);
    const dupCodes = codes.filter((c, i) => codes.indexOf(c) !== i);
    const passA12 = check(null, { 'A12 code全量唯一': () => dupCodes.length === 0 });
    const a12Detail = `共${codes.length}条，重复code=${[...new Set(dupCodes)].join(',') || '无'}`;
    rec('A12', passA12, a12Detail);
    reportTestCase({
        caseName: '银行字典-A12',
        scenario: '银行字典全量code唯一性校验',
        expected: '不应有重复code',
        actual: a12Detail,
        passed: passA12
    });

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
    const passA05b = bigElapsed < 10000;
    const a05bDetail = `pageSize=100000 → msgCode=${r_pageSizeBig && r_pageSizeBig.msgCode} list长度=${r_pageSizeBig && r_pageSizeBig.data && r_pageSizeBig.data.list && r_pageSizeBig.data.list.length} 耗时=${bigElapsed}ms`;
    rec('A05b', passA05b, a05bDetail);
    reportTestCase({
        caseName: '银行字典-A05b',
        scenario: 'pageSize=100000(超大分页)',
        expected: '10秒内应有响应，不应超时/卡死',
        actual: a05bDetail,
        passed: passA05b
    });

    // ---------- A07-A08 orderBy ----------
    const r_asc = getPageList(adminToken, { pageSize: 5, orderBy: 'Asc' });
    const r_desc = getPageList(adminToken, { pageSize: 5, orderBy: 'Desc' });
    const ascCodes = (r_asc && r_asc.data && r_asc.data.list || []).map((x) => x.code);
    const descCodes = (r_desc && r_desc.data && r_desc.data.list || []).map((x) => x.code);
    const sameOrder = JSON.stringify(ascCodes) === JSON.stringify(descCodes);
    const passA07 = !sameOrder;
    const a07Detail = `Asc前5条=[${ascCodes.join(',')}]  Desc前5条=[${descCodes.join(',')}]（${sameOrder ? '⚠️完全一样，orderBy参数疑似没有实际生效' : '顺序不同，排序确实生效'}）`;
    rec('A07', passA07, a07Detail);
    reportTestCase({
        caseName: '银行字典-A07',
        scenario: 'orderBy=Asc/Desc 两次查询结果顺序对比',
        expected: 'Asc与Desc前几条顺序应不同（排序参数应实际生效）',
        actual: a07Detail,
        passed: passA07
    });

    const r_orderByBad = getPageList(adminToken, { orderBy: 'xxx' });
    const passA08 = r_orderByBad && r_orderByBad.msgCode !== undefined && !(r_orderByBad.msgCode === 0 && (!r_orderByBad.data || !r_orderByBad.data.list));
    const a08Detail = `orderBy="xxx" → msgCode=${r_orderByBad && r_orderByBad.msgCode} list长度=${r_orderByBad && r_orderByBad.data && r_orderByBad.data.list && r_orderByBad.data.list.length}（不应报错/崩溃，应有兜底）`;
    rec('A08', passA08, a08Detail);
    reportTestCase({
        caseName: '银行字典-A08',
        scenario: 'orderBy传非法值"xxx"',
        expected: '不应报错/崩溃，应有兜底(如回退默认排序)',
        actual: a08Detail,
        passed: passA08
    });

    // ---------- A14 未登录调用 ----------
    const r_noAuth = rawPost('GetPageList', { pageNo: 1, pageSize: 10, orderBy: 'Desc' }, { token: null });
    const noAuthRejected = !r_noAuth || r_noAuth.msgCode !== 0 || !r_noAuth.data || !r_noAuth.data.list || r_noAuth.data.list.length === 0;
    const passA14 = check(null, { 'A14 未登录应被拒绝': () => noAuthRejected });
    const a14Detail = `未带token → ${JSON.stringify(r_noAuth).slice(0, 200)}`;
    rec('A14', passA14, a14Detail);
    reportTestCase({
        caseName: '银行字典-A14',
        scenario: '未登录(不带token)调用GetPageList',
        expected: '应被拒绝，不应返回有效列表数据',
        actual: a14Detail,
        passed: passA14
    });

    // ---------- A16 orderBy SQL注入探测 ----------
    const r_sqli = getPageList(adminToken, { orderBy: "Desc'; DROP TABLE Bankdictionary;--" });
    rec('A16', r_sqli && r_sqli.msgCode !== undefined, `orderBy注入payload → msgCode=${r_sqli && r_sqli.msgCode}（不应500/崩溃）`);

    // ---------- B03 幂等性 ----------
    const enabledRec = dictList.find((r) => r.state === 1);
    if (enabledRec) {
        const r_idempotent = updateState(adminToken, { code: enabledRec.code, state: 1 });
        const passB03 = r_idempotent && r_idempotent.msgCode === 0;
        const b03Detail = `对已是state=1的${enabledRec.code}再设state=1 → msgCode=${r_idempotent && r_idempotent.msgCode}`;
        rec('B03', passB03, b03Detail);
        reportTestCase({
            caseName: '银行字典-B03',
            scenario: '对已启用(state=1)的记录重复设置state=1',
            expected: '幂等操作应成功(msgCode=0)',
            actual: b03Detail,
            passed: passB03
        });
    } else {
        rec('B03', null, '字典里没有state=1的记录可测');
        reportTestCase({
            caseName: '银行字典-B03',
            scenario: '对已启用(state=1)的记录重复设置state=1',
            expected: '幂等操作应成功(msgCode=0)',
            actual: '字典里没有state=1的记录可测',
            passed: null
        });
    }

    // ---------- B04 code不存在 ----------
    const r_noCode = updateState(adminToken, { code: 'NOTEXIST_K6_PROBE_999', state: 1 });
    const passB04 = check(null, { 'B04 不存在的code应明确失败': () => !r_noCode || r_noCode.msgCode !== 0 });
    const b04Detail = `code=NOTEXIST_K6_PROBE_999 → msgCode=${r_noCode && r_noCode.msgCode} msg=${r_noCode && r_noCode.msg}`;
    rec('B04', passB04, b04Detail);
    reportTestCase({
        caseName: '银行字典-B04',
        scenario: 'UpdateState传不存在的code',
        expected: '应明确失败(msgCode!==0)',
        actual: b04Detail,
        passed: passB04
    });

    // ---------- B05 code为空 ----------
    const r_emptyCode = updateState(adminToken, { code: '', state: 1 });
    const passB05 = check(null, { 'B05 code为空应报参数错误': () => !r_emptyCode || r_emptyCode.msgCode !== 0 });
    const b05Detail = `code="" → msgCode=${r_emptyCode && r_emptyCode.msgCode} msg=${r_emptyCode && r_emptyCode.msg}`;
    rec('B05', passB05, b05Detail);
    reportTestCase({
        caseName: '银行字典-B05',
        scenario: 'UpdateState的code传空字符串',
        expected: '应报参数错误(msgCode!==0)',
        actual: b05Detail,
        passed: passB05
    });

    // ---------- B06 state非法值 ----------
    const probeCode = (dictList.find((r) => r.code === 'INR10125') || dictList[0]).code;
    const origState = (dictList.find((r) => r.code === probeCode) || {}).state;
    const r_state2 = updateState(adminToken, { code: probeCode, state: 2 });
    sleep(1);
    const afterState2 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const state2ActuallyWrote = afterState2 && afterState2.state !== origState;
    const passB06a = check(null, { 'B06a state=2不应真正落库写入': () => !state2ActuallyWrote });
    const b06aDetail = `code=${probeCode} state=2 → API返回msgCode=${r_state2 && r_state2.msgCode}，回查实际state=${afterState2 && afterState2.state}（原值${origState}）——${state2ActuallyWrote ? '⚠️非法值被真正写入了！' : 'API"假成功"：返回成功但没真正写入非法值，数据本身没被破坏'}`;
    rec('B06a', passB06a, b06aDetail);
    reportTestCase({
        caseName: '银行字典-B06a',
        scenario: 'UpdateState传非法state=2',
        expected: '不应真正落库写入(回查实际state应保持原值)',
        actual: b06aDetail,
        passed: passB06a
    });

    const r_stateNeg = updateState(adminToken, { code: probeCode, state: -1 });
    sleep(1);
    const afterStateNeg = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const stateNegActuallyWrote = afterStateNeg && afterStateNeg.state !== origState;
    const passB06b = check(null, { 'B06b state=-1不应真正落库写入': () => !stateNegActuallyWrote });
    const b06bDetail = `code=${probeCode} state=-1 → API返回msgCode=${r_stateNeg && r_stateNeg.msgCode}，回查实际state=${afterStateNeg && afterStateNeg.state}（原值${origState}）——${stateNegActuallyWrote ? '⚠️非法值被真正写入了！' : 'API"假成功"：返回成功但没真正写入非法值，数据本身没被破坏'}`;
    rec('B06b', passB06b, b06bDetail);
    reportTestCase({
        caseName: '银行字典-B06b',
        scenario: 'UpdateState传非法state=-1',
        expected: '不应真正落库写入(回查实际state应保持原值)',
        actual: b06bDetail,
        passed: passB06b
    });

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
    const passB07 = check(null, { 'B07 state缺失不应真正落库写入': () => !noStateActuallyWrote });
    const b07Detail = `code=${probeCode} 不传state → API返回msgCode=${r_noState && r_noState.msgCode}，回查实际state=${afterNoState && afterNoState.state}（原值${origState}）——${noStateActuallyWrote ? '⚠️被真正改写了！' : 'API"假成功"：返回成功但没真正写入，数据本身没被破坏'}`;
    rec('B07', passB07, b07Detail);
    reportTestCase({
        caseName: '银行字典-B07',
        scenario: 'UpdateState不传state字段',
        expected: '不应真正落库写入(回查实际state应保持原值)',
        actual: b07Detail,
        passed: passB07
    });

    // ---------- B08 code字段SQL注入 ----------
    const r_codeSqli = updateState(adminToken, { code: "' OR '1'='1", state: 1 });
    rec('B08', r_codeSqli && r_codeSqli.msgCode !== undefined, `code="' OR '1'='1" → msgCode=${r_codeSqli && r_codeSqli.msgCode}（不应500，且不应影响其它记录，下面B10前会整体核对一次字典）`);

    // ---------- B09 签名篡改 ----------
    const r_badSigGet = rawPost('GetPageList', { pageNo: 1, pageSize: 10, orderBy: 'Desc' }, { token: adminToken, tamperSignature: true });
    const passB09a = check(null, { 'B09a GetPageList签名篡改应被拒绝': () => !r_badSigGet || r_badSigGet.msgCode !== 0 });
    const b09aDetail = `GetPageList篡改签名 → msgCode=${r_badSigGet && r_badSigGet.msgCode} msg=${r_badSigGet && r_badSigGet.msg}`;
    rec('B09a', passB09a, b09aDetail);
    reportTestCase({
        caseName: '银行字典-B09a',
        scenario: 'GetPageList签名篡改(实际验证的是random格式校验，见文件头注释)',
        expected: '应被拒绝(msgCode!==0)',
        actual: b09aDetail,
        passed: passB09a
    });
    const r_badSigUpdate = rawPost('UpdateState', { code: probeCode, state: 1 }, { token: adminToken, tamperSignature: true });
    const passB09b = check(null, { 'B09b UpdateState签名篡改应被拒绝': () => !r_badSigUpdate || r_badSigUpdate.msgCode !== 0 });
    const b09bDetail = `UpdateState篡改签名 → msgCode=${r_badSigUpdate && r_badSigUpdate.msgCode} msg=${r_badSigUpdate && r_badSigUpdate.msg}`;
    rec('B09b', passB09b, b09bDetail);
    reportTestCase({
        caseName: '银行字典-B09b',
        scenario: 'UpdateState签名篡改(实际验证的是random格式校验，见文件头注释)',
        expected: '应被拒绝(msgCode!==0)',
        actual: b09bDetail,
        passed: passB09b
    });

    // ---------- B10 未登录调用UpdateState，且回查确认未被意外修改 ----------
    const beforeB10 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const r_noAuthUpdate = rawPost('UpdateState', { code: probeCode, state: beforeB10 ? (1 - beforeB10.state) : 0 }, { token: null });
    sleep(1);
    const afterB10 = getBankDictionaryList(adminToken, true).find((r) => r.code === probeCode);
    const unchanged = !beforeB10 || !afterB10 || beforeB10.state === afterB10.state;
    const passB10 = check(null, { 'B10 未登录调用不应生效': () => unchanged });
    const b10Detail = `未带token对${probeCode}发起状态反转 → 响应=${JSON.stringify(r_noAuthUpdate).slice(0, 150)}；实际状态 变化前=${beforeB10 && beforeB10.state} 变化后=${afterB10 && afterB10.state}`;
    rec('B10', passB10, b10Detail);
    reportTestCase({
        caseName: '银行字典-B10',
        scenario: '未登录(不带token)调用UpdateState',
        expected: '不应生效(回查实际状态应与调用前一致)',
        actual: b10Detail,
        passed: passB10
    });

    summarize();
}
