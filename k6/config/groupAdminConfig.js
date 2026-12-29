// ============================================
// 集团后台配置 - 跨租户数据汇总后台
// ============================================
//
// 背景：
//   envconfig.js 里的 3001~3007 属于测试环境，3101 属于预发布(UAT)环境，
//   这些都是"单租户"后台(每个租户各自的业务管理后台)。
//
//   集团后台是另一套独立系统，按"测试/预发布"两个环境各一套，分别汇总
//   收集旗下多个租户的数据：
//     - 测试环境集团后台：收集 3001~3007 这些测试租户的数据
//     - 预发布环境集团后台：收集 3101 这个UAT租户的数据
//
//   2026-10-24 第一次整理进项目，目前只记录登录凭据/覆盖范围，还没有
//   写任何请求封装——集团后台的API协议、域名解析方式是否能直接复用
//   envconfig.js 那套 tenantRequest/getBaseUrl 机制，未经验证，不能假设
//   和现有租户后台一致，等真的要写集团后台相关脚本时再确认。
//
// GOOGLE_SECRET 用途同 envconfig.js：TOTP(RFC6238) 密钥，配合
//   k6/libs/http/tenantRequest.js 的 totpVCode() 可以算出6位验证码。
//   2026-10-24 两套配置均已实测登录成功(直接调用 GROUP_ADMIN_TEST/UAT 对应
//   账号+totpVCode算出的vCode打 /api/Login/Login，返回 code=0 拿到真实
//   token，GroupCode 分别是 G1002/G001)。
//   ⚠️ GROUP_ADMIN_TEST 的 GOOGLE_SECRET 里有一个字符"4"，不属于标准
//   Base32 字符集(A-Z+2-7)——一开始怀疑是抄录笔误，但实测证明密钥本身
//   没问题：项目的 base32Decode() 对不认识的字符是静默跳过
//   (`if (idx < 0) continue`)，不会报错也不会中断解码，"4"被自动忽略，
//   不影响算出来的验证码。记录这一点是提醒：以后遇到"密钥里有不像
//   Base32的字符"，不代表密钥一定错，不能只凭字符集判断，要实际登录验证。
//
// 2026-11-02：BASE_URL / ADMIN_USERNAME / ADMIN_PASSWORD / GOOGLE_SECRET
//   已迁移到项目根目录的 .env（不进 git），本文件只负责读取 + 组装。
//   NAME、COVERS_TENANT_IDS 不是敏感信息、也不适合塞进 .env 的扁平
//   键值对格式（后者是数组），继续留在代码里。
// ============================================

import { getEnvValue } from './envFileLoader.js';

function buildGroupAdmin(prefix, name, coversTenantIds) {
    return {
        NAME: name,
        BASE_URL: getEnvValue(`${prefix}_BASE_URL`),
        ADMIN_USERNAME: getEnvValue(`${prefix}_ADMIN_USERNAME`),
        ADMIN_PASSWORD: getEnvValue(`${prefix}_ADMIN_PASSWORD`),
        GOOGLE_SECRET: getEnvValue(`${prefix}_GOOGLE_SECRET`), // 含非标准字符"4"但实测有效，见文件头注释
        COVERS_TENANT_IDS: coversTenantIds
    };
}

// 测试环境集团后台（收集 3001~3008 数据；3008 为 2026-12-29 新增商户）
export const GROUP_ADMIN_TEST = buildGroupAdmin(
    'GROUP_ADMIN_TEST',
    "测试环境集团后台",
    [3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008]
);

// 预发布(UAT)环境集团后台（收集 3101 数据）
export const GROUP_ADMIN_UAT = buildGroupAdmin(
    'GROUP_ADMIN_UAT',
    "预发布环境集团后台",
    [3101]
);

// 测试环境集团后台的"第二客服"账号(carey_jt_000)，2026-11-07 新增：工单套件原来
// 用租户自己的 WorkOrderRole(如 carey3004_001)模拟双客服，但该账号在后台不存在；
// 现在操作主要在集团商户进行，改用集团后台的第二个账号。这组凭据原本是给"提现自动
// 审核"功能的 WITHDRAW_SUPERVISOR 角色用的，复用它的用户名/密码/谷歌密钥，BASE_URL
// 和覆盖的租户范围与 GROUP_ADMIN_TEST 共用（同一个集团后台，只是换个账号登录）。
export const GROUP_ADMIN_TEST_KEFU_B = {
    NAME: "测试环境集团后台-第二客服(carey_jt_000)",
    BASE_URL: GROUP_ADMIN_TEST.BASE_URL,
    ADMIN_USERNAME: getEnvValue('GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_USERNAME'),
    ADMIN_PASSWORD: getEnvValue('GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_PASSWORD'),
    GOOGLE_SECRET: getEnvValue('GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR_GOOGLE_SECRET'),
    COVERS_TENANT_IDS: GROUP_ADMIN_TEST.COVERS_TENANT_IDS
};

/**
 * 2026-11-11 新增：提现自动审核的"主管→组长→组员"三级角色，统一构造方式。
 * 组长固定复用所属 GROUP_ADMIN_* 本身的 ADMIN_*（.env.example 注释里写明的约定，
 * 不单独定义字段）；主管/组员1/组员2 各自有独立的 .env 字段。
 * BASE_URL、COVERS_TENANT_IDS 跟所属集团后台一致（同一个集团后台，换账号登录）。
 * @param {object} group - 所属的 GROUP_ADMIN_TEST 或 GROUP_ADMIN_UAT
 * @param {string} prefix - 如 'GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR'
 * @param {string} roleLabel - 角色说明，用于 NAME 展示
 */
function buildWithdrawRole(group, prefix, roleLabel) {
    return {
        NAME: `${group.NAME}-${roleLabel}`,
        BASE_URL: group.BASE_URL,
        ADMIN_USERNAME: getEnvValue(`${prefix}_USERNAME`),
        ADMIN_PASSWORD: getEnvValue(`${prefix}_PASSWORD`),
        GOOGLE_SECRET: getEnvValue(`${prefix}_GOOGLE_SECRET`),
        COVERS_TENANT_IDS: group.COVERS_TENANT_IDS
    };
}

// 测试环境：主管(carey_jt_000，同 GROUP_ADMIN_TEST_KEFU_B，这里换个规范命名重新导出同一组凭据)
export const GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR = GROUP_ADMIN_TEST_KEFU_B;
// 测试环境：组员1(carey_jt_002)、组员2(carey_jt_001)
export const GROUP_ADMIN_TEST_WITHDRAW_MEMBER1 = buildWithdrawRole(GROUP_ADMIN_TEST, 'GROUP_ADMIN_TEST_WITHDRAW_MEMBER1', '组员1(carey_jt_002)');
export const GROUP_ADMIN_TEST_WITHDRAW_MEMBER2 = buildWithdrawRole(GROUP_ADMIN_TEST, 'GROUP_ADMIN_TEST_WITHDRAW_MEMBER2', '组员2(carey_jt_001)');

// 预发布(UAT)环境：主管(carey)、组员1(carey_uat_admin_004)、组员2(carey_uat_jt_admin)
// （组长是 GROUP_ADMIN_UAT.ADMIN_USERNAME = carey_uat_admin_001，不单独定义）
export const GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR = buildWithdrawRole(GROUP_ADMIN_UAT, 'GROUP_ADMIN_UAT_WITHDRAW_SUPERVISOR', '主管');
export const GROUP_ADMIN_UAT_WITHDRAW_MEMBER1 = buildWithdrawRole(GROUP_ADMIN_UAT, 'GROUP_ADMIN_UAT_WITHDRAW_MEMBER1', '组员1(carey_uat_admin_004)');
export const GROUP_ADMIN_UAT_WITHDRAW_MEMBER2 = buildWithdrawRole(GROUP_ADMIN_UAT, 'GROUP_ADMIN_UAT_WITHDRAW_MEMBER2', '组员2(carey_uat_jt_admin)');

// 全部集团后台列表，供需要遍历"所有集团后台"的场景使用
export const GROUP_ADMIN_LIST = [GROUP_ADMIN_TEST, GROUP_ADMIN_UAT];

/**
 * 根据租户ID找到负责汇总它数据的集团后台配置。
 * 注意：返回值代表"这个租户归属于哪个集团实例"（BASE_URL/COVERS_TENANT_IDS 这类
 * 实例级信息），不代表"应该用哪个账号登录"——后者请用 getGroupLoginAccountByTenantId()。
 * blacklistDeviceCommon.js 的 setupAdminAndEnv() 依赖本函数返回 GROUP_ADMIN_TEST/
 * GROUP_ADMIN_UAT 这两个具体对象本身做 `group === GROUP_ADMIN_TEST` 全等比较，
 * 不能改变这里的返回语义，否则会破坏那段现有判断。
 * @param {string|number} tenantId
 * @returns {object|null} 对应的 GROUP_ADMIN_* 配置对象，找不到归属时返回 null
 */
export function getGroupAdminByTenantId(tenantId) {
    const id = Number(tenantId);
    return GROUP_ADMIN_LIST.find(g => g.COVERS_TENANT_IDS.includes(id)) || null;
}

/**
 * 根据租户ID找到"真正应该用来登录集团后台的账号"。
 *
 * 2026-12-23 新增背景：测试环境集团后台的顶级账号 GROUP_ADMIN_TEST(carey_jd_11_12)
 * 实测对多个业务模块（Champion/Inmail/ActivityInformation，三个都验证过）均返回
 * `{"code":14,"msgCode":2,"msg":"No operation permission"}`——不是 tenant/domain
 * 不匹配，是这个账号本身权限不够。同一个集团后台用 carey_jt_000(GROUP_ADMIN_TEST_KEFU_B)
 * 登录，三个模块全部 msgCode=0 成功。用户据此明确决策：集团后台（测试环境）统一
 * 用 carey_jt_000 登录，不用默认的 carey_jd_11_12（用户原话："这个是系统管理员
 * 基本都会有权限的"）。
 *
 * blacklistDeviceCommon.js 的 setupAdminAndEnv() 此前已经用手写的
 * `if (group === GROUP_ADMIN_TEST) adminToken = groupAdminLogin(GROUP_ADMIN_TEST_KEFU_B)`
 * 局部绕开过同一个问题——这个函数把那个判断提升成全局统一的账号选择逻辑，这样
 * getGroupToken()/resolveQueryRoute() 等所有走"集团优先"路径的调用点都能统一受益，
 * 不用每个调用点各自重复一遍同样的 workaround。
 *
 * UAT(GROUP_ADMIN_UAT)部分未经验证，这次不在用户决策范围内，暂时原样返回，不额外
 * 切换账号——如果以后验证出 UAT 顶级账号也有同样权限问题，再比照这里补一个分支。
 *
 * @param {string|number} tenantId
 * @returns {object|null} 应该用来登录的账号配置对象；tenantId 不属于任何已配置集团
 *   实例时返回 null（调用方应降级到商户自己登录）。
 */
export function getGroupLoginAccountByTenantId(tenantId) {
    const group = getGroupAdminByTenantId(tenantId);
    if (!group) return null;
    if (group === GROUP_ADMIN_TEST) return GROUP_ADMIN_TEST_KEFU_B;
    return group;
}
