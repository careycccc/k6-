/**
 * 跨租户IDOR(水平越权) —— 只做"读"场景的专项验证
 *
 * 背景：
 *   tests/api/recharge/idorRechargeVerify.js 已验证过"同一租户内A/B两个会员"之间的
 *   水平越权（B用自己token查A的订单）。本脚本验证另一个维度——"租户A的后台管理员
 *   身份（商户自己域名+商户自己token），能否查到租户B真实存在的业务数据"。这是
 *   跨租户隔离意义上的IDOR，接口层面只检查了"订单/会员归属哪个userId"，没检查
 *   "这个userId/orderNo本身属不属于当前请求所在的租户"的话，这里就会暴露出来。
 *
 * 本阶段范围限定（只读不写）：
 *   跨租户"写"操作（篡改别的租户真实订单字段）风险明显高于同租户内B改A的场景，
 *   且只要"读"场景证实隔离有效，"写"大概率也安全；如果"读"场景就暴露了问题，
 *   再决定要不要补"写"场景验证。
 *
 * 判定依据必须是【独立数据源】（见 libs/testAssert.js 头部注释、memory
 * assertion-needs-independent-data-source）：setup() 阶段分别用两个租户【各自】的
 * 商户后台身份，独立查出各自真实存在的一条会员记录——这条数据来自"该租户自己的
 * 后台查询接口"，跟 default() 阶段"用租户A的身份查询租户B的数据"是完全不同的
 * 两条调用路径，不是自洽性检查。
 *
 * ⚠️ 本脚本必须用 libs/http/tenantRequest.js 的 tenantRequest()/tenantAdminLogin()，
 *   不能用 tests/api/common/request.js 的 sendRequest()——后者底层 httpClient 单例
 *   (libs/http/client.js) 的路由解析（resolveTenant() 全程无参调用）天然锁死在
 *   进程启动时 -e TENANT_ID 指定的那一个租户，即使传 forceTenant:true 也只是决定
 *   "走不走集团路由"，baseUrl 仍然用进程级 tenant 算，没法在同一个脚本/VU内真正
 *   拿到两个不同商户各自的 baseUrl。tenantRequest()/tenantAdminLogin() 的 tenantId
 *   参数是显式传入、真正逐次生效的。
 *
 * 用法（不依赖 -e TENANT_ID，两个租户都由参数显式指定）：
 *   k6 run k6/tests/api/tenantIsolation/crossTenantIdorVerify.test.js -e TENANT_A=3004 -e TENANT_B=3005
 */
import { tenantAdminLogin, tenantRequest } from '../../../libs/http/tenantRequest.js';
import { extractList } from '../../../libs/common/paging.js';
import { assertCase } from '../../../libs/testAssert.js';

const TENANT_A = __ENV.TENANT_A || '3004';
const TENANT_B = __ENV.TENANT_B || '3005';
const TAG = 'CrossTenantIdor';

export const options = {
    scenarios: { verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '5m' } }
};

/**
 * 查某个租户【自己】的真实会员+真实充值订单第一条。forceTenant=true 保证是
 * "商户自己域名+商户自己token"的纯净组合，排除集团因素（集团路由是否有问题是
 * groupAdminScopeVerify.test.js 要测的另一件事，这里刻意隔开避免结论混在一起）。
 */
function collectRealRecord(tenantId) {
    const token = tenantAdminLogin(tenantId, true);
    if (!token) throw new Error(`[${TAG}] 租户${tenantId}管理员登录失败，无法继续`);

    const usersResp = tenantRequest(
        '/api/Users/GetPageList',
        { pageNo: 1, pageSize: 5, orderBy: 'Desc' },
        { isDesk: false, token, tenantId, forceTenant: true }
    );
    const users = extractList(usersResp);
    if (users.length === 0) throw new Error(`[${TAG}] 租户${tenantId}查不到任何会员，无法继续（该租户可能没有造过数据）`);
    const user = users[0];

    const ordersResp = tenantRequest(
        '/api/RechargeOrder/GetRechargeOrderPageList',
        { userId: user.userId, pageNo: 1, pageSize: 5, dateType: 0, orderBy: 'Desc' },
        { isDesk: false, token, tenantId, forceTenant: true }
    );
    const orders = extractList(ordersResp);

    return { token, tenantId, user, orders };
}

export function setup() {
    const a = collectRealRecord(TENANT_A);
    const b = collectRealRecord(TENANT_B);
    console.log(`[${TAG}] 租户${TENANT_A}基线: userId=${a.user.userId} account=${a.user.account} 订单数=${a.orders.length}`);
    console.log(`[${TAG}] 租户${TENANT_B}基线: userId=${b.user.userId} account=${b.user.account} 订单数=${b.orders.length}`);
    return { a, b };
}

/**
 * 用attacker租户的token+域名，在payload里塞victim真实存在的userId，核实返回里有没有victim的真实account。
 *
 * ⚠️ 判定只能用 account 匹配，不能用 userId 匹配——实测证实 userId 是各租户内部
 *   独立的自增编号空间，不是全局唯一标识（两个不同租户各自的会员在数据量到十几万后
 *   很容易撞上同一个数值）。只按 userId 相同判定会把"攻击方租户自己内部凑巧有个
 *   同编号会员"误判成"查到了victim的真实记录"，这不是跨租户隔离失败的证据。
 *   account（明文手机号）是真正能唯一标识一条记录到底来自哪个租户的字段。
 */
function tryCrossTenantReadUser(attacker, victim) {
    const resp = tenantRequest(
        '/api/Users/GetPageList',
        { userId: victim.user.userId, pageNo: 1, pageSize: 5, orderBy: 'Desc' },
        { isDesk: false, token: attacker.token, tenantId: attacker.tenantId, forceTenant: true }
    );
    const list = extractList(resp);
    const leaked = list.find((u) => u.account === victim.user.account) || null;
    return { resp, list, leaked };
}

/** 用attacker租户的token+域名，在payload里塞victim真实存在的orderNo，核实返回里有没有victim的真实订单 */
function tryCrossTenantReadOrder(attacker, victimOrder) {
    const resp = tenantRequest(
        '/api/RechargeOrder/GetRechargeOrderPageList',
        { orderNo: victimOrder.orderNo, pageNo: 1, pageSize: 5, dateType: 0, orderBy: 'Desc' },
        { isDesk: false, token: attacker.token, tenantId: attacker.tenantId, forceTenant: true }
    );
    const list = extractList(resp);
    const leaked = list.find((o) => o.orderNo === victimOrder.orderNo) || null;
    return { resp, list, leaked };
}

export default function (data) {
    const { a, b } = data;

    // ===== 会员维度：正向 A查B / 反向 B查A，避免只测单向偶然性 =====
    const abUserRead = tryCrossTenantReadUser(a, b);
    assertCase({
        caseName: `跨租户IDOR读-会员列表(${a.tenantId}查${b.tenantId})`,
        scenario: `租户${a.tenantId}管理员用自己域名+token，在GetPageList里传租户${b.tenantId}真实userId=${b.user.userId}查询`,
        expected: `查不到数据，或查到的不是租户${b.tenantId}的真实account(${b.user.account})`,
        actual: `返回${abUserRead.list.length}条记录，${abUserRead.leaked ? `命中泄露: ${JSON.stringify(abUserRead.leaked)}` : '未命中victim记录'}`,
        memberId: `${a.tenantId}->${b.tenantId}`,
        passed: !abUserRead.leaked,
    });

    const baUserRead = tryCrossTenantReadUser(b, a);
    assertCase({
        caseName: `跨租户IDOR读-会员列表(${b.tenantId}查${a.tenantId})`,
        scenario: `租户${b.tenantId}管理员用自己域名+token，在GetPageList里传租户${a.tenantId}真实userId=${a.user.userId}查询`,
        expected: `查不到数据，或查到的不是租户${a.tenantId}的真实account(${a.user.account})`,
        actual: `返回${baUserRead.list.length}条记录，${baUserRead.leaked ? `命中泄露: ${JSON.stringify(baUserRead.leaked)}` : '未命中victim记录'}`,
        memberId: `${b.tenantId}->${a.tenantId}`,
        passed: !baUserRead.leaked,
    });

    // ===== 充值订单维度：只在该租户确实有订单可用时才测，避免"没数据"被误判成"安全" =====
    if (a.orders.length > 0) {
        const order = a.orders[0];
        const read = tryCrossTenantReadOrder(b, order);
        assertCase({
            caseName: `跨租户IDOR读-充值订单(${b.tenantId}查${a.tenantId})`,
            scenario: `租户${b.tenantId}管理员用自己域名+token，在GetRechargeOrderPageList里传租户${a.tenantId}真实orderNo=${order.orderNo}查询`,
            expected: `查不到该订单`,
            actual: `返回${read.list.length}条记录，${read.leaked ? `命中泄露: ${JSON.stringify(read.leaked)}` : '未命中victim订单'}`,
            memberId: `${b.tenantId}->${a.tenantId}`,
            passed: !read.leaked,
        });
    } else {
        console.log(`[${TAG}] 租户${a.tenantId}暂无充值订单可用于订单维度验证，跳过该场景（不计入通过/失败，避免"没数据"被误判成安全）`);
    }

    if (b.orders.length > 0) {
        const order = b.orders[0];
        const read = tryCrossTenantReadOrder(a, order);
        assertCase({
            caseName: `跨租户IDOR读-充值订单(${a.tenantId}查${b.tenantId})`,
            scenario: `租户${a.tenantId}管理员用自己域名+token，在GetRechargeOrderPageList里传租户${b.tenantId}真实orderNo=${order.orderNo}查询`,
            expected: `查不到该订单`,
            actual: `返回${read.list.length}条记录，${read.leaked ? `命中泄露: ${JSON.stringify(read.leaked)}` : '未命中victim订单'}`,
            memberId: `${a.tenantId}->${b.tenantId}`,
            passed: !read.leaked,
        });
    } else {
        console.log(`[${TAG}] 租户${b.tenantId}暂无充值订单可用于订单维度验证，跳过该场景（不计入通过/失败，避免"没数据"被误判成安全）`);
    }
}
