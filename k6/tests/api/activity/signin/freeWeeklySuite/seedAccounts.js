/**
 * freeWeeklySuite Day1：一次性注册好本轮全部测试账号（见 TESTCASES.md 六-6.4）。
 *
 * 2026-12-03更新：3003(id=100019)/3006(id=100017)/3007(id=100018)三个商户的新类型活动
 * 都已经建好并启用，本脚本改为**按运行时传入的 -e TENANT_ID= 只处理该商户自己的角色**
 * （见 accountRoles.js 的 getActiveRolesForTenant，k6单进程只能绑定一个商户，4个商户
 * 要分别跑4次）："新用户准入测试账号"因依赖100019真的被"关闭"后才能建，仍标记deferred，
 * 不在任何一次的处理范围内，等真正执行关闭操作那天再单独建。
 *
 * 账号来源原则（按角色矩阵）：
 *   - source:'new' → 本次真实前台注册一个新账号。
 *   - source:'old' → 复用老账号。2026-12-03改用项目里已有的"老会员捶取"工具
 *     （`groupRechargeWithdrawReport/oldMemberFisher.js`，originally给多天衰减系列用，
 *     这次直接复用，不重新发明）：`fishOldMembers`从商户会员列表(`/api/Users/GetPageList`)
 *     随机抽一个本次还没用过的普通会员，`loginOrResetFished`先用标准密码`qwer1234`尝试
 *     登录，登录不了就后台重置密码(`/api/Users/UpdatePassword`，不需要原密码)再登录——
 *     完全不需要用户手动维护账号池文件。如果商户会员列表里一个能用的都捶不到（商户会员
 *     总数不够，或者本次已经捶完/注册过的账号把候选池占满了），对应角色会**自动降级为
 *     新注册**，并打明确警告日志（不是悄悄顶替——降级过的角色在输出文件里会标
 *     "sourceActual":"new(downgraded)"）。
 *
 * VIP达标：每个角色按targetVipLevel，用真实前台充值（hybridRecharge，frontendFirst）把
 * 终身累计充值做够门槛，不走后台hack（之前踩过"后台AddUserWallet不落库"的坑，这次
 * 直接用已验证过的真实前台充值路径）。
 *
 * **k6的handleSummary拿不到setup/default阶段的业务数据**（跑在独立运行时，这是项目里
 * collectUsers.js已经踩过、记录过的坑），所以不用handleSummary写文件，照抄项目里
 * `groupRechargeWithdrawReport/accountSeedRunner.js`已验证过的现成范式：k6只管打印
 * 带`##ACCT##`标记的JSON行，Node Runner(`seedAllMerchantsRunner.js`)用
 * `libs/common/ndjsonStore.js`的`extractTaggedRecord`提取+落盘到
 * `state/accounts_<tenantId>.ndjson`（NDJSON格式，一行一条记录）。
 *
 * 单独跑一个商户（不经过runner）：
 *   k6 run -e TENANT_ID=3004 seedAccounts.js
 * 这样跑不会自动落盘（没有Node进程去提取##ACCT##标记行），只是打印日志到终端；
 * 真正建账号请用 `node seedAllMerchantsRunner.js`（一次性并行建好全部4个商户）。
 *
 * state/accounts_<tenantId>.ndjson 含真实账号密码，已在 .gitignore 里按路径排除，
 * 不会被提交；不要手动改名绕开这条排除规则。
 */

import { sleep, check } from 'k6';
import { groupAdminLogin } from '../../../../../libs/http/groupRouting.js';
import { GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR } from '../../../../../config/groupAdminConfig.js';
import { registerPhoneAccount } from '../../../../../services/registerService.js';
import { getFrontUserInfo } from '../../../user/userManagement.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { getActiveRolesForTenant } from './accountRoles.js';
import { getVipThresholdMapForTenant, TENANT_ID as DEFAULT_TENANT_ID } from './freeWeeklySigninConfig.js';
import { ensureVipLevel } from './vipProgressHelper.js';
import { fishOldMembers, loginOrResetFished } from '../../../groupRechargeWithdrawReport/oldMemberFisher.js';

/** 当前这一轮要处理的商户——按运行时 -e TENANT_ID= 决定，没传就退回3004（原始默认） */
const CURRENT_TENANT_ID = __ENV.TENANT_ID || DEFAULT_TENANT_ID;

export const options = {
    scenarios: {
        seedAccounts: {
            executor: 'shared-iterations',
            vus: 1,
            iterations: 1,
            maxDuration: '20m' // 10个账号+充值到VIP12级别的全勤账号，预计耗时较长，留足余量
        }
    }
};

/**
 * 按角色定义，拿到一个可用账号：
 *   - source='old' → 用集团adminToken(走集团路由+forceTenant:false)去商户会员列表
 *     捶一个本次还没用过的老会员（见oldMemberFisher.js），捶到就登录(标准密码失败则
 *     后台重置密码再登录)；捶不到/登录不了都自动降级为新注册。
 *   - source='new'（或降级后）→ 真实前台注册一个新账号。
 * excludeAccounts是本次运行内所有已分配账号的account集合，防止同一轮内两个角色
 * 捶到同一个老会员（新注册的账号也会加进去，虽然理论上不会和老会员account撞）。
 *
 * 2026-12-03用户纠正：不要为每个商户单独维护一套独立管理员账号去查权限——
 * 3003的carey3003在后端不存在、3006的carey3006对ArtificialRecharge无权限、
 * 3007的carey3007对UpdatePassword无权限，全部出在"用商户自己账号"这件事上。
 * "所有后台都走集团，集团直接可以切换商户"——统一传集团adminToken+
 * forceTenant:false，由httpClient内部resolveApiRoute按当前-e TENANT_ID=
 * 自动带上tenantId头路由到对应商户，不需要每个商户单独登录。
 */
function acquireAccount(roleDef, adminToken, excludeAccounts) {
    if (roleDef.source === 'old') {
        // 优化（2026-12-03用户建议，2026-12-03实跑后修正）：角色要求具体VIP等级(>0)时，
        // 优先直接按VIP等级精确捶一个已经达标的老会员，不用先捶到VIP0再花时间充值/投注
        // 升级。**实跑发现`vipLevel`要传数组**（真实后端报错"Error converting value N to
        // type List<Int32>"，说明payload schema是`List<int>`，不是精确匹配单个数字——
        // 之前调研找到的`rescueValidation.js`那处`vipLevel: vipLevel`用例本身就没真正验证
        // 过，这次才第一次真实跑到才发现）。
        // 2026-12-03实跑第二次修正：原以为UpdatePassword走集团路由后"没有区分商户"，
        // 但后续同一轮里新注册阶段零延迟连续重试直接撞出了msgCode=13"Too frequent
        // access"限流错误——回头看，老会员这段流程对同一商户已经连续发了"3个候选×
        // (标准密码登录2次+重置+再登录2次)"将近20次请求，更可能是限流本身，用"Wrong
        // account or password"这类看似业务错误的措辞掩盖了真实的限流拒绝，不是真的
        // 没有区分商户/密码没改对。候选之间现在加sleep退避，减少继续触发限流的概率；
        // 试过且失败的候选额外排进excludeAccounts，防止别的角色再抽到同一个坑。
        const MAX_OLD_MEMBER_CANDIDATES = 3;
        const OLD_MEMBER_CANDIDATE_BACKOFF_SEC = 5;
        let candidates = [];
        if (roleDef.targetVipLevel > 0) {
            candidates = fishOldMembers(adminToken, excludeAccounts, MAX_OLD_MEMBER_CANDIDATES, { vipLevel: [roleDef.targetVipLevel] }, false);
            if (candidates.length > 0) {
                logger.info(`[SeedAccounts] 角色${roleDef.role}按VIP${roleDef.targetVipLevel}精确捶到${candidates.length}个候选老会员`);
            } else {
                logger.warn(
                    `[SeedAccounts] 角色${roleDef.role}按VIP${roleDef.targetVipLevel}精确捶不到老会员（该VIP段老会员可能太少/已被占用），降级为任意VIP老会员+后续充值补差额`
                );
            }
        }
        if (candidates.length === 0) {
            candidates = fishOldMembers(adminToken, excludeAccounts, MAX_OLD_MEMBER_CANDIDATES, {}, false);
        }

        if (candidates.length > 0) {
            for (let idx = 0; idx < candidates.length; idx++) {
                const fished = candidates[idx];
                const { token, passwordWasReset } = loginOrResetFished(adminToken, fished.account, fished.userId, false);
                if (token) {
                    excludeAccounts.add(fished.account);
                    logger.info(
                        `[SeedAccounts] 角色${roleDef.role}捶到老会员${fished.account}(userId=${fished.userId})${passwordWasReset ? '，标准密码登录失败，已后台重置为标准密码' : ''}`
                    );
                    return { account: fished.account, password: 'qwer1234', token, sourceActual: 'old' };
                }
                excludeAccounts.add(fished.account);
                logger.warn(`[SeedAccounts] 老会员${fished.account}登录/重置密码都失败，换下一个候选`);
                if (idx < candidates.length - 1) {
                    sleep(OLD_MEMBER_CANDIDATE_BACKOFF_SEC);
                }
            }
            logger.warn(`[SeedAccounts] 角色${roleDef.role}(${roleDef.nameCn})的${candidates.length}个候选老会员全部登录/重置失败，降级为新注册`);
            // 老会员这段流程已经连续发了不少请求，紧接着立刻新注册容易撞上限流余威，先退避一下
            sleep(OLD_MEMBER_CANDIDATE_BACKOFF_SEC);
        } else {
            logger.warn(
                `[SeedAccounts] 角色${roleDef.role}(${roleDef.nameCn})要求source=old，但商户会员列表里捶不到可用账号（会员总数不够，或候选已被本次其它角色占用），降级为新注册`
            );
        }
    }

    const registered = registerPhoneAccount(roleDef.tenantId);
    if (!registered || !registered.token) {
        return null;
    }
    excludeAccounts.add(registered.username);
    return {
        account: registered.username,
        password: registered.password,
        token: registered.token,
        sourceActual: roleDef.source === 'old' ? 'new(downgraded)' : 'new'
    };
}

export default function () {
    const rolesForThisTenant = getActiveRolesForTenant(CURRENT_TENANT_ID);
    logger.info(
        `[SeedAccounts] ========== 商户${CURRENT_TENANT_ID}：开始创建 ${rolesForThisTenant.length} 个freeWeeklySuite测试账号 ==========`
    );
    if (rolesForThisTenant.length === 0) {
        logger.warn(`[SeedAccounts] 商户${CURRENT_TENANT_ID}在accountRoles.js里没有配置任何角色，检查一下是不是传错了TENANT_ID`);
        return;
    }

    const vipThresholdMap = getVipThresholdMapForTenant(CURRENT_TENANT_ID);

    // 2026-12-03用户纠正：不再单独登每个商户自己的管理员账号（carey3003/3006/3007
    // 各自权限不一/有的在后端根本不存在），统一用这一个集团账号+forceTenant:false，
    // 走集团路由操作任意商户。
    const adminToken = groupAdminLogin(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR);
    if (!adminToken) {
        logger.error('[SeedAccounts] 集团后台(carey_jt_000)登录失败，终止');
        return;
    }

    const excludeAccounts = new Set();
    const results = [];

    for (const roleDef of rolesForThisTenant) {
        logger.info(`[SeedAccounts] --- 角色: ${roleDef.role}(${roleDef.nameCn}), 目标VIP${roleDef.targetVipLevel} ---`);

        const account = acquireAccount(roleDef, adminToken, excludeAccounts);
        if (!account) {
            logger.error(`[SeedAccounts] 角色${roleDef.role}取号失败，跳过`);
            results.push({ role: roleDef.role, nameCn: roleDef.nameCn, success: false, error: 'acquireAccount失败' });
            continue;
        }

        const userInfo = getFrontUserInfo(account.token);
        if (!userInfo || !userInfo.userId) {
            logger.error(`[SeedAccounts] 角色${roleDef.role}(${account.account})拿不到userId，跳过VIP达标`);
            results.push({
                role: roleDef.role,
                nameCn: roleDef.nameCn,
                tenantId: roleDef.tenantId,
                account: account.account,
                password: account.password,
                sourceActual: account.sourceActual,
                success: false,
                error: '拿不到userId'
            });
            continue;
        }

        let vipResult = { success: true, finalLevel: 0, finalRecharges: 0, rechargedAmount: 0 };
        if (roleDef.targetVipLevel > 0) {
            // 2026-12-03用户纠正：ensureVipLevel的forceTenant默认值已改回false(和底层
            // hybridRecharge/backendRecharge等函数一致)，这里统一传集团adminToken，
            // 不再找商户自己的token。
            vipResult = ensureVipLevel({
                userToken: account.token,
                adminToken,
                userId: userInfo.userId,
                tenantId: roleDef.tenantId,
                targetVipLevel: roleDef.targetVipLevel,
                vipThresholdMap,
                pinBelowLevel: roleDef.pinBelowLevel
            });
        } else {
            logger.info(`[SeedAccounts] 角色${roleDef.role}目标VIP0，不需要充值`);
        }

        const record = {
            role: roleDef.role,
            nameCn: roleDef.nameCn,
            tenantId: roleDef.tenantId,
            account: account.account,
            password: account.password,
            userId: userInfo.userId,
            sourceActual: account.sourceActual,
            targetVipLevel: roleDef.targetVipLevel,
            finalVipLevel: vipResult.finalLevel,
            finalRecharges: vipResult.finalRecharges,
            rechargedAmount: vipResult.rechargedAmount,
            success: vipResult.success,
            note: roleDef.note,
            createdAt: new Date().toISOString()
        };
        results.push(record);

        check(record, { '[SeedAccounts] 角色账号造数(取号+VIP达标)应能成功': () => record.success === true });

        // ##ACCT##标记，方便Node Runner(seedAllMerchantsRunner.js)从k6 stdout里提取；
        // 每创建完一个就打印，中途某个账号失败也不会丢掉前面已经成功的记录。
        console.log(`##ACCT##${JSON.stringify(record)}`);
    }

    const successCount = results.filter((r) => r.success).length;
    logger.info(
        `[SeedAccounts] ========== 商户${CURRENT_TENANT_ID}完成，成功${successCount}/${rolesForThisTenant.length}个账号 ==========`
    );
}
