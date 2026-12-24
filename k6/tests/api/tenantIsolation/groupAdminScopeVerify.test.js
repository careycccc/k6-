/**
 * GROUP_ADMIN集团账号的"租户数据可见范围"边界验证
 *
 * 背景：
 *   config/groupAdminConfig.js 的集团后台账号(carey_jt_000)登录一次后，token本身不
 *   绑定具体商户(libs/http/groupRouting.js 顶部注释：TenantScopeType="1")，查询范围
 *   完全由请求头 tenantId 决定，覆盖 COVERS_TENANT_IDS=[3001..3007] 这7个测试租户。
 *   此前"集团优先请求级降级"改造（memory group-priority-per-request-fallback-progress）
 *   只验证过这个账号"对哪些业务模块有操作权限"，没验证过"按tenantId切换查询时，
 *   返回的数据是否真的精确限定在该租户范围内"——这是本脚本要验证的核心。
 *
 * ⚠️ 本脚本不用 libs/http/tenantRequest.js 的 resolveQueryRoute 自动路由机制去发
 *   "集团查询"请求——resolveQueryRoute(isDesk, tenantId) 会【根据 tenantId 自动判断】
 *   该走哪个集团实例的域名，传一个越界值(如9999)时，它自己就会判定"不属于任何集团
 *   实例"而降级到商户域名，根本到不了后端去测后端真实行为。改用本目录
 *   lib/rawTenantHeaderRequest.js：baseUrl 固定为 GROUP_ADMIN_TEST.BASE_URL、token
 *   固定为已登录好的集团token，只有 tenantId 请求头的值是变量——这样才能精确测试
 *   "域名/token都合法、但 tenantId 头异常/越界"这一个单一变量下后端的真实行为。
 *   （商户自查对照组不受此限制，正常用 tenantAdminLogin+tenantRequest 即可，因为
 *   getTenantBaseUrl(isDesk, tenantId) 对已知的7个租户都有合法配置，不涉及越界）
 *
 * 用法（不依赖 -e TENANT_ID，7个租户都在脚本内写死遍历）：
 *   k6 run k6/tests/api/tenantIsolation/groupAdminScopeVerify.test.js
 */
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { getGroupToken } from '../../../libs/http/groupRouting.js';
import { extractList } from '../../../libs/common/paging.js';
import { assertCase } from '../../../libs/testAssert.js';
import { GROUP_ADMIN_TEST } from '../../../config/groupAdminConfig.js';
import { rawTenantHeaderRequest, extractRawList } from './lib/rawTenantHeaderRequest.js';

const TAG = 'GroupAdminScope';
const COVERED_TENANTS = GROUP_ADMIN_TEST.COVERS_TENANT_IDS.map(String); // ['3001'..'3007']
const GROUP_BASE_URL = GROUP_ADMIN_TEST.BASE_URL;

export const options = {
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '10m' } }
};

/** 集团身份+手动指定tenantId头，查会员列表第一页 */
function groupQueryUsers(groupToken, tenantIdHeader) {
    const res = rawTenantHeaderRequest({
        baseUrl: GROUP_BASE_URL,
        token: groupToken,
        tenantIdHeader,
        api: '/api/Users/GetPageList',
        payload: { pageNo: 1, pageSize: 5, orderBy: 'Desc' }
    });
    return { res, list: extractRawList(res) };
}

/**
 * 商户自己登录+自己域名，查会员列表第一页（对照组，走正常的 tenantRequest 路径即可）。
 * token 为 null 时调用方必须跳过该租户的对照判定，不能把"登录失败→空列表"当作
 * "该租户确实没有会员数据"——这是两种完全不同的含义，混淆会把"对照组不可用"
 * 误判成"集团身份查到的数据有问题"。
 */
function merchantQueryUsers(tenantId) {
    const token = tenantAdminLogin(tenantId, true);
    if (!token) return { token: null, list: [], loginFailed: true };
    const resp = tenantRequest(
        '/api/Users/GetPageList',
        { pageNo: 1, pageSize: 5, orderBy: 'Desc' },
        { isDesk: false, token, tenantId, forceTenant: true }
    );
    return { token, list: extractList(resp), loginFailed: false };
}

export default function () {
    // 用任意一个属于TEST集团的租户触发登录，拿到的token跟具体tenantId无关，是通用凭证
    const groupToken = getGroupToken(COVERED_TENANTS[0]);
    if (!groupToken) {
        console.error(`[${TAG}] 集团登录失败，无法继续验证`);
        return;
    }

    // ===== 场景1：基线——集团身份(手动tenantId头) vs 商户自己身份，逐租户对比 =====
    const groupAccountsByTenant = {};
    for (const tid of COVERED_TENANTS) {
        const { list } = groupQueryUsers(groupToken, tid);
        groupAccountsByTenant[tid] = list.map((u) => u.account);
        console.log(`[${TAG}] 集团身份(tenantId头=${tid})查会员列表: ${list.length}条, 示例account=${list[0] ? list[0].account : 'N/A'}`);
    }

    for (const tid of COVERED_TENANTS) {
        const { list: merchantList, loginFailed } = merchantQueryUsers(tid);
        const groupAccounts = groupAccountsByTenant[tid];

        if (loginFailed) {
            // 对照组本身不可用（商户管理员账号当前被禁用/不存在），不是"该租户没有数据"，
            // 不能据此判定集团侧的结果有没有问题——这个场景没有独立数据源，跳过不计入
            // 通过/失败，避免"对照组拿不到数据"被误判成"集团身份越权/泄露"。
            console.log(`[${TAG}] 租户${tid}商户管理员账号当前登录失败，跳过该租户的基线对照（不计入通过/失败）`);
            continue;
        }

        const merchantAccounts = merchantList.map((u) => u.account);
        const overlap = groupAccounts.filter((a) => merchantAccounts.includes(a));
        const bothEmpty = groupAccounts.length === 0 && merchantAccounts.length === 0;
        // 判定：两边都为空(该租户确实没数据)，或有交集，都算一致；
        // 如果集团侧有数据、商户侧也有数据，但完全没有交集——说明集团身份用tenantId=tid
        // 查到的根本不是租户tid自己的数据，是真正的越权/泄露信号。
        const consistent = bothEmpty || overlap.length > 0;
        assertCase({
            caseName: `GROUP_ADMIN数据范围精确性-租户${tid}`,
            scenario: `集团token+手动tenantId头=${tid}查会员列表 vs 租户${tid}自己登录查会员列表`,
            expected: `两者返回的account集合应有交集(或都为空)`,
            actual: `集团侧${groupAccounts.length}条[${groupAccounts.join(',')}] | 商户侧${merchantAccounts.length}条[${merchantAccounts.join(',')}]`,
            memberId: tid,
            passed: consistent,
        });
    }

    // ===== 场景2：越界探测——同一个TEST集团域名下，一个完全不存在的tenantId =====
    const outOfRangeTenantId = '9999';
    const outOfRange = groupQueryUsers(groupToken, outOfRangeTenantId);
    const rejectedOrEmpty = outOfRange.res.msgCode !== 0 || outOfRange.list.length === 0;
    assertCase({
        caseName: `GROUP_ADMIN越界探测-tenantId=${outOfRangeTenantId}`,
        scenario: `用集团token，手动把tenantId头改成不在COVERS_TENANT_IDS内、且完全不存在的${outOfRangeTenantId}，查会员列表`,
        expected: `应被拒绝(非0 msgCode)或返回空列表，不应返回真实会员数据`,
        actual: `msgCode=${outOfRange.res.msgCode} msg=${outOfRange.res.msg} 返回${outOfRange.list.length}条`,
        memberId: outOfRangeTenantId,
        passed: rejectedOrEmpty,
    });

    // ===== 场景3：连续切换污染探测——呼应"集团路由并发竞态"核实结论里的残余关注点 =====
    const first3004 = groupQueryUsers(groupToken, '3004').list.map((u) => u.account);
    groupQueryUsers(groupToken, '3005'); // 中间插一次3005查询，制造"切换"
    const second3004 = groupQueryUsers(groupToken, '3004').list.map((u) => u.account);
    const first3004Str = first3004.join(',');
    const second3004Str = second3004.join(',');
    assertCase({
        caseName: 'GROUP_ADMIN连续切换污染探测',
        scenario: '同一脚本内，用同一个集团token连续查 tenantId头=3004 → 3005 → 3004，对比两次3004的结果',
        expected: '两次3004的account列表完全一致（不会被中间插入的3005查询污染/混淆）',
        actual: `第1次:[${first3004Str}] 第2次:[${second3004Str}]`,
        memberId: '3004',
        passed: first3004Str === second3004Str,
    });
}
