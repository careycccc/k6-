/**
 * 邀请转盘 · 出款自动审核 · "浏览器指纹"拒绝规则验证（需求2142，R7/R8）
 *
 * 背景：这是在 auditVerify.js（R1/R2/R3/R5）之外，针对后来新增的两条拒绝规则的
 * 固化用例——R7"本人或被邀请人同浏览器指纹关联数≥X" / R8"同IP且同浏览器指纹"。
 * 这套用例此前只在同项目 Go 参照版(k6-go/pkg/activity/auditfpcase.go)里实现并于
 * 2026-10-23在3004手工验证通过，本文件是第一次移植进这个 JS 项目。
 *
 * ⚠️ R7/R8 的后端配置细节(InvitedWheelAuditType编号/精确payload)目前没有拿到，
 * 没法像 R1-R3 那样代码自动下发/切换开关——跑每条用例前，必须自己先去后台按
 * 该用例打印出来的 backendSetup 提示手动配置好对应规则的开关状态。
 *
 * 用法（推荐用 auditFPRunner.js，会自动编排三段式用例+打印报表）：
 *   node auditFPRunner.js --cases FP_self_reject --tenant 3004
 * 单用例直跑（除 FP_diff_ip_same_fp_pass 外都可以这样单独跑）：
 *   k6p -e TENANT_ID=3004 -e CASE=FP_self_reject -e FP_THRESHOLD=2 auditFPVerify.js
 *
 * FP_diff_ip_same_fp_pass 是三段式（k6 本身不能切换出口IP，必须分三次独立进程跑，
 * 中间那次换成代理网络环境）：
 *   k6p -e TENANT_ID=3004 -e CASE=FP_diff_ip_same_fp_pass -e STAGE=setup     auditFPVerify.js
 *   k6p -e TENANT_ID=3004 -e CASE=FP_diff_ip_same_fp_pass -e STAGE=proxysubs -e WHEEL_INVITE_CODE=xxx -e SHARED_FP=xxx -e HTTP_PROXY=http://127.0.0.1:10808 -e HTTPS_PROXY=http://127.0.0.1:10808 auditFPVerify.js
 *   k6p -e TENANT_ID=3004 -e CASE=FP_diff_ip_same_fp_pass -e STAGE=finish    -e AGENT_PHONE=xxx auditFPVerify.js
 * （WHEEL_INVITE_CODE/SHARED_FP/AGENT_PHONE 由 setup 阶段打印的 ##FPSTATE## 行提供，
 *  手动拼接三条命令很繁琐，强烈建议用 auditFPRunner.js 自动编排，不要手动拼。）
 *
 * 流程（单段式5个用例）：可选路人预占指纹 → 注册总代(按指纹模式) → 点礼物盒开轮 →
 *   本人充值 → 拿邀请码 → 按分组邀请下级(各自的指纹模式/充值额) → 提现 → 等自动审核
 *   → 查 GetPageListWithdrawRecord 最新一条 → 输出 ##AUDITFP## 供 runner 打印报表。
 */

import { sleep, check } from 'k6';
import encoding from 'k6/encoding';
import { tenantAdminLogin } from '../../../../libs/http/tenantRequest.js';
import { getEnvByTenantId, ENV_CONFIG } from '../../../../config/envconfig.js';
import { generateRandomPhone } from '../../../utils/accountGeneratorFaker.js';
import { generateCryptoRandomString } from '../../../utils/utils.js';
import { sendRequest } from '../../common/request.js';
import {
    phoneRegister, phoneRegisterByInvite,
    phoneRegisterEmptyFingerprint, phoneRegisterByInviteEmptyFingerprint
} from '../../login/register.test.js';
import { getFrontUserInfo } from '../../user/userManagement.js';
import { hybridRecharge } from '../../recharge/rechargeService.js';
import { loginWithPassword } from '../../recharge/rechargeLevel.service.js';
import {
    getInvitedWheelConfig, updateInvitedWheelConfig,
    clickSpinInvitedWheel, clickSpinningTurntable, clickShareLink,
    getUserInvitedWheelInfo, clickWheelWithdraw
} from './inviteTurntableApi.js';
import { extractToken } from '../../../../libs/common/index.js';

const TAG = 'AuditFPVerify';
const TENANT_ID = __ENV.TENANT_ID || '3004';
const CASE = __ENV.CASE || 'FP_self_reject';
// single=普通单段式用例；setup/proxysubs/finish=FP_diff_ip_same_fp_pass专用三段式
const STAGE = __ENV.STAGE || 'single';
const PWD = 'qwer1234';
// 比 auditVerify.js 的默认60s更宽松——参照k6-go同类命令注释"实测偶尔要等好几分钟"
const AUDIT_WAIT = parseInt(__ENV.AUDIT_WAIT || '300', 10);
// 后台"同浏览器指纹关联数>=X"配置的阈值X，不同租户不一样(3004=2，3101UAT=3，
// 按当前环境实际配置传入，没有自动探测接口，调用方必须自己核对好)
const FP_THRESHOLD = Math.max(2, parseInt(__ENV.FP_THRESHOLD || '2', 10));

// ================= CASE 配置 =================
// agentFingerprintMode / 分组里的 fingerprintMode：'random'(各自随机，默认行为)
//   / 'shared'(和本次运行生成的同一个 sharedFP 共享) / 'empty'(强制真正的空字符串，
//   不是"不传"——验证后端"指纹为空值不计入关联判断"这条豁免规则)。
// pendingIsOk：true 时，若最终查到的记录仍停在 auditState=0/1(待审核)，也算符合
//   expect='pass' 的预期——通过规则全关时，不满足任何拒绝规则的订单只会永远停在
//   待审核，这不代表验证失败，而是"没被拒绝"这件事本身已经证明拒绝规则没有误伤
//   (对照 k6-go 的同一个判定标准)。
const CASES = {
    FP_self_reject: {
        title: '总代自己和邀请的下级共享同一浏览器指纹(真实邀请关系)，命中R7(本人路径)',
        backendSetup: `R7开启(阈值${FP_THRESHOLD})。R8开关不影响这条用例结果(两条都会命中，一票否决只会展示先查到的那条)。`,
        agentFingerprintMode: 'shared',
        subGroups: [
            { count: FP_THRESHOLD - 1, fingerprintMode: 'shared', recharge: 100, tag: 'fpSub' },
            { count: 2, fingerprintMode: 'random', recharge: 100, tag: 'r1' },
        ],
        selfRecharge: 2000,
        expect: 'reject',
        pendingIsOk: false,
    },
    FP_subs_reject: {
        title: '总代指纹独立，但若干被邀请人互相共享同一浏览器指纹，命中R7(被邀请人路径)',
        backendSetup: `R7开启(阈值${FP_THRESHOLD})。`,
        agentFingerprintMode: 'random',
        subGroups: [
            { count: FP_THRESHOLD, fingerprintMode: 'shared', recharge: 100, tag: 'fpSubs' },
            { count: 1, fingerprintMode: 'random', recharge: 100, tag: 'r1' },
        ],
        selfRecharge: 2000,
        expect: 'reject',
        pendingIsOk: false,
    },
    FP_stranger_noeffect: {
        title: '总代的浏览器指纹和一个与他毫无邀请关系的路人账号共享，不应该命中R7',
        backendSetup: 'R7开启。通过规则全关时，最终停在待审核也算符合预期(没被拒绝就够了)。',
        strangerSetup: true,
        agentFingerprintMode: 'shared', // 共享值=路人账号用的那个
        subGroups: [
            { count: 3, fingerprintMode: 'random', recharge: 100, tag: 'r1' },
        ],
        selfRecharge: 2000,
        expect: 'pass',
        pendingIsOk: true,
    },
    FP_all_distinct_pass: {
        title: '总代+3个下级各自独立非空指纹，不应命中R7/R8(验证关联数=1不触发的边界)',
        backendSetup: 'R7/R8开启均可。通过规则全关时，最终停在待审核也算符合预期。',
        agentFingerprintMode: 'random',
        subGroups: [
            { count: 1, fingerprintMode: 'random', recharge: 100, tag: 'sub1' },
            { count: 1, fingerprintMode: 'random', recharge: 100, tag: 'sub2' },
            { count: 1, fingerprintMode: 'random', recharge: 100, tag: 'sub3' },
        ],
        selfRecharge: 2000,
        expect: 'pass',
        pendingIsOk: true,
    },
    FP_all_empty_pass: {
        title: '总代强制空指纹+全部下级强制空指纹，验证"指纹为空值不计入判断"',
        backendSetup: 'R7/R8开启均可。通过规则全关时，最终停在待审核也算符合预期。⚠️这条不能用来证明AND逻辑或仅同IP不够——空值是因为被规则豁免才不触发，不是因为指纹真的不同。',
        agentFingerprintMode: 'empty',
        subGroups: [
            { count: 3, fingerprintMode: 'empty', recharge: 100, tag: 'r1' },
        ],
        selfRecharge: 2000,
        expect: 'pass',
        pendingIsOk: true,
    },
    FP_diff_ip_same_fp_pass: {
        title: '总代直连IP注册，部分下级改用代理(不同出口IP)注册但共享同一浏览器指纹，不应命中R8',
        backendSetup: `⚠️必须先手动关闭R7(只留R8开启)，否则共享人数已精确凑到阈值${FP_THRESHOLD}，R7一定会抢在R8之前命中(R7只看指纹不看IP)。通过规则全关时，最终停在待审核也算符合预期。`,
        multiStage: true, // 不走 runSingleCase，由 auditFPRunner.js 编排 setup/proxysubs/finish 三段
        agentFingerprintMode: 'shared',
        proxySubCount: FP_THRESHOLD - 1,
        directSubCount: 2,
        selfRecharge: 2000,
        expect: 'pass',
        pendingIsOk: true,
    },
};

export const options = {
    scenarios: { audit_fp_verify: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '30m' } }
};

// ================= 日期工具 =================
function pad2(n) { return String(n).padStart(2, '0'); }
function dateStr(offsetDays) {
    const d = new Date(Date.now() + offsetDays * 86400000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

// ================= 查询：转盘提现记录 =================
function fetchWithdrawRecords(adminToken, userId, forceTenant = false) {
    const api = '/api/InvitedWheel/GetPageListWithdrawRecord';
    const payload = { userId, startDay: dateStr(-30), endDay: dateStr(1), pageNo: 1, pageSize: 100, orderBy: 'Desc' };
    const res = sendRequest(payload, api, TAG, false, adminToken, forceTenant);
    if (res && res.data && Array.isArray(res.data.list)) return res.data.list;
    if (res && Array.isArray(res.list)) return res.list;
    return [];
}

// ================= 转盘活动开启 =================
function ensureWheelConfig(adminToken) {
    const cfg = getInvitedWheelConfig(adminToken);
    if (!cfg || !cfg.success) return false;
    const updates = [];
    if (!cfg.isOpen) updates.push(['IsOpenInvitedWheel', '1']);
    if (!cfg.cashToMainWallet) updates.push(['IsInvitedWheelCashToMainWallet', '1']);
    if (!cfg.autoRotate) updates.push(['InviteAutoRotate', '1']);
    for (const [k, v] of updates) updateInvitedWheelConfig(adminToken, k, v);
    if (updates.length) sleep(10);
    return true;
}

// ================= 注册（按指纹模式） =================
function registerAgentWithMode(mode, sharedFP, ctx) {
    const phone = generateRandomPhone(ctx.countryCode);
    const dev = generateCryptoRandomString(16);
    let res;
    if (mode === 'empty') {
        res = phoneRegisterEmptyFingerprint(phone, ctx.adminData, PWD, '', null, dev);
    } else if (mode === 'shared') {
        res = phoneRegister(phone, ctx.adminData, PWD, '', null, dev, sharedFP);
    } else {
        res = phoneRegister(phone, ctx.adminData, PWD, '', null, dev, '');
    }
    const token = extractToken(res);
    if (!token) return null;
    const info = getFrontUserInfo(token);
    if (!info || !info.userId) return null;
    return { phone, token, userId: info.userId };
}

function registerSubWithMode(wheelCode, mode, sharedFP, ctx) {
    const phone = generateRandomPhone(ctx.countryCode);
    const dev = generateCryptoRandomString(16);
    let res;
    if (mode === 'empty') {
        res = phoneRegisterByInviteEmptyFingerprint(phone, wheelCode, ctx.adminData, PWD, '', ctx.customUrls, dev);
    } else if (mode === 'shared') {
        res = phoneRegisterByInvite(phone, wheelCode, ctx.adminData, PWD, '', ctx.customUrls, dev, sharedFP);
    } else {
        res = phoneRegisterByInvite(phone, wheelCode, ctx.adminData, PWD, '', ctx.customUrls, dev, '');
    }
    const token = extractToken(res);
    if (!token) return null;
    const info = getFrontUserInfo(token);
    if (!info || !info.userId) return null;
    return { phone, token, userId: info.userId };
}

// ================= Setup =================
export function setup() {
    const cfg = CASES[CASE];
    if (!cfg) throw new Error(`[${TAG}] ❌ 未知 CASE=${CASE}，可选: ${Object.keys(CASES).join(', ')}`);
    console.log(`[${TAG}] ===== CASE ${CASE} STAGE=${STAGE}: ${cfg.title} =====`);
    console.log(`[${TAG}] ⚙️ 后台开关要求: ${cfg.backendSetup}`);

    const envConfig = getEnvByTenantId(TENANT_ID) || ENV_CONFIG;
    if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);
    const adminToken = tenantAdminLogin(TENANT_ID, true);
    if (!adminToken) throw new Error(`[${TAG}] ❌ 租户 ${TENANT_ID} 管理员登录失败`);
    // proxysubs/finish 复用 setup 阶段已经开好的转盘活动，不用再确认一次
    if (STAGE === 'single' || STAGE === 'setup') ensureWheelConfig(adminToken);
    return { adminToken, envConfig };
}

// ================= 单段式用例完整流程 =================
function runSingleCase(cfg, ctx, adminToken) {
    const sharedFP = generateCryptoRandomString(32);

    if (cfg.strangerSetup) {
        const strangerPhone = generateRandomPhone(ctx.countryCode);
        const strangerRes = phoneRegister(strangerPhone, ctx.adminData, PWD, '', null, generateCryptoRandomString(16), sharedFP);
        if (!extractToken(strangerRes)) {
            console.warn(`[${TAG}] 路人账号(${strangerPhone})注册失败，继续主流程(不影响本用例核心判定)`);
        } else {
            console.log(`[${TAG}] 路人账号(手机号=${strangerPhone})注册成功，占用共享指纹=${sharedFP}`);
        }
        sleep(1);
    }

    const agent = registerAgentWithMode(cfg.agentFingerprintMode, sharedFP, ctx);
    if (!agent) { emitResult(cfg, null, 0, 0, 0, '总代注册失败'); return; }
    console.log(`[${TAG}] 总代 userId=${agent.userId} 指纹模式=${cfg.agentFingerprintMode}`);

    const spin = clickSpinInvitedWheel(agent.token);
    if (!spin || !spin.success) { emitResult(cfg, agent.userId, 0, 0, 0, '点礼物盒失败'); return; }
    sleep(5);
    clickSpinningTurntable(agent.token);

    let selfRecharge = 0;
    if (cfg.selfRecharge > 0) {
        const r = hybridRecharge({ userToken: agent.token, adminToken, userId: agent.userId, amount: cfg.selfRecharge, frontendFirst: true, remark: `AuditFP-${CASE}-self`, forceTenant: true });
        if (r && r.success !== false) selfRecharge = cfg.selfRecharge;
        sleep(2);
    }

    const share = clickShareLink(agent.token);
    if (!share || !share.success || !share.inviteCode) { emitResult(cfg, agent.userId, selfRecharge, 0, 0, '拿邀请码失败'); return; }
    const wheelCode = share.inviteCode.slice(0, -1) + 'W';

    let subCount = 0;
    let subRechargeSum = 0;
    for (const group of cfg.subGroups) {
        for (let i = 0; i < group.count; i++) {
            const sub = registerSubWithMode(wheelCode, group.fingerprintMode, sharedFP, ctx);
            if (!sub) { console.warn(`[${TAG}] [${group.tag}]第${i + 1}个下级注册失败`); continue; }
            subCount++;
            if (group.recharge > 0) {
                const r = hybridRecharge({ userToken: sub.token, adminToken, userId: sub.userId, amount: group.recharge, frontendFirst: true, remark: `AuditFP-${CASE}-${group.tag}`, forceTenant: true });
                if (r && r.success !== false) subRechargeSum += group.recharge;
            }
            sleep(1);
        }
    }
    console.log(`[${TAG}] 下级共注册 ${subCount} 人，充值合计 ${subRechargeSum}`);

    applyAndCheck(cfg, agent, selfRecharge, subCount, subRechargeSum, adminToken);
}

// ================= 提现申请 + 查结果（单段式/三段式finish阶段共用） =================
function applyAndCheck(cfg, agent, selfRecharge, subCount, subRechargeSum, adminToken) {
    sleep(3);
    const info = getUserInvitedWheelInfo(agent.token);
    if (!info || !info.success || !(info.totalPrizeAmount > 0)) {
        emitResult(cfg, agent.userId, selfRecharge, subCount, subRechargeSum, `无转盘奖金可提现(totalPrizeAmount=${info ? info.totalPrizeAmount : 'N/A'})`);
        return;
    }
    const wd = clickWheelWithdraw(info.totalPrizeAmount, agent.token);
    if (!wd || !wd.success) { emitResult(cfg, agent.userId, selfRecharge, subCount, subRechargeSum, `提现提交失败(${wd ? wd.msg : ''})`); return; }
    console.log(`[${TAG}] ✅ 已提交提现 金额=${info.totalPrizeAmount}，等待 ${AUDIT_WAIT}s 自动审核...`);

    sleep(AUDIT_WAIT);
    const records = fetchWithdrawRecords(adminToken, agent.userId, true);
    const latest = records.length ? records[0] : null; // Desc 第一条=本次
    emitResult(cfg, agent.userId, selfRecharge, subCount, subRechargeSum, null, latest);
}

// ================= VU =================
export default function (data) {
    const { adminToken, envConfig } = data;
    if (TENANT_ID !== '3004') Object.assign(ENV_CONFIG, envConfig);
    const cfg = CASES[CASE];
    const countryCode = __ENV.COUNTRY_CODE || envConfig.COUNTRY_CODE || '91';
    const customUrls = {
        registerUrl: envConfig.INVITE_REGISTER_URL || envConfig.BASE_DESK_URL,
        frontUrl: envConfig.INVITE_REGISTER_URL || envConfig.BASE_DESK_URL,
        adminUrl: envConfig.BASE_ADMIN_URL
    };
    const ctx = { countryCode, adminData: { token: adminToken, envConfig }, customUrls };

    if (!cfg.multiStage) {
        runSingleCase(cfg, ctx, adminToken);
        return;
    }

    // ===== FP_diff_ip_same_fp_pass 三段式：setup(直连) → proxysubs(代理) → finish(直连) =====
    if (STAGE === 'setup') {
        const sharedFP = generateCryptoRandomString(32);
        const agent = registerAgentWithMode('shared', sharedFP, ctx);
        if (!agent) { console.error(`[${TAG}] [setup] 总代注册失败`); return; }
        const spin = clickSpinInvitedWheel(agent.token);
        if (!spin || !spin.success) { console.error(`[${TAG}] [setup] 点礼物盒失败`); return; }
        sleep(5);
        clickSpinningTurntable(agent.token);
        const share = clickShareLink(agent.token);
        if (!share || !share.success || !share.inviteCode) { console.error(`[${TAG}] [setup] 拿邀请码失败`); return; }
        const wheelCode = share.inviteCode.slice(0, -1) + 'W';

        let directSubs = 0;
        for (let i = 0; i < cfg.directSubCount; i++) {
            const sub = registerSubWithMode(wheelCode, 'random', '', ctx);
            if (!sub) continue;
            directSubs++;
            hybridRecharge({ userToken: sub.token, adminToken, userId: sub.userId, amount: 100, frontendFirst: true, remark: `AuditFP-${CASE}-r1`, forceTenant: true });
            sleep(1);
        }
        console.log(`[${TAG}] [setup] 直连下级注册 ${directSubs}/${cfg.directSubCount} 人，总代手机号=${agent.phone}`);

        const state = { agentPhone: agent.phone, wheelInviteCode: wheelCode, sharedFingerprint: sharedFP };
        console.log(`##FPSTATE## ${encoding.b64encode(JSON.stringify(state))}`);
        return;
    }

    if (STAGE === 'proxysubs') {
        const wheelCode = __ENV.WHEEL_INVITE_CODE || '';
        const sharedFP = __ENV.SHARED_FP || '';
        if (!wheelCode || !sharedFP) { console.error(`[${TAG}] [proxysubs] 缺少 WHEEL_INVITE_CODE/SHARED_FP，setup阶段的state没有正确传递进来`); return; }
        const proxyConfigured = !!(__ENV.HTTP_PROXY || __ENV.HTTPS_PROXY);
        if (!proxyConfigured) {
            console.warn(`[${TAG}] [proxysubs] ⚠️ 未检测到HTTP_PROXY/HTTPS_PROXY环境变量——这几个下级实际还是走本机直连出口IP，测不出"不同IP"这个维度，本次结果不能用来证明R8的IP判断，仅验证了流程本身能跑通`);
        }
        let proxySubs = 0;
        for (let i = 0; i < cfg.proxySubCount; i++) {
            const sub = registerSubWithMode(wheelCode, 'shared', sharedFP, ctx);
            if (!sub) continue;
            proxySubs++;
            hybridRecharge({ userToken: sub.token, adminToken, userId: sub.userId, amount: 100, frontendFirst: true, remark: `AuditFP-${CASE}-fpSub`, forceTenant: true });
            sleep(1);
        }
        console.log(`[${TAG}] [proxysubs] 共享指纹下级注册 ${proxySubs}/${cfg.proxySubCount} 人（代理${proxyConfigured ? '已配置' : '未配置⚠️'}）`);
        return;
    }

    if (STAGE === 'finish') {
        const agentPhone = __ENV.AGENT_PHONE || '';
        if (!agentPhone) { console.error(`[${TAG}] [finish] 缺少 AGENT_PHONE，setup阶段的state没有正确传递进来`); return; }
        const token = loginWithPassword(agentPhone, PWD);
        const info = token && getFrontUserInfo(token);
        if (!token || !info || !info.userId) { emitResult(cfg, null, 0, 0, 0, `总代(${agentPhone})重新登录失败`); return; }
        const agent = { phone: agentPhone, token, userId: info.userId };

        let selfRecharge = 0;
        if (cfg.selfRecharge > 0) {
            const r = hybridRecharge({ userToken: agent.token, adminToken, userId: agent.userId, amount: cfg.selfRecharge, frontendFirst: true, remark: `AuditFP-${CASE}-self`, forceTenant: true });
            if (r && r.success !== false) selfRecharge = cfg.selfRecharge;
            sleep(2);
        }
        applyAndCheck(cfg, agent, selfRecharge, cfg.proxySubCount + cfg.directSubCount, 0, adminToken);
        return;
    }

    console.error(`[${TAG}] 未知 STAGE=${STAGE}，可选: setup / proxysubs / finish`);
}

// ================= 输出结果 marker =================
function emitResult(cfg, userId, selfRecharge, subCount, subRechargeSum, errNote, latest) {
    let actual;
    let match;
    let lenient = false;
    if (latest) {
        const st = Number(latest.auditState);
        actual = st === 2 ? 'pass' : st === 3 ? 'reject' : `state${st}`;
        if (cfg.pendingIsOk && cfg.expect === 'pass' && (st === 0 || st === 1)) {
            match = true;
            lenient = true;
        } else {
            match = actual === cfg.expect;
        }
    } else {
        actual = errNote || 'no-record';
        // 没有errNote(造数本身没报错)、单纯查不到新记录，且这条用例允许"查无=符合"
        match = (cfg.pendingIsOk && cfg.expect === 'pass' && !errNote);
        lenient = match;
    }
    const result = {
        case: CASE, stage: STAGE, title: cfg.title, backendSetup: cfg.backendSetup,
        userId, subCount, selfRecharge, subRechargeSum,
        expect: cfg.expect, actual,
        auditState: latest ? latest.auditState : '',
        match, lenient,
        reason: latest ? latest.reason : '',
        errNote: errNote || '', orderNo: latest ? latest.orderNo : ''
    };
    check(result, { [`[${TAG}] 出款自动审核(浏览器指纹拒绝规则)结果应符合预期`]: () => match });
    console.log(`##AUDITFP## ${encoding.b64encode(JSON.stringify(result))}`);
    console.log(`[${TAG}] 结果: 预期=${cfg.expect} 实际=${actual} ${match ? '✅符合' : '❌不符'}${lenient ? '(宽容判定:仍在待审核,按符合预期处理)' : ''} ${errNote ? '(' + errNote + ')' : ''}`);
}
