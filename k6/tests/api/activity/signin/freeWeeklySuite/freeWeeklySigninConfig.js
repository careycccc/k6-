/**
 * 「免费+充值-按自然周」3004主力验证活动 100016 的真实配置常量。
 *
 * 2026-12-02用carey_jt_000(GROUP_ADMIN_TEST_WITHDRAW_SUPERVISOR)通过
 * DailyCheckIn/GetDailyCheckInInfoById读取的原始JSON固化而来，和内置浏览器前台抓包
 * 互相印证一致，不是猜的。VIP6-12门槛表另外通过VipLevel/GetVipLevelConfig核实
 * （2026-12-02确认VIP12已从异常的12,000,000修复为120,000）。
 *
 * 100015（全体成员，误配置）已被开发删除，不存在了——涉及它的用例（premiumClaimRule=1
 * "只能领最高档"模式）目前没有可用的真实活动，先占位标注，等新配一个这种活动再补测。
 */

export const TENANT_ID = '3004';
export const ACTIVITY_ID = 100016;
export const ACTIVITY_TYPE = 3; // 免费+充值-按自然周，后端枚举值
export const TARGET_TYPE = 8; // 展示目标=指定VIP等级（0=全体成员）
export const VIP_RANGE = [6, 7, 8, 9, 10]; // targetDetail="6,7,8,9,10"（逗号分隔字符串，不是数组）
export const CODING_MULTIPLE = 3; // 打码倍数

/**
 * 每日签到：dayIndex(1=周一...7=周日) -> {vipLevel门槛, rewardAmount签到奖励}
 * 关键坑：vipLevel不是单调递增的，day6(VIP10)/day7(VIP12) 都超出了targetDetail本身的VIP6-10
 * 上限——意味着一个刚好VIP6进场的会员能签day1~5，但day6/day7会因VIP不足签不了，
 * 要"全勤7天"必须做到VIP12。
 */
export const DAY_CONFIG = {
    1: { vipLevel: 1, rewardAmount: 11 },
    2: { vipLevel: 4, rewardAmount: 31 },
    3: { vipLevel: 6, rewardAmount: 41 },
    4: { vipLevel: 0, rewardAmount: 51 },
    5: { vipLevel: 0, rewardAmount: 81 },
    6: { vipLevel: 10, rewardAmount: 111 },
    7: { vipLevel: 12, rewardAmount: 211 }
};

/** 本周累计签到天数档位（含补签天数） */
export const MILESTONE_TIERS = [
    { days: 1, rewardAmount: 5 },
    { days: 3, rewardAmount: 10 },
    { days: 5, rewardAmount: 25 },
    { days: 7, rewardAmount: 50 }
];

/** premiumClaimRule: 1=只能领最高一档(100015用的，活动已删除，暂无真实样本) 2=每档都可领(100016用的) */
export const PREMIUM_CLAIM_RULE = {
    HIGHEST_ONLY: 1,
    ALL_TIERS: 2
};
export const CURRENT_PREMIUM_CLAIM_RULE = PREMIUM_CLAIM_RULE.ALL_TIERS; // 100016实际配置

/** 每日充值加赠档位：当日累计充值达到minRecharge即可领对应固定金额，次日重新计算 */
export const PREMIUM_TIERS = [
    { minRecharge: 300, rewardAmount: 16 },
    { minRecharge: 500, rewardAmount: 19 },
    { minRecharge: 1000, rewardAmount: 29 },
    { minRecharge: 2000, rewardAmount: 99 },
    { minRecharge: 4000, rewardAmount: 299 }
];

/** resign.condition: 1=满足任一条件(充值或投注任一达标即可，100016实际配置) 2=全部达标(推测) 3=免费补签(推测) */
export const RESIGN_CONDITION = {
    ANY: 1,
    ALL: 2,
    FREE: 3
};

export const RESIGN_CONFIG = {
    enabled: true,
    condition: RESIGN_CONDITION.ANY,
    rechargeEnabled: true,
    rechargeAmount: 500, // 补签所需当日累计充值门槛，消耗型，补一次清零要重新攒够
    validBetEnabled: true,
    validBetAmount: 1000, // 补签所需当日累计有效投注门槛，消耗型
    maxTimes: 2, // 每周最多补签次数
    // 厂商白名单+子游戏子表：gameCode=[]表示该厂商全部子游戏都算，非空数组则只认列出的几个
    // （子游戏ID格式因厂商而异：ARLottery是字符串码如"WinGo_30S"，TB_Chess/ICG是纯数字字符串）
    validBetLimitGame: [
        { vendorCode: 'PP', gameCode: [] },
        { vendorCode: 'TB_Chess', gameCode: ['910', '911', '912'] },
        { vendorCode: 'ICG', gameCode: ['99', '98', '97', '93'] },
        { vendorCode: 'ARLottery', gameCode: ['WinGo_30S'] }
    ]
};

/**
 * VIP6~VIP12 终身累计充值门槛（recharges字段，不清零）。
 * 2026-12-02 VipLevel/GetVipLevelConfig实测确认，VIP12已修复为120000（原12,000,000异常值）。
 */
export const VIP_RECHARGE_THRESHOLD = {
    6: 10000,
    7: 20000,
    8: 50000,
    9: 70000,
    10: 100000,
    11: 110000,
    12: 120000
};

/**
 * 其它三个商户(3003/3006/3007)各自的VIP累计充值门槛——2026-12-03用
 * VipLevel/GetVipLevelConfig实测确认，每个商户是独立配置，不能假设和3004一样：
 *   - 3003: VIP12门槛异常(12,000,000)，和3004当年踩过的坑一样，这次没人手动改过；本套件
 *     在3003上最高只用到VIP3，不受这个异常值影响。
 *   - 3006: 全部正常(VIP12=120000)。
 *   - 3007: VIP等级体系只到VIP10，没有VIP11/VIP12。
 */
export const MERCHANT_VIP_THRESHOLDS = {
    3003: { 0: 0, 1: 100, 2: 300, 3: 600, 4: 1000, 5: 5000, 6: 10000, 7: 20000, 8: 50000, 9: 70000, 10: 100000, 11: 110000, 12: 12000000 },
    3006: { 0: 0, 1: 200, 2: 300, 3: 500, 4: 1000, 5: 5000, 6: 10000, 7: 20000, 8: 50000, 9: 70000, 10: 100000, 11: 110000, 12: 120000 },
    3007: { 0: 103, 1: 200, 2: 300, 3: 500, 4: 1000, 5: 5000, 6: 10000, 7: 20000, 8: 50000, 9: 70000, 10: 100000 },
    3004: VIP_RECHARGE_THRESHOLD // 复用上面已有的(只含6-12)，3004本套件只会用到这个范围
};

/**
 * 按商户取VIP门槛映射表，给ensureVipLevel用——不能对所有商户都用3004那张VIP_RECHARGE_THRESHOLD，
 * 四个商户的真实门槛并不相同（3007还少了VIP11/12两档）。
 * @param {string|number} tenantId
 * @returns {Record<number, number>}
 */
export function getVipThresholdMapForTenant(tenantId) {
    const map = MERCHANT_VIP_THRESHOLDS[tenantId];
    if (!map) {
        throw new Error(`[freeWeeklySigninConfig] 没有商户${tenantId}的VIP门槛配置，需要先用VipLevel/GetVipLevelConfig实测补充`);
    }
    return map;
}

/** 过期时间点（活动规则文案第11条原文确认） */
export const EXPIRY = {
    PREMIUM_SAME_DAY_2359: true, // 充值加赠：当天23:59:59过期
    DAILY_AND_MILESTONE_SUNDAY_2359: true // 每日签到/累计签到：本周日23:59:59过期
};

/**
 * 3006/3007/3003三个"缺口覆盖"活动(id=100017/100018/100019)的真实配置常量。
 * 2026-12-03固化自各自的 createFreeWeekly300X.js 创建脚本里实际发出的payload
 * （和GetDailyCheckInInfoById回查结果一致，不是另外猜的），供对应商户的验证脚本直接引用。
 * 结构和上面3004(100016)的几个独立常量保持一致，只是按商户分组放进一个对象里，方便
 * verify脚本按tenantId一次性取完整配置，不用在文件顶部重复列一遍同名常量。
 */
export const GAP_COVERAGE_ACTIVITIES = {
    // 3006(id=100017)：premiumClaimRule=1(只能领最高档，覆盖D08/D09a) +
    // resign.condition=2(全部达标，覆盖E05/E06/E17) + validBetLimitGame=[](全体游戏，覆盖E07) +
    // maxTimes=0(不限次数，覆盖E08/E16)。
    3006: {
        ACTIVITY_ID: 100017,
        VIP_RANGE: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        CODING_MULTIPLE: 3,
        DAY_CONFIG: {
            1: { vipLevel: 1, rewardAmount: 10 },
            2: { vipLevel: 1, rewardAmount: 12 },
            3: { vipLevel: 2, rewardAmount: 15 },
            4: { vipLevel: 1, rewardAmount: 13 },
            5: { vipLevel: 2, rewardAmount: 18 },
            6: { vipLevel: 3, rewardAmount: 25 },
            7: { vipLevel: 3, rewardAmount: 35 }
        },
        MILESTONE_TIERS: [
            { days: 3, rewardAmount: 15 },
            { days: 5, rewardAmount: 30 },
            { days: 7, rewardAmount: 60 }
        ],
        PREMIUM_CLAIM_RULE: PREMIUM_CLAIM_RULE.HIGHEST_ONLY, // =1，和100016(=2)相反，这正是本活动存在的理由
        PREMIUM_TIERS: [
            { minRecharge: 300, rewardAmount: 20 },
            { minRecharge: 600, rewardAmount: 35 },
            { minRecharge: 1200, rewardAmount: 70 }
        ],
        RESIGN_CONFIG: {
            enabled: true,
            condition: RESIGN_CONDITION.ALL, // =2，必须充值+投注都达标
            rechargeEnabled: true,
            rechargeAmount: 300,
            validBetEnabled: true,
            validBetAmount: 500,
            maxTimes: 0, // 0=不限次数
            validBetLimitGame: [] // 空=全体游戏，不限广商
        }
    },
    // 3007(id=100018)：resign.condition=3(免费补签，覆盖E03) + maxTimes=1(配合E09模式验证"次数用完
    // 即拒绝，和免费补签本身条件无关")。premiumClaimRule=2只是陪跑配置，本活动不专门验证这个维度
    // （该维度已挂在3006的100017上）。
    3007: {
        ACTIVITY_ID: 100018,
        VIP_RANGE: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], // 3007 VIP等级体系只到10
        CODING_MULTIPLE: 3,
        DAY_CONFIG: {
            1: { vipLevel: 1, rewardAmount: 10 },
            2: { vipLevel: 1, rewardAmount: 12 },
            3: { vipLevel: 2, rewardAmount: 15 },
            4: { vipLevel: 1, rewardAmount: 13 },
            5: { vipLevel: 2, rewardAmount: 18 },
            6: { vipLevel: 3, rewardAmount: 25 },
            7: { vipLevel: 5, rewardAmount: 40 }
        },
        MILESTONE_TIERS: [
            { days: 3, rewardAmount: 15 },
            { days: 5, rewardAmount: 30 },
            { days: 7, rewardAmount: 60 }
        ],
        PREMIUM_CLAIM_RULE: PREMIUM_CLAIM_RULE.ALL_TIERS,
        PREMIUM_TIERS: [
            { minRecharge: 300, rewardAmount: 20 },
            { minRecharge: 600, rewardAmount: 35 },
            { minRecharge: 1200, rewardAmount: 70 }
        ],
        RESIGN_CONFIG: {
            enabled: true,
            condition: RESIGN_CONDITION.FREE, // =3，无条件通过
            rechargeEnabled: false,
            rechargeAmount: 0,
            validBetEnabled: false,
            validBetAmount: 0,
            maxTimes: 1, // 故意配成边界值，E21"=7超范围应拒绝"已在createFreeWeekly3007.js创建阶段验证过
            validBetLimitGame: []
        }
    },
    // 3003(id=100019)：专门用于G16~G19"关闭生效时间点"验证，补签维度本身只是常规配置
    // (condition=1任一项达标)，不是本活动的验证重点。
    3003: {
        ACTIVITY_ID: 100019,
        VIP_RANGE: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        CODING_MULTIPLE: 3,
        DAY_CONFIG: {
            1: { vipLevel: 1, rewardAmount: 10 },
            2: { vipLevel: 1, rewardAmount: 12 },
            3: { vipLevel: 2, rewardAmount: 15 },
            4: { vipLevel: 1, rewardAmount: 13 },
            5: { vipLevel: 2, rewardAmount: 18 },
            6: { vipLevel: 3, rewardAmount: 25 },
            7: { vipLevel: 3, rewardAmount: 35 }
        },
        MILESTONE_TIERS: [
            { days: 3, rewardAmount: 15 },
            { days: 5, rewardAmount: 30 },
            { days: 7, rewardAmount: 60 }
        ],
        PREMIUM_CLAIM_RULE: PREMIUM_CLAIM_RULE.ALL_TIERS,
        PREMIUM_TIERS: [
            { minRecharge: 300, rewardAmount: 20 },
            { minRecharge: 600, rewardAmount: 35 },
            { minRecharge: 1200, rewardAmount: 70 }
        ],
        RESIGN_CONFIG: {
            enabled: true,
            condition: RESIGN_CONDITION.ANY,
            rechargeEnabled: true,
            rechargeAmount: 300,
            validBetEnabled: false,
            validBetAmount: 0,
            maxTimes: 2,
            validBetLimitGame: []
        }
    }
};

/**
 * 按商户取"缺口覆盖活动"的完整配置，给3006/3007/3003各自的verify脚本用。
 * @param {string|number} tenantId
 * @returns {object}
 */
export function getGapActivityConfig(tenantId) {
    const cfg = GAP_COVERAGE_ACTIVITIES[Number(tenantId)];
    if (!cfg) {
        throw new Error(`[freeWeeklySigninConfig] 没有商户${tenantId}的缺口覆盖活动配置`);
    }
    return cfg;
}
