/**
 * 测试数据"出厂标记"——仅适用于【新建 + 有用户可见文本字段】这一类业务对象
 * （如 Inmail 站内信、GiftPack、RechargeGiftPack、DailyCheckIn 签到活动）。
 *
 * 不是所有造数脚本都适用这套标记方案，用之前先确认目标业务对象属于哪一类：
 *   1. 【无自由字段】（如 Champion 锦标赛，Add payload 只有游戏/金额/日期这类强类型
 *      字段，没有任何可写文本）—— 塞不进标记，维持用时间窗口+特征值反推识别
 *      （见 testDataCleanup.js）。
 *   2. 【覆盖已有生产记录】（如 SystemActive 系统活动、ActivityGuide 活动引导，接口
 *      是查现有 id 再覆盖字段，不是新建）—— 绝对不能用本文件的 markTitle()，那样
 *      等于把标记写进了别人本来就存在的生产数据里，风险比不加标记更大。
 *   3. 【新建 + 有用户可见文本字段】—— 本文件适用的场景，往下看。
 *
 * TEST_DATA_MARK 这个前缀会被真实会员看到（比如站内信标题），这是用户已经明确
 * 选定的权衡（宁可真实会员看到一行"这是自动化测试"的提示，也要让测试数据能被
 * 精确识别和清理，不再依赖脆弱的"时间窗口+特征值"反推）。
 *
 * 用法（造数时）：
 *   import { markTitle } from '../../../../libs/testDataMarker.js';
 *   const payload = { title: markTitle('站内信'), backstageDisplayName: markTitle('xxx') };
 *
 * 用法（清理/核对时，反向识别"这是我造的测试数据"）：
 *   import { isMarkedTitle } from '../../../../libs/testDataMarker.js';
 *   const mine = list.filter(it => isMarkedTitle(it.title));
 */

export const TEST_DATA_MARK = '【自动化测试】';

export function markTitle(text) {
    const s = text !== undefined && text !== null ? String(text) : '';
    return `${TEST_DATA_MARK}${s}`;
}

export function isMarkedTitle(text) {
    return typeof text === 'string' && text.startsWith(TEST_DATA_MARK);
}
