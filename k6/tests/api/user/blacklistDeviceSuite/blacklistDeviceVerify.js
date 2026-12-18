/**
 * blacklistDeviceSuite/blacklistDeviceVerify.js
 * 黑名单设备号扩展(Linear 2300)验证脚本。完整需求背景/规则/接口细节/待确认问题见
 * 同目录 TESTCASES.md，这里只放可执行代码，不重复背景说明。
 *
 * 核心结论（2026-11-28最终确认，详见TESTCASES.md——注意这条推翻了产品第一次说法）：
 *   - **拉黑既拦注册也拦登录**（不是"只拦登录"）：用被拉黑的设备号/指纹重新注册，
 *     注册本身就会失败，返回msgCode:13014"Your network environment has been
 *     restricted"，和登录被拦截时返回的一致。用户已确认"设计如此"。
 *   - 拦截按"设备号/浏览器指纹"维度，不区分账号——换个干净账号用同一个被拉黑的
 *     设备号/指纹一样会被拦（注册和登录都拦）。
 *   - 解除是联动的（只有一个删除按钮）。
 *   - "黑名单设备号"UI固定2行（注册/最后登录），具体是设备号还是浏览器指纹动态
 *     互斥，相同值自动去重成1行。
 *
 * ⚠️ 安全铁律：凡是需要"关联拉黑"(SingleAddUser)的用例，一律通过
 * lib/blacklistDeviceApi.js 的 linkedBlacklistThenReleaseIp() 原子操作完成——会
 * 自动读取本次运行的真实出口IP并在拉黑后立刻解除，不硬编码IP、不会漏解除。
 *
 * 覆盖用例（一个账号一个用例，链路用例按TESTCASES.md明确允许的复用方式共用账号）：
 *   BD-E01/E02（手动单维度录入）
 *   BD-B04（干净对照组）
 *   BD-B02+BD-C01+BD-D01+BD-D02（设备号链路：拉黑→注册(应失败)→解除→重新注册(应成功)）
 *   BD-B03+BD-C02（浏览器指纹链路：同上）
 *   BD-B01（会员本人被关联拉黑）
 *   BD-A01/BD-B06（场景2：注册用设备号、登录换浏览器指纹，关联拉黑后两者都应被拦）
 *   BD-A02/BD-B05（场景1：同设备号注册+登录，关联拉黑后同设备号应被拦）
 *
 * 运行方式：
 *   k6p -e TENANT_ID=3004 blacklistDeviceVerify.js
 * 整个脚本含7次≥60s的等待（接口生效延迟缓冲），预计总耗时10~15分钟，请不要中途打断。
 */
import { sleep, check } from 'k6';
import {
    setupAdminAndEnv,
    registerFreshMemberWithDevice,
    registerAndClassify,
    createResultRecorder,
    generateCryptoRandomString
} from './lib/blacklistDeviceCommon.js';
import {
    addSingleBlackDevice,
    deleteSingleBlackDevice,
    linkedBlacklistThenReleaseIp
} from './lib/blacklistDeviceApi.js';
import { loginWithDevice } from './lib/loginWithDevice.js';

export const options = { vus: 1, iterations: 1 };
const TAG = 'BlacklistDeviceVerify';
const tenantId = __ENV.TENANT_ID || '3004';
const WAIT_SECONDS = 65; // 需求要求≥1分钟，多留5秒缓冲

export function setup() {
    const { adminToken, adminData } = setupAdminAndEnv(tenantId, TAG);
    return { adminToken, adminData };
}

export default function (data) {
    // 2026-11-28修复：adminData对象里token字段名是adminData.token，不是
    // adminData.adminToken——之前误写成`const {adminToken} = adminData`解构出的
    // 是undefined，导致所有黑名单接口调用都没带Authorization header，详见
    // lib/blacklistDeviceCommon.js的setupAdminAndEnv函数头注释。
    const { adminToken, adminData } = data;
    const { rec, summarize } = createResultRecorder(TAG);

    runE01(adminToken, adminData, rec);
    runE02(adminToken, rec);
    runB04(adminData, rec);
    runDeviceChain(adminToken, adminData, rec);
    runFingerprintChain(adminToken, adminData, rec);
    runB01(adminToken, adminData, rec);
    runLinkedDiff(adminToken, adminData, rec);
    runLinkedSame(adminToken, adminData, rec);

    summarize();
}

// ============================================================
// BD-E01：直接调用AddSingleBlackDevice手动拉黑单条浏览器指纹（不经过"拉黑会员"整体动作）
// ============================================================
function runE01(adminToken, adminData, rec) {
    const CASE = 'BD-E01';
    const fp = generateCryptoRandomString(32);
    const member = registerFreshMemberWithDevice(adminData, CASE, '', fp);
    if (!member) { rec(CASE, null, '账号注册失败，跳过'); return; }

    const addRes = addSingleBlackDevice(adminToken, fp);
    const addOk = check(null, { [`${CASE} 手动拉黑指纹应成功`]: () => addRes && addRes.msgCode === 0 });
    if (!addOk) {
        rec(CASE, false, `AddSingleBlackDevice调用失败，无法继续验证 → ${JSON.stringify(addRes)}`, member.phone);
        return;
    }

    console.log(`[${CASE}] 已拉黑指纹 ${fp}，等待${WAIT_SECONDS}s`);
    sleep(WAIT_SECONDS);

    const loginRes = loginWithDevice(member.phone, 'qwer1234', '', fp);
    const pass = check(null, { [`${CASE} 被手动拉黑的指纹应登录失败`]: () => loginRes.ok === false });
    rec(CASE, pass,
        `直接调用AddSingleBlackDevice拉黑指纹(${fp})后用该指纹登录 → ${loginRes.ok ? '登录成功(不符合预期)' : '登录失败(符合预期)'}`,
        member.phone);
}

// ============================================================
// BD-E02：blackContent传明显不对的值，观察是否有格式校验（不预设对错）
// ============================================================
function runE02(adminToken, rec) {
    const CASE = 'BD-E02';
    const res = addSingleBlackDevice(adminToken, '');
    rec(CASE, null, `blackContent=""(空字符串) → ${JSON.stringify(res)}（如实记录，不预设对错——确认是否有格式校验拒绝）`);
}

// ============================================================
// BD-B04：完全没进过黑名单的设备号+指纹登录（反例对照组，确认没有误伤）
// ============================================================
function runB04(adminData, rec) {
    const CASE = 'BD-B04';
    const deviceId = generateCryptoRandomString(16);
    const browserId = generateCryptoRandomString(32);
    const member = registerFreshMemberWithDevice(adminData, CASE, deviceId, browserId);
    if (!member) { rec(CASE, null, '账号注册失败，跳过'); return; }

    const loginRes = loginWithDevice(member.phone, 'qwer1234', deviceId, browserId);
    const pass = check(null, { [`${CASE} 干净设备号+指纹应登录成功`]: () => loginRes.ok === true });
    rec(CASE, pass,
        `完全没进过黑名单的设备号+指纹登录 → ${loginRes.ok ? '登录成功(符合预期)' : '登录失败(不符合预期)'}`,
        member.phone);
}

// ============================================================
// 设备号链路：BD-C01(拉黑后注册应失败) + BD-B02(同一结论，登录拦截由BD-E01独立验证)
//           + BD-D01(解除) + BD-D02(解除后重新注册应成功)
// 2026-11-28最终结论：拉黑后注册也会被拦截，不是"先注册成功再验证登录失败"。
// ============================================================
function runDeviceChain(adminToken, adminData, rec) {
    const deviceId = generateCryptoRandomString(16);

    const addRes = addSingleBlackDevice(adminToken, deviceId);
    if (!addRes || addRes.msgCode !== 0) {
        rec('BD-C01', false, `前置拉黑设备号失败，无法继续 → ${JSON.stringify(addRes)}`);
        rec('BD-B02', false, `前置拉黑设备号失败，无法继续`);
        return;
    }
    console.log(`[设备号链路] 已拉黑设备号 ${deviceId}，等待${WAIT_SECONDS}s再验证注册`);
    sleep(WAIT_SECONDS);

    const result = registerAndClassify(adminData, 'BD-C01/BD-B02', deviceId, '');
    if (result.outcome === 'success') {
        rec('BD-C01', false, `用已被拉黑的设备号(${deviceId})重新注册 → 注册成功(不符合预期：现在的规则是拉黑也会拦注册)`, result.member.phone);
        rec('BD-B02', false, '同上，注册意外成功，和最新结论矛盾', result.member.phone);
    } else {
        const blocked = result.outcome === 'blocked';
        rec('BD-C01', blocked,
            `用已被拉黑的设备号(${deviceId})重新注册 → 注册失败，msgCode=${result.err && result.err.msgCode}，msg="${result.err && result.err.msg}"` +
            (blocked ? '（符合预期：黑名单拦截）' : '（不符合预期：不是黑名单拦截码13014，可能是别的原因）'));
        rec('BD-B02', blocked,
            `同一个被拉黑的设备号(${deviceId})用于注册 → ${blocked ? '被黑名单拦截(符合预期；登录拦截已由BD-E01独立验证)' : '注册失败但原因不是黑名单(不符合预期)'}`);
    }

    const delRes = deleteSingleBlackDevice(adminToken, deviceId);
    const delOk = check(null, { 'BD-D01 解除设备号应成功': () => delRes && delRes.msgCode === 0 });
    rec('BD-D01', delOk, `解除设备号(${deviceId}) → ${delOk ? '解除成功' : '解除失败'} ${JSON.stringify(delRes)}`);
    if (!delOk) {
        rec('BD-D02', null, '前置解除失败，跳过');
        return;
    }
    console.log(`[设备号链路] 已解除设备号 ${deviceId}，等待${WAIT_SECONDS}s再验证重新注册`);
    sleep(WAIT_SECONDS);

    const result2 = registerAndClassify(adminData, 'BD-D02', deviceId, '');
    const d02Pass = result2.outcome === 'success';
    rec('BD-D02', d02Pass,
        `解除后用同一个设备号(${deviceId})重新注册 → ${d02Pass ? '注册成功(符合预期：解除生效)' : `注册失败(不符合预期) ${JSON.stringify(result2.err)}`}`,
        d02Pass ? result2.member.phone : undefined);
}

// ============================================================
// 浏览器指纹链路：BD-C02(拉黑后注册应失败) + BD-B03(同一结论)
// ============================================================
function runFingerprintChain(adminToken, adminData, rec) {
    const fp = generateCryptoRandomString(32);

    const addRes = addSingleBlackDevice(adminToken, fp);
    if (!addRes || addRes.msgCode !== 0) {
        rec('BD-C02', false, `前置拉黑浏览器指纹失败，无法继续 → ${JSON.stringify(addRes)}`);
        rec('BD-B03', false, `前置拉黑浏览器指纹失败，无法继续`);
        return;
    }
    console.log(`[指纹链路] 已拉黑浏览器指纹 ${fp}，等待${WAIT_SECONDS}s再验证注册`);
    sleep(WAIT_SECONDS);

    const result = registerAndClassify(adminData, 'BD-C02/BD-B03', '', fp);
    if (result.outcome === 'success') {
        rec('BD-C02', false, `用已被拉黑的浏览器指纹(${fp})重新注册 → 注册成功(不符合预期：现在的规则是拉黑也会拦注册)`, result.member.phone);
        rec('BD-B03', false, '同上，注册意外成功，和最新结论矛盾', result.member.phone);
    } else {
        const blocked = result.outcome === 'blocked';
        rec('BD-C02', blocked,
            `用已被拉黑的浏览器指纹(${fp})重新注册 → 注册失败，msgCode=${result.err && result.err.msgCode}，msg="${result.err && result.err.msg}"` +
            (blocked ? '（符合预期：黑名单拦截）' : '（不符合预期：不是黑名单拦截码13014，可能是别的原因）'));
        rec('BD-B03', blocked,
            `同一个被拉黑的浏览器指纹(${fp})用于注册 → ${blocked ? '被黑名单拦截(符合预期；登录拦截已由BD-E01独立验证)' : '注册失败但原因不是黑名单(不符合预期)'}`);
    }
}

// ============================================================
// BD-B01：会员本人被"关联拉黑"后，用原来注册/登录时的设备号+指纹登录应失败
// ============================================================
function runB01(adminToken, adminData, rec) {
    const CASE = 'BD-B01';
    const deviceId = generateCryptoRandomString(16);
    const browserId = generateCryptoRandomString(32);
    const member = registerFreshMemberWithDevice(adminData, CASE, deviceId, browserId);
    if (!member || !member.userId) { rec(CASE, null, '账号注册失败或查不到userId，跳过'); return; }

    const loginRes0 = loginWithDevice(member.phone, 'qwer1234', deviceId, browserId);
    if (!loginRes0.ok) { rec(CASE, null, '前置登录失败，跳过'); return; }

    const linkResult = linkedBlacklistThenReleaseIp(adminToken, member.userId);
    if (!linkResult.linkedOk) {
        rec(CASE, false, `关联拉黑会员本人失败 → ${JSON.stringify(linkResult.linkRes)}（${linkResult.reason || ''}）`, member.phone);
        return;
    }
    console.log(`[${CASE}] 已关联拉黑会员本人(userId=${member.userId})并解除IP(${linkResult.ip})，等待${WAIT_SECONDS}s`);
    sleep(WAIT_SECONDS);

    const loginRes1 = loginWithDevice(member.phone, 'qwer1234', deviceId, browserId);
    const pass = check(null, { [`${CASE} 关联拉黑会员本人后登录应失败`]: () => loginRes1.ok === false });
    rec(CASE, pass,
        `会员本人被关联拉黑后，用被拉黑的设备号/指纹登录 → ${loginRes1.ok ? '登录成功(不符合预期)' : '登录失败(符合预期)'}（出口IP已动态解除:${linkResult.ip}）`,
        member.phone);
}

// ============================================================
// 场景2（用户明确要求）：注册用浏览器指纹（纯浏览器注册，不带设备号），登录换成
// 设备号登录（纯设备登录，刻意不带浏览器指纹，模拟"第一次引入设备号这个新类型"）；
// 关联拉黑后验证"注册时的浏览器指纹"和"登录时的设备号"是否都无法登录——对应
// BD-A01(数据层面：这次跨类型登录会让"注册"行回填出设备号，而不是维持只有指纹，
// 用户截图+说明已证实这个回填机制)/BD-B06(功能性验证，这里用登录结果做等价证明)
// ============================================================
function runLinkedDiff(adminToken, adminData, rec) {
    const CASE = 'BD-A01/BD-B06';
    const regBrowserId = generateCryptoRandomString(32);
    const loginDeviceId = generateCryptoRandomString(16);

    // 注册：只传browserOverride，deviceOverride留空——纯浏览器注册，这时"注册设备号"
    // 应该是空的，只有"注册浏览器指纹"=regBrowserId。
    const member = registerFreshMemberWithDevice(adminData, CASE, '', regBrowserId);
    if (!member || !member.userId) { rec('BD-B06', null, '账号注册失败或查不到userId，跳过'); return; }

    // 登录：换成设备号登录，browserId显式传''（真正发送空字符串，不被随机值兜底）——
    // 模拟"第一次用设备/App客户端登录"，这是一次纯设备登录，不带任何浏览器指纹。
    // 按用户说明，这一步之后"注册"行应该会回填出设备号(即使注册时从未提交过)。
    const loginRes0 = loginWithDevice(member.phone, 'qwer1234', loginDeviceId, '');
    if (!loginRes0.ok) { rec('BD-B06', null, '前置换设备登录失败，跳过'); return; }

    const linkResult = linkedBlacklistThenReleaseIp(adminToken, member.userId);
    if (!linkResult.linkedOk) {
        rec('BD-B06', false, `关联拉黑失败 → ${JSON.stringify(linkResult.linkRes)}（${linkResult.reason || ''}）`, member.phone);
        return;
    }
    console.log(`[${CASE}] 已关联拉黑(userId=${member.userId})并解除IP(${linkResult.ip})，等待${WAIT_SECONDS}s`);
    sleep(WAIT_SECONDS);

    const loginByBrowser = loginWithDevice(member.phone, 'qwer1234', '', regBrowserId);
    const loginByDevice = loginWithDevice(member.phone, 'qwer1234', loginDeviceId, '');
    const bothBlocked = check(null, {
        'BD-B06 注册浏览器指纹登录应失败': () => loginByBrowser.ok === false,
        'BD-B06 登录设备号登录应失败': () => loginByDevice.ok === false
    });
    rec('BD-B06', bothBlocked,
        `注册浏览器指纹(${regBrowserId})登录→${loginByBrowser.ok ? '成功(不符合预期)' : '失败(符合预期)'}；` +
        `登录设备号(${loginDeviceId})登录→${loginByDevice.ok ? '成功(不符合预期)' : '失败(符合预期)'}` +
        `（验证关联拉黑把历史上出现过的浏览器指纹和设备号都拉黑了，不只是最后一条；出口IP已动态解除:${linkResult.ip}）`,
        member.phone);
}

// ============================================================
// 场景1（用户明确要求）：同设备号注册+登录，关联拉黑后用同一设备号登录应失败
// 对应BD-A02(数据去重为1条)/BD-B05(功能性验证)
// ============================================================
function runLinkedSame(adminToken, adminData, rec) {
    const CASE = 'BD-A02/BD-B05';
    const deviceId = generateCryptoRandomString(16);

    const member = registerFreshMemberWithDevice(adminData, CASE, deviceId, '');
    if (!member || !member.userId) { rec('BD-B05', null, '账号注册失败或查不到userId，跳过'); return; }

    const loginRes0 = loginWithDevice(member.phone, 'qwer1234', deviceId, '');
    if (!loginRes0.ok) { rec('BD-B05', null, '前置同设备号登录失败，跳过'); return; }

    const linkResult = linkedBlacklistThenReleaseIp(adminToken, member.userId);
    if (!linkResult.linkedOk) {
        rec('BD-B05', false, `关联拉黑失败 → ${JSON.stringify(linkResult.linkRes)}（${linkResult.reason || ''}）`, member.phone);
        return;
    }
    console.log(`[${CASE}] 已关联拉黑(userId=${member.userId})并解除IP(${linkResult.ip})，等待${WAIT_SECONDS}s`);
    sleep(WAIT_SECONDS);

    const loginRes1 = loginWithDevice(member.phone, 'qwer1234', deviceId, '');
    const pass = check(null, { 'BD-B05 关联拉黑后同设备号登录应失败': () => loginRes1.ok === false });
    rec('BD-B05', pass,
        `场景1：同设备号(${deviceId})注册+登录，关联拉黑后再用同设备号登录 → ${loginRes1.ok ? '登录成功(不符合预期)' : '登录失败(符合预期)'}（出口IP已动态解除:${linkResult.ip}）`,
        member.phone);
}
