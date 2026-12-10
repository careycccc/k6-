/**
 * VIP等级查询+充值/打码量做够门槛 —— freeWeeklySuite专用小工具。
 *
 * 2026-12-02确认：项目里没有现成的 vipApi.js 封装，`/api/VipLevel/GetUserVipInfo`（前台，
 * 查会员自己当前VIP等级+累计充值）这次只抓到了"被调用过"的事实，没拿到完整响应体样本
 * ——下面`getUserVipInfo`里对关键字段做了多候选名兼容（level/vipLevel、
 * recharges/totalRecharge/cumulativeRecharge），并在拿不到预期字段时把整个`raw`打到日志里，
 * 第一次真正跑的时候必须核对一次日志，确认命中的是哪个字段名，不能假设猜对了就不管。
 *
 * VIP等级（recharges）是终身累计充值门槛，不清零——`ensureVipLevel`只在当前累计不够时，
 * 按"目标门槛-当前累计"的差额充值，不会重复充过量。
 *
 * **2026-12-03重大更正（用户指出）**：VIP升级是否需要"打码量"(有效投注)，是**每个商户
 * 自己独立配置**的，不是固定写死全平台一样——之前`ensureVipLevel`从头到尾只处理了充值，
 * 一度误以为"VIP不涨"只是处理延迟，实际是因为3006/3007这两个商户的VIP升级**同时**要求
 * 充值门槛+打码量门槛都达标，光充值永远不够。用`/api/VipLevel/GetVipLevelConfig`(后台，
 * 每个商户单独查)实测对比过4个商户：
 *   - 3003：全部12级`betCode`(打码量门槛)恒为0，只需要充值。
 *   - 3004：level1~12`betCode`恒为0(只有level13~15才有，本套件用不到)，只需要充值——
 *     这解释了为什么本套件3004那几个角色(VIP6目标)之前全靠`hybridRecharge`充值就能用，
 *     不是侥幸，是3004这几级本来就不需要打码量。
 *   - 3006：`betCode`大多等于`recharges`，**唯独level1例外**(充值200但打码量只要100)。
 *   - 3007：`betCode`和`recharges`每一级都相等。
 * 结论：**不能假设"充值够了打码量也会跟着够"，也不能假设"所有商户机制一样"**——必须用
 * 下面新增的`getVipLevelConfig()`实时查目标商户的真实配置，`ensureVipLevel`已经改成按
 * 查到的`betCode`判断是否需要额外下注，`betCode=0`的商户/等级不会被强制多下注。
 */

import { sleep } from 'k6';
import { httpClient } from '../../../../../libs/http/client.js';
import { logger } from '../../../../../libs/utils/logger.js';
import { getTimeRandom } from '../../../../utils/utils.js';
import { hybridRecharge } from '../../../recharge/rechargeService.js';
import { tenantRequest } from '../../../../../libs/http/tenantRequest.js';
import { getBetToken } from '../../../runbet/betToken.js';
import { betWingo } from '../../../runbet/bet.js';
import { isBet } from '../../../runbet/issueNumber.js';

const TAG = 'VipProgress';
const VIP_TURNOVER_GAME_CODE = 'WinGo_30S'; // 项目记忆bet-game-availability-3004-3007确认这个环境稳定能下注

/**
 * 查会员自己当前的VIP等级与累计充值进度（前台接口）。
 * @param {string} userToken 会员token
 * @returns {{level:number, recharges:number, raw:object}|null}
 */
export function getUserVipInfo(userToken) {
    const api = '/api/VipLevel/GetUserVipInfo';
    const timeData = getTimeRandom();
    const payload = {
        language: timeData.language,
        random: timeData.random,
        signature: '',
        timestamp: timeData.timestamp
    };

    try {
        httpClient.setAuthToken(userToken);
        const response = httpClient.post(
            api,
            payload,
            { tags: { type: TAG, name: `${TAG}_GetUserVipInfo` } },
            true
        );
        const parsedBody = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;

        if (!parsedBody || parsedBody.msgCode !== 0) {
            logger.error(`[${TAG}] 查VIP信息失败: msgCode=${parsedBody?.msgCode}, msg=${parsedBody?.msg}`);
            return null;
        }

        const data = parsedBody.data || {};
        const level = data.level ?? data.vipLevel ?? data.currentLevel;
        // 2026-12-03实跑freeWeeklySuite3006验证脚本时发现：真实字段名是`totalRechargeAmount`
        // (不是本来猜的`totalRecharge`)，之前这4个候选名一个都没命中，recharges一直读到
        // undefined——后果是ensureVipLevel算needAmount时永远拿"已有累计=0"去算，每次都按
        // 完整门槛金额重新充一遍，不会按"目标门槛-已有累计"只补差额，也会让"该会员是否已经
        // 达标"这个判断失真。加上真实字段名作为新的第一候选，不改变其它3个旧候选的兜底顺序。
        const recharges = data.totalRechargeAmount ?? data.recharges ?? data.totalRecharge ?? data.cumulativeRecharge ?? data.rechargeAmount;

        if (level === undefined || recharges === undefined) {
            logger.warn(
                `[${TAG}] 没命中预期字段名(level/recharges)，原始data=${JSON.stringify(data)}，请核对真实字段名后更新本函数`
            );
        }

        return { level: level ?? null, recharges: recharges ?? null, raw: data };
    } catch (error) {
        logger.error(`[${TAG}] 查VIP信息异常: ${error.message}`);
        return null;
    }
}

/**
 * 查某个商户真实的VIP等级配置（后台接口，每个商户独立维护，不能假设和别的商户一样）。
 * @param {string} adminToken 集团管理员token（forceTenant:false走集团路由，不需要商户自己账号）
 * @param {string|number} tenantId
 * @returns {Array<{level:number, recharges:number, betCode:number}>|null} betCode=升级打码量(有效投注)门槛，0表示这一级不需要打码量，只需要充值
 */
export function getVipLevelConfig(adminToken, tenantId) {
    try {
        const resp = tenantRequest('/api/VipLevel/GetVipLevelConfig', {}, {
            token: adminToken,
            isDesk: false,
            tenantId: String(tenantId)
        });
        if (!resp || resp.msgCode !== 0 || !Array.isArray(resp.data)) {
            logger.error(`[${TAG}] 查商户${tenantId}的VIP等级配置失败: msgCode=${resp?.msgCode}, msg=${resp?.msg}`);
            return null;
        }
        return resp.data.map((d) => ({ level: d.level, recharges: d.recharges, betCode: d.betCode || 0 }));
    } catch (error) {
        logger.error(`[${TAG}] 查商户${tenantId}的VIP等级配置异常: ${error.message}`);
        return null;
    }
}

/**
 * 锁定某会员的VIP等级（后台写接口，2026-12-04新增，用来模拟"VIP降级"跨天场景）。
 * **关键**：锁定不是立即生效的，要**第二天**才会真正把VIP等级数值改成锁定的那一档；
 * 而且锁定后账号会进入"锁定状态"，必须紧接着调用`unlockVipLevel`解锁，否则账号VIP会被
 * 永久锁死——之后不管充值/投注多少都不会再变化(这是用户2026-12-04亲自强调的真实业务
 * 规则，不是猜测)。项目里之前没有这两个接口的封装，签名/random/timestamp由`tenantRequest`
 * 自动处理，不需要手填。默认`forceTenant=false`走集团路由(和`ensureVipLevel`/`hybridRecharge`
 * 的默认值保持一致——项目惯例"所有后台都走集团"，不要假设写接口需要商户自己账号)，如果
 * 实测报"Account type does not match"之类的路由错误，再改传`forceTenant:true`用商户token重试。
 * @param {string} adminToken
 * @param {number|string} userId
 * @param {number} vipLevel 要锁定到的VIP等级
 * @param {string|number} tenantId
 * @param {boolean} [forceTenant=false]
 * @returns {boolean}
 */
export function lockVipLevel(adminToken, userId, vipLevel, tenantId, forceTenant = false) {
    try {
        const resp = tenantRequest('/api/Users/LockVipLevel', { userId: Number(userId), vipLevel: Number(vipLevel) }, {
            token: adminToken,
            isDesk: false,
            tenantId: String(tenantId),
            forceTenant
        });
        const ok = !!(resp && resp.msgCode === 0);
        logger.info(`[${TAG}] 锁定userId=${userId}的VIP到${vipLevel}: ${ok ? '成功' : '失败'}, msgCode=${resp?.msgCode}, msg=${resp?.msg}`);
        return ok;
    } catch (error) {
        logger.error(`[${TAG}] 锁定VIP异常: ${error.message}`);
        return false;
    }
}

/**
 * 解锁某会员已锁定的VIP等级（后台写接口）。`lockVipLevel`之后**必须**立即调这个，
 * 不解锁账号VIP会永久锁死。
 * @param {string} adminToken
 * @param {number|string} userId
 * @param {string|number} tenantId
 * @param {boolean} [forceTenant=false]
 * @returns {boolean}
 */
export function unlockVipLevel(adminToken, userId, tenantId, forceTenant = false) {
    try {
        const resp = tenantRequest('/api/Users/UnLockVipLevel', { userId: Number(userId) }, {
            token: adminToken,
            isDesk: false,
            tenantId: String(tenantId),
            forceTenant
        });
        const ok = !!(resp && resp.msgCode === 0);
        logger.info(`[${TAG}] 解锁userId=${userId}的VIP: ${ok ? '成功' : '失败'}, msgCode=${resp?.msgCode}, msg=${resp?.msg}`);
        return ok;
    } catch (error) {
        logger.error(`[${TAG}] 解锁VIP异常: ${error.message}`);
        return false;
    }
}

/**
 * 精确下一注，名义投注额尽量贴近`targetWager`，不用随机金额/倍数。
 * 2026-12-03踩坑教训：最早用`betRun()`补打码量，它自己随机挑投注额(20/50/100)×倍数
 * (10/20/50)，最高单次能冲到5000——给`vipInsufficient`(3006,目标VIP1,打码量门槛只要100)
 * 补打码量时随机撞到了一笔1000(有效投注~980)，直接把VIP冲穿VIP2(300)/VIP3(500)的打码量
 * 门槛，账号变成VIP3，这个"VIP不足"对照账号就报废了(VIP终身累计不会降级，没法撤回)。
 * 改成这里：固定小额基数(`baseAmount=20`)+按需要的倍数算，名义投注额=baseAmount×betMultiple，
 * 可以精确控制在"刚好够目标打码量，但不超过调用方给的上限"这个区间内。
 * @param {string} userToken
 * @param {number} targetWager 期望的名义投注额(不是有效投注，由调用方折算好)
 * @returns {{amount:number}|false}
 */
function placeSingleControlledBet(userToken, targetWager) {
    const gameCode = VIP_TURNOVER_GAME_CODE;
    const tokenInfo = getBetToken(userToken, gameCode);
    if (!tokenInfo || !tokenInfo.token) {
        logger.error(`[${TAG}] 精确下注获取投注token失败`);
        return false;
    }
    const betInfo = isBet(tokenInfo.gameToken, gameCode, tokenInfo.gameBaseUrl);
    if (!betInfo.canBet) {
        logger.error(`[${TAG}] 精确下注时当期期号不可投注`);
        return false;
    }
    const baseAmount = 20;
    // 向下取整：不超过调用方给的投注额(余额/上限都按这个算过)，冗余由turnoverToWager的10%兜底
    const betMultiple = Math.max(1, Math.floor(targetWager / baseAmount));
    const betContentList = ['Color_Green', 'Color_Violet', 'Color_Red', 'BigSmall_Big', 'BigSmall_Small'];
    const betContent = betContentList[Math.floor(Math.random() * betContentList.length)];
    const betResult = betWingo(gameCode, baseAmount, betMultiple, betContent, betInfo.issueNumber, tokenInfo.token, tokenInfo.gameBaseUrl);
    const ok = !!(betResult && betResult.code === 0 && betResult.msgCode === 0 && betResult.msg === 'Succeed');
    const actualWager = baseAmount * betMultiple;
    logger.info(`[${TAG}] 精确下注(${gameCode}, ${baseAmount}×${betMultiple}=${actualWager}): ok=${ok}`);
    return ok ? { amount: actualWager } : false;
}

/**
 * 2026-12-10用户提醒：freeWeeklySuite这批活动的`weeklyConfig.resign`配置都是
 * `condition:2`(充值+投注全部达标)+`rechargeAmount:300`+`validBetAmount:500`——补签不是
 * 无条件的，每次调用`weeklyReSign`之前都要先真实充值300+精确下注到有效投注500，不能
 * 直接调接口就假设会成功。这两个进度条是"一次性"的(用户既有结论：补签成功后会清零，
 * 不是"今日累计充值/投注总额达标就能无限补")，每次补签都要重新攒够。
 * @param {string} userToken
 * @param {string} adminToken
 * @param {number|string} userId
 * @param {number} rechargeAmount 本次要充值的金额(对应resign.rechargeAmount门槛)
 * @param {number} validBetAmount 本次要凑够的有效投注额(对应resign.validBetAmount门槛)
 * @returns {{success:boolean}}
 */
export function satisfyResignCondition(userToken, adminToken, userId, rechargeAmount, validBetAmount) {
    const rechargeResult = hybridRecharge({
        userToken, adminToken, userId, amount: rechargeAmount,
        frontendFirst: true, remark: 'freeWeeklySuite-补签条件', forceTenant: false
    });
    if (!rechargeResult || !rechargeResult.success) {
        logger.error(`[${TAG}] 补签条件-充值${rechargeAmount}失败: ${rechargeResult?.message}`);
        return { success: false };
    }
    sleep(3);
    const betResult = placeSingleControlledBet(userToken, turnoverToWager(validBetAmount));
    if (!betResult) {
        logger.error(`[${TAG}] 补签条件-下注凑够有效投注${validBetAmount}失败`);
        return { success: false };
    }
    logger.info(`[${TAG}] userId=${userId} 补签条件已满足: 充值${rechargeAmount}+下注${betResult.amount}(有效投注约${Math.round(betResult.amount * 0.98)})`);
    return { success: true };
}

/** 打码量门槛→名义投注额(有效投注=投注额×98%，留10%冗余)，下注和预充下注本金共用同一口径 */
function turnoverToWager(targetTurnover) {
    // 向上取整到下注基数(20)的整数倍，预充的下注本金和实际下注额才能严格一致
    return Math.ceil(((targetTurnover / 0.98) * 1.1) / 20) * 20;
}

/**
 * 打码量(有效投注)门槛补足——精确下一注，名义投注额控制在"够达到目标打码量"且
 * "不超过pinCeiling换算出的上限"之间，不用`betRun()`那种随机金额(会冲过头，见上面
 * `placeSingleControlledBet`的踩坑说明)。
 * 没有"查当前已有打码量"的接口(GetUserVipInfo只报充值，不报打码量)，所以这里按"目标
 * 金额全额下注一次"处理，不是"查差额再补"——对全新账号(打码量恒为0)是准确的。
 * @param {string} userToken
 * @param {number} targetTurnover 打码量门槛(即GetVipLevelConfig里的betCode)
 * @param {string} label 日志标识
 * @param {number|null} [turnoverCeiling] 不能达到/超过的打码量上限(通常是调用方要求"不能
 *   冲到更高一级VIP"时，下一级的betCode门槛)——传了就会把下注额夹在[targetTurnover,ceiling)
 *   对应的有效投注区间内，不传则只保证"够"，不限制上限(默认留15%冗余)。
 * @returns {{success:boolean, wagered:number}}
 */
function ensureTurnoverByBetting(userToken, targetTurnover, label, turnoverCeiling = null) {
    if (!targetTurnover || targetTurnover <= 0) {
        return { success: true, wagered: 0 };
    }
    const EFFECTIVE_RATIO = 0.98; // 项目既有口径：有效投注=投注额×98%，见记忆bet-placement-methods
    let targetWager = turnoverToWager(targetTurnover);

    if (turnoverCeiling !== null && turnoverCeiling > targetTurnover) {
        // 换算上限对应的名义投注额(保守：按有效投注不超过ceiling的95%留余量，不贴着边界走)
        const maxWager = Math.floor((turnoverCeiling * 0.95) / EFFECTIVE_RATIO);
        if (targetWager > maxWager) {
            logger.warn(
                `[${TAG}] ${label} 目标打码量${targetTurnover}按冗余算出的投注额${targetWager}会超过上限${turnoverCeiling}对应的${maxWager}` +
                `(避免冲到更高档VIP)，改用更保守的${maxWager}`
            );
            targetWager = maxWager;
        }
        logger.info(`[${TAG}] ${label} 本次下注额控制在${targetWager}(目标打码量${targetTurnover}，不能达到上限打码量${turnoverCeiling})`);
    } else {
        logger.info(`[${TAG}] ${label} 本次下注额${targetWager}(目标打码量${targetTurnover}，无上限限制)`);
    }

    // 刚充值完余额可能还没到账(3006 LocalUSDT实测：充值成功后立即下注失败)，失败隔5秒重试
    for (let attempt = 1; attempt <= 3; attempt++) {
        const betResult = placeSingleControlledBet(userToken, targetWager);
        if (betResult && betResult.amount) {
            return { success: true, wagered: betResult.amount };
        }
        if (attempt < 3) sleep(5);
    }
    logger.warn(`[${TAG}] ${label} 精确下注失败，打码量可能没凑够`);
    return { success: false, wagered: 0 };
}

/**
 * 确保某个会员的VIP等级达到目标门槛：不够就用真实前台充值（hybridRecharge）补充值差额，
 * 并按该商户真实配置(`getVipLevelConfig`)需要的话额外补打码量(有效投注)。
 * 充值是终身累计不清零，只补"目标门槛-当前已累计"的差额，不会多充。
 *
 * @param {object} opts
 * @param {string} opts.userToken 会员token
 * @param {string} opts.adminToken 后台管理员token（hybridRecharge内部fallback用，也用来查VIP等级配置）
 * @param {number|string} opts.userId 会员userId
 * @param {string|number} [opts.tenantId] 商户ID——2026-12-03新增：用来实时查该商户真实的
 *   VIP等级配置(充值门槛+打码量门槛)，不再假设"只要充值就够"。不传则退化成只用
 *   `vipThresholdMap`做充值门槛(不处理打码量)，仅用于向后兼容，新代码应该都传上。
 * @param {number} opts.targetVipLevel 目标VIP等级
 * @param {Record<number, number>} [opts.vipThresholdMap] VIP等级→终身累计充值门槛，仅在
 *   查不到`tenantId`真实配置时作为兜底（见freeWeeklySigninConfig.VIP_RECHARGE_THRESHOLD）
 * @param {number} [opts.pinBelowLevel] 2026-12-03新增：如果调用方需要账号"卡在targetVipLevel，
 *   不能冲到更高等级"(比如本套件的`vipInsufficient`/`vip6Boundary`这类边界对照账号)，传这个
 *   更高一级的VIP等级号，下注时会把投注额夹在"刚好够targetVipLevel的打码量门槛，但不到
 *   pinBelowLevel的打码量门槛"这个区间内，避免像`betRun()`随机金额那样一次冲穿好几级
 *   (已经在`vipInsufficient`账号上真实撞过这个坑，VIP从目标1被冲到3，账号报废重建)。
 *   不传则只保证"打码量够用"，不做上限限制。
 * @param {boolean} [opts.forceTenant=false] 是否强制走商户自己域名。2026-12-03修正：
 *   之前这里默认true，但真正执行充值的底层函数(rechargeService.js的hybridRecharge/
 *   backendRecharge/manualAuditRechargeOrder等一整条链路)默认值本来就是false(走集团
 *   路由)——是这个freeWeeklySuite专属包装器自己把默认值设反了。用户明确指出"所有
 *   后台都走集团，集团直接可以切换商户"：不要为每个商户单独维护一套独立管理员账号
 *   去查权限(3003账号在后端不存在/3006无ArtificialRecharge权限/3007无UpdatePassword
 *   权限，这几个问题全都出在"用商户自己账号"这条路上)，改回和底层一致的false默认值
 *
 * 2026-12-03用户确认的真实后端处理耗时：充值/投注都真正达标后，系统大约还需要**5分钟**
 * 真实处理延迟才会把VIP等级升上去；如果打码量是靠投注凑的(比如WinGo等5分钟结算一期的
 * 游戏)，投注本身还要先等那一期结算完才开始算这5分钟，加起来接近**10分钟**。本函数内部
 * 目前只会同步查一次(不等待)，调用方如果需要确认VIP真的升级成功，自己轮询时窗要按这个
 * 量级设计——但前提是充值**和**打码量都已经真正达标，如果打码量从没凑够，不管轮询等多久
 * 都不会变，不要把"条件没满足"误判成"还没到时间"，详见TESTCASES.md对应记录。
 * @returns {{success:boolean, finalLevel:number|null, finalRecharges:number|null, rechargedAmount:number}}
 */
export function ensureVipLevel({ userToken, adminToken, userId, tenantId, targetVipLevel, vipThresholdMap, forceTenant = false, pinBelowLevel }) {
    let rechargeThreshold;
    let turnoverThreshold = 0;
    let turnoverCeiling = null;

    const liveConfig = tenantId !== undefined ? getVipLevelConfig(adminToken, tenantId) : null;
    if (liveConfig) {
        const levelConfig = liveConfig.find((c) => c.level === targetVipLevel);
        if (!levelConfig) {
            logger.error(`[${TAG}] 商户${tenantId}的真实VIP等级配置里没有level=${targetVipLevel}这一级`);
            return { success: false, finalLevel: null, finalRecharges: null, rechargedAmount: 0 };
        }
        rechargeThreshold = levelConfig.recharges;
        turnoverThreshold = levelConfig.betCode;
        logger.info(`[${TAG}] 商户${tenantId} VIP${targetVipLevel}真实配置: 充值门槛=${rechargeThreshold}, 打码量门槛=${turnoverThreshold}`);

        if (pinBelowLevel !== undefined) {
            const ceilingConfig = liveConfig.find((c) => c.level === pinBelowLevel);
            if (ceilingConfig) {
                turnoverCeiling = ceilingConfig.betCode;
                logger.info(`[${TAG}] 调用方要求不能冲到VIP${pinBelowLevel}，该级打码量门槛=${turnoverCeiling}，下注会控制在这以内`);
            } else {
                logger.warn(`[${TAG}] 商户${tenantId}没有level=${pinBelowLevel}的配置，pinBelowLevel限制无法生效`);
            }
        }
    } else {
        if (!vipThresholdMap || vipThresholdMap[targetVipLevel] === undefined) {
            logger.error(`[${TAG}] 查不到商户${tenantId}的真实VIP配置，也没有传可用的vipThresholdMap兜底，无法继续`);
            return { success: false, finalLevel: null, finalRecharges: null, rechargedAmount: 0 };
        }
        rechargeThreshold = vipThresholdMap[targetVipLevel];
        logger.warn(`[${TAG}] 查不到商户${tenantId}的真实VIP配置，退化成只用vipThresholdMap做充值门槛(不处理打码量)，可能不完整`);
    }

    const before = getUserVipInfo(userToken);
    if (!before) {
        return { success: false, finalLevel: null, finalRecharges: null, rechargedAmount: 0 };
    }

    if (before.level !== null && before.level >= targetVipLevel) {
        logger.info(`[${TAG}] userId=${userId} 当前已是VIP${before.level}，达到目标VIP${targetVipLevel}，无需充值/投注`);
        return { success: true, finalLevel: before.level, finalRecharges: before.recharges, rechargedAmount: 0 };
    }

    const currentRecharges = before.recharges || 0;
    const needAmount = rechargeThreshold - currentRecharges;
    let rechargedAmount = 0;

    // 2026-12-03踩坑：只充到充值门槛时余额可能不够一次下足打码量(3007 VIP5：充5000、需下注5620，
    // 余额不足下注失败)。把下注本金差额一起充进去，但累计充值不越过下一级充值门槛，避免从充值侧冲级。
    let stakeTopUp = 0;
    if (turnoverThreshold > 0) {
        stakeTopUp = Math.max(0, turnoverToWager(turnoverThreshold) - Math.max(needAmount, 0));
        const nextLevelConfig = liveConfig ? liveConfig.find((c) => c.level === targetVipLevel + 1) : null;
        if (nextLevelConfig) {
            const room = nextLevelConfig.recharges - 1 - (currentRecharges + Math.max(needAmount, 0));
            stakeTopUp = Math.min(stakeTopUp, Math.max(0, room));
        }
    }
    const totalRecharge = Math.max(needAmount, 0) + stakeTopUp;

    if (totalRecharge > 0) {
        logger.info(
            `[${TAG}] userId=${userId} 当前VIP${before.level}(累计充值${currentRecharges})，目标VIP${targetVipLevel}` +
            `(充值门槛${rechargeThreshold}${turnoverThreshold > 0 ? `，打码量门槛${turnoverThreshold}` : ''})，` +
            `需补充值${Math.max(needAmount, 0)}${stakeTopUp > 0 ? `+下注本金${stakeTopUp}` : ''}`
        );
        const rechargeResult = hybridRecharge({
            userToken,
            adminToken,
            userId,
            amount: totalRecharge,
            frontendFirst: true,
            remark: `freeWeeklySuite-VIP${targetVipLevel}达标`,
            forceTenant
        });
        if (!rechargeResult || !rechargeResult.success) {
            logger.error(`[${TAG}] userId=${userId} 充值失败: ${rechargeResult?.message || '未知错误'}`);
            return { success: false, finalLevel: before.level, finalRecharges: currentRecharges, rechargedAmount: 0 };
        }
        rechargedAmount = rechargeResult.amount;
    } else {
        logger.info(`[${TAG}] userId=${userId} 累计充值(${currentRecharges})已达充值门槛(${rechargeThreshold})，这部分不需要再补`);
    }

    if (turnoverThreshold > 0) {
        logger.info(
            `[${TAG}] userId=${userId} 商户${tenantId} VIP${targetVipLevel}还需要打码量(有效投注)达到${turnoverThreshold}` +
            `，开始精确下注补足`
        );
        ensureTurnoverByBetting(userToken, turnoverThreshold, `VIP${targetVipLevel}达标-${userId}`, turnoverCeiling);
    }

    const after = getUserVipInfo(userToken);
    const finalLevel = after?.level ?? before.level;
    const finalRecharges = after?.recharges ?? currentRecharges + totalRecharge;

    if (finalLevel === null || finalLevel < targetVipLevel) {
        logger.warn(
            `[${TAG}] userId=${userId} 充值${turnoverThreshold > 0 ? '和投注' : ''}已操作完，但VIP等级还未同步为VIP${targetVipLevel}` +
            `(当前读到${finalLevel})，可能有处理延迟，建议5-10分钟后重新用getUserVipInfo核对`
        );
    } else {
        logger.info(`[${TAG}] userId=${userId} ✅ 已达到VIP${finalLevel}（累计充值${finalRecharges}）`);
    }

    return { success: true, finalLevel, finalRecharges, rechargedAmount };
}
