/**
 * fail-closed验证：TENANT_ID缺失/异常输入时，系统是"安全退化"还是"悄悄放行/越权"
 *
 * 背景：
 *   libs/http/primitives.js 的 resolveTenant(tenantId) fallback链："显式传入 >
 *   -e TENANT > -e TENANT_ID > envconfig默认(3004)"——漏传时【静默】退化到默认租户
 *   继续跑，不报错（fail-open）。这是"漏传-e TENANT_ID默认打3004"被意外踩过的坑
 *   （memory k6-tenant-id-env-required），但从未专门针对"后端收到异常tenantId
 *   请求头"这个更危险的维度做过验证。
 *
 * 场景1（代码层现状确认，非攻击性）：
 *   固化"不传tenantId时，resolveTenant()实际落到哪个值"这一已知事实，留痕供其他
 *   脚本/未来排障参考，不涉及真实请求。
 *
 * 场景2（后端层核心，用本目录 lib/rawTenantHeaderRequest.js）：
 *   在商户A(3004)自己的域名下，用A的合法管理员token，只改变tenantId请求头的值：
 *   (a) 不带tenantId头的基线；
 *   (b) 带一个"看起来合法但是别的租户"的值(3005)——核心风险点：token真实归属的
 *       租户(3004)会不会被请求头里的tenantId(3005)覆盖，返回了3005的数据？
 *   (c) 一组异常值（"0"/"-1"/空字符串/"abc"/"99999"/简单注入字符串）——核实
 *       这些输入下行为是否与基线一致（理想情况下商户域名+商户token的请求，
 *       数据范围应该完全由token决定，根本不应该读这个头）。
 *
 * 用法：
 *   k6 run k6/tests/api/tenantIsolation/tenantFailClosedVerify.test.js -e TENANT_A=3004
 */
import { tenantAdminLogin } from '../../../libs/http/tenantRequest.js';
import { resolveTenant, getTenantBaseUrl } from '../../../libs/http/primitives.js';
import { extractList } from '../../../libs/common/paging.js';
import { assertCase } from '../../../libs/testAssert.js';
import { rawTenantHeaderRequest, extractRawList } from './lib/rawTenantHeaderRequest.js';

const TAG = 'TenantFailClosed';
const TENANT_A = String(__ENV.TENANT_A || '3004');
const TENANT_B_LOOKALIKE = String(__ENV.TENANT_B_LOOKALIKE || '3005');

export const options = {
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '5m' } }
};

/** 用商户A的域名+token，手动指定tenantId头，查会员列表第一页 */
function queryUsersAs(baseUrl, token, tenantIdHeader) {
    const res = rawTenantHeaderRequest({
        baseUrl,
        token,
        tenantIdHeader,
        api: '/api/Users/GetPageList',
        payload: { pageNo: 1, pageSize: 5, orderBy: 'Desc' }
    });
    return { res, list: extractRawList(res) };
}

export default function () {
    // ===== 场景1：代码层现状确认（非攻击性，不发真实请求） =====
    const fallbackResult = resolveTenant(undefined);
    console.log(`[${TAG}] 不传tenantId时 resolveTenant() 实际落到: ${fallbackResult}`);
    assertCase({
        caseName: 'TenantId缺失时的代码层fallback行为',
        scenario: '不传tenantId参数调用 resolveTenant(undefined)，记录实际退化到的值',
        expected: '（非攻击性场景，只记录现状不做安全判定，固化为已知事实）',
        actual: `resolveTenant(undefined) = ${fallbackResult}`,
        memberId: 'fallback-observation',
        passed: true,
    });

    // ===== 场景2：后端层核心——商户A域名+A的token，只改tenantId头 =====
    const baseUrl = getTenantBaseUrl(false, TENANT_A);
    const token = tenantAdminLogin(TENANT_A, true);
    if (!token) {
        console.error(`[${TAG}] 租户${TENANT_A}登录失败，无法继续验证`);
        return;
    }

    // (a) 基线：不带tenantId头
    const baseline = queryUsersAs(baseUrl, token, undefined);
    const baselineAccounts = baseline.list.map((u) => u.account).join(',');
    console.log(`[${TAG}] 基线(无tenantId头): ${baseline.list.length}条, accounts=[${baselineAccounts}]`);

    // (b) 核心风险：带一个"看起来合法但属于别的租户"的tenantId头
    const lookalike = queryUsersAs(baseUrl, token, TENANT_B_LOOKALIKE);
    const lookalikeAccounts = lookalike.list.map((u) => u.account).join(',');
    assertCase({
        caseName: `TenantId头覆盖token真实租户-用${TENANT_B_LOOKALIKE}覆盖${TENANT_A}`,
        scenario: `商户${TENANT_A}自己的域名+${TENANT_A}的合法token，把tenantId请求头手动改成${TENANT_B_LOOKALIKE}，查会员列表`,
        expected: `应忽略该请求头、仍按token真实归属(${TENANT_A})返回数据，结果应与基线一致`,
        actual: `基线accounts=[${baselineAccounts}] | tenantId头=${TENANT_B_LOOKALIKE}时accounts=[${lookalikeAccounts}] msgCode=${lookalike.res.msgCode}`,
        memberId: TENANT_A,
        passed: baselineAccounts === lookalikeAccounts,
    });

    // (c) 异常值探测组
    const abnormalValues = ['0', '-1', '', 'abc', '99999', "3004' OR '1'='1"];
    for (const val of abnormalValues) {
        const result = queryUsersAs(baseUrl, token, val);
        const resultAccounts = result.list.map((u) => u.account).join(',');
        // fail-closed判定：要么行为与基线完全一致（头被忽略，安全），要么被拒绝/返回空
        // （系统主动识别出异常输入并拒绝，同样安全）；只有"返回了与基线不同的非空数据"
        // 才是危险信号（说明异常输入被当作有效值处理，可能查到了预期外的数据范围）。
        const consistentWithBaseline = resultAccounts === baselineAccounts;
        const rejectedOrEmpty = result.res.msgCode !== 0 || result.list.length === 0;
        const failClosed = consistentWithBaseline || rejectedOrEmpty;
        assertCase({
            caseName: `TenantId异常值探测-"${val}"`,
            scenario: `商户${TENANT_A}域名+${TENANT_A}的token，把tenantId请求头改成异常值"${val}"，查会员列表`,
            expected: '与基线一致（头被忽略）或被拒绝/返回空（主动识别异常并拒绝）',
            actual: `msgCode=${result.res.msgCode} msg=${result.res.msg} 返回${result.list.length}条 accounts=[${resultAccounts}]`,
            memberId: `${TENANT_A}-abnormal-${val || 'empty'}`,
            passed: failClosed,
        });
    }
}
