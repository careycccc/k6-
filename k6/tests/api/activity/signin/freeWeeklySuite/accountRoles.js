/**
 * freeWeeklySuite 测试账号角色矩阵（见 TESTCASES.md 六-6.4）。
 *
 * 2026-12-03更新：3003(id=100019)/3006(id=100017)/3007(id=100018)三个商户的新类型活动
 * 已经建好并启用（见TESTCASES.md六-6.3），原来只覆盖3004的10个角色之外，补上了这三个
 * 商户各自独有缺口维度的角色（`premiumHighestOnly`也从3004改挂到3006——100016是
 * premiumClaimRule=2，测不出"只能领最高档"，100017才是premiumClaimRule=1）。
 *
 * 每个角色都带自己的`tenantId`，不再假设全部角色都在同一个商户——`seedAccounts.js`按
 * 运行时传入的`-e TENANT_ID=`，用`getActiveRolesForTenant()`只处理当前商户的角色（k6
 * 单进程只能绑定一个商户，所以4个商户要跑4次`seedAccounts.js`，各自传对应的TENANT_ID）。
 *
 * source: 'new'=本次新注册；'old'=复用老账号（用`groupRechargeWithdrawReport/
 * oldMemberFisher.js`从商户会员列表捶，捶不到自动降级为新注册，见seedAccounts.js的
 * acquireAccount，会打明确警告，不是悄悄顶替）。
 */

export const ROLE_MATRIX = [
    {
        role: 'fullAttendance',
        nameCn: '全勤账号',
        tenantId: '3004',
        source: 'old',
        // 2026-12-03更正：原来这里是12(day7门槛)，但实跑SW-C时发现VIP12会越过100016的
        // targetDetail上限(VIP6-10)，导致整个活动查不到(msgCode=7024)，不是"day7签不了"
        // 那么简单——day7在当前配置下结构性不可达，没有任何VIP值能同时满足"在targetDetail
        // 范围内"和"达到day7门槛"。改成10(targetDetail上限)，day1~day6可以全部正常验证。
        targetVipLevel: 10,
        note: '周一到周六每天手动签到并领取；day7(VIP12门槛)在当前后台配置下结构性不可达，不强求，见TESTCASES.md 2026-12-03更正说明'
    },
    {
        role: 'vip6Boundary',
        nameCn: 'VIP6边界对照账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 6, // 只做到targetDetail下限，不往上做，专门验证day6/7签不了
        note: '2026-12-02新增，只充到VIP6，验证day6(VIP10)/day7(VIP12)签不了+补签能否绕过VIP门槛'
    },
    {
        role: 'vipInsufficient',
        nameCn: 'VIP不足对照账号',
        // 2026-12-03改挂：3004(100016)targetDetail下限是VIP6，VIP0在100016上整个活动都
        // 查不到(msgCode=7024)，测的是"活动都看不见"而不是SW-B05原本想测的"活动能看见、
        // 但某一天门槛不够"——和vip6Boundary测的其实是同一类事(卡上限看不见)，不是B05
        // 原本设计的"卡某一天的具体门槛"。100017(3006)targetDetail下限是VIP1，day3门槛
        // VIP2、day6/7门槛VIP3——VIP1账号能看见活动，但day3/day6/day7应该签不了，这才是
        // B05真正想测的场景，所以改挂到3006，新建一个独立账号(不复用premiumHighestOnly，
        // 保持"一个用例一个会员"的项目既有惯例)。
        tenantId: '3006',
        source: 'new',
        targetVipLevel: 1,
        // 2026-12-03新增：3006的VIP1除了充值200还要打码量(有效投注)100，ensureVipLevel用
        // betRun()随机金额补打码量时真实撞过"一把冲到VIP3"的坑(账号报废重建)——这里明确
        // 传pinBelowLevel=2，下注时会被精确控制在"够VIP1的打码量门槛(100)、但不到VIP2的
        // 门槛(300)"这个区间内，不能省略，不然同样的坑会再踩一次。
        pinBelowLevel: 2,
        note: 'VIP1能看见100017活动(targetDetail下限)，但day3(VIP2门槛)/day6/day7(VIP3门槛)应该签不了，验证"活动可见但某天VIP不够"(不是整个活动不可见)'
    },
    {
        role: 'resignByRecharge',
        nameCn: '漏签补签-充值达标账号',
        tenantId: '3004',
        source: 'new',
        targetVipLevel: 6,
        note: '注册后先充值到VIP6达标，这笔充值同时兼作补签-充值达标任务的触发条件'
    },
    {
        role: 'resignByBet',
        nameCn: '漏签补签-投注达标账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 6,
        note: '用有效投注方式补签，搭配"指定游戏"验证限定范围（ARLottery的WinGo_30S）'
    },
    {
        role: 'resignOverLimit',
        nameCn: '补签次数超限账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 6,
        note: '故意漏签天数超过maxTimes=2，验证第3次补签被拒'
    },
    {
        role: 'premiumHighestOnly',
        nameCn: '充值加赠-最高档模式账号',
        tenantId: '3006', // 2026-12-03改挂：100016(3004)是premiumClaimRule=2(都可领)测不出这个场景；100017(3006)才是premiumClaimRule=1
        // 2026-12-03二次修正：原source='new'——实跑发现这个商户上新注册账号充值远超VIP1门槛
        // (累计429)却始终读不到VIP提升(间隔超1小时仍VIP0)，导致GetWeeklyCheckInData一直拿
        // msgCode=7024。用_tmp_oldMemberVipCheck3006.js专门验证过：老会员(GetPageList本来就
        // 报告vipLevel=1/3)用同一套接口完全正常(能查到activityId=100017)——问题只出在"新注册
        // 账号的VIP从0提升"这条路径上，和100017活动本身的VIP匹配逻辑无关。改成'old'直接捶一个
        // 已经是VIP1的老会员，绕开这条有问题的升级路径，不影响D08/D09a本身要验证的"充值加赠
        // 领取规则"（那是todayRecharge当日充值门槛，和VIP等级是两件独立的事）。
        source: 'old',
        targetVipLevel: 1, // 100017的targetDetail是VIP1-12，day1门槛也是VIP1，不需要充很高就能完整参与
        note: '100017(3006)是premiumClaimRule=1(只能领最高档)，验证D08/D09a：当日充值一次性跨越多档阈值，应该只能领最高已达档，不能把低档也领一遍'
    },
    {
        role: 'premiumAllTiers',
        nameCn: '充值加赠-都可领模式账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 6,
        note: '100016本身premiumClaimRule=2(都可领)，这个账号是D09b/D13主力验证对象'
    },
    {
        role: 'expiredForfeit',
        nameCn: '过期作废对照账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 6,
        note: '某天签到后故意不领取/充值达标后不领，验证过24点后作废'
    },
    {
        role: 'noOperation',
        nameCn: '完全不操作对照账号',
        tenantId: '3004',
        source: 'old',
        targetVipLevel: 0, // 全程不参与，不需要VIP达标
        note: 'H08/H09统计基准，全程不操作'
    },
    {
        role: 'resignAllConditionGeneralGame',
        nameCn: '补签-全部达标+全体游戏验证账号',
        tenantId: '3006',
        // 2026-12-03二次修正：和premiumHighestOnly同样的问题——新注册账号累计充值15840(远超
        // VIP3门槛500，间隔超1小时)仍读不到VIP提升，改成'old'直接捶一个已是VIP3的老会员，
        // 详见premiumHighestOnly角色注释里的诊断过程。
        source: 'old',
        targetVipLevel: 3, // 100017的day6/7门槛是VIP3，充到VIP3保证全周都能正常签到
        note: '100017(3006) resign.condition=2(全部达标)+validBetLimitGame=[](全体游戏不限广商)，验证E05/E06/E17/E07：必须充值300且投注500(任意游戏)都达标才能补签成功，只满足一项应该被拒'
    },
    {
        role: 'resignFreeNoCondition',
        nameCn: '补签-免费模式验证账号',
        tenantId: '3007',
        source: 'old', // 不需要模拟充值/投注历史，复用老会员即可
        targetVipLevel: 5, // 100018的day7门槛是VIP5，这个商户VIP等级体系只到10
        note: '100018(3007) resign.condition=3(免费补签)，验证E03：不需要满足任何充值/投注条件，只要本周有漏签且补签次数(maxTimes=1)没用完，直接补签就应该成功'
    },
    {
        role: 'resignRace',
        nameCn: '并发补签竞态验证账号',
        tenantId: '3007',
        source: 'new', // 必须本周0签到、remainTimes=1未用过，新注册最干净
        targetVipLevel: 2, // 100018的day1/day2门槛VIP1、day3门槛VIP2，并发补的是day1+day2
        note: 'SW-E24：maxTimes=1，同一时刻并发补签day1+day2(http.batch)，只应成功1个，remainTimes不能被扣成负数/两次都成功'
    },
    {
        role: 'closeTimingOldMember',
        nameCn: '关闭生效时间点-老会员账号',
        tenantId: '3003',
        source: 'old',
        targetVipLevel: 3, // 100019的day6/7门槛是VIP3
        note: 'SW-G16~G18专用：活动开启期间持续正常签到，等后续天数对100019执行"关闭"操作后，验证这个已参与的老会员当天/次日是否还能正常签到领取（预期要到下周一才真正停止）'
    },
    {
        role: 'newUserAdmission',
        nameCn: '新用户准入测试账号',
        tenantId: '3003',
        source: 'new',
        targetVipLevel: 0,
        deferred: true, // 必须等100019真的被"关闭"之后才建这个账号(验证关闭后新用户准入被拦截)，不能提前建
        note: 'SW-G19专用：对应"活动关闭后才注册的新账号"，必须等100019被关闭、确认关闭生效后才建这个账号，不能提前建'
    }
];

export const ACTIVE_ROLES = ROLE_MATRIX.filter((r) => !r.deferred);
export const DEFERRED_ROLES = ROLE_MATRIX.filter((r) => r.deferred);

/**
 * 按商户过滤出当前这一轮要处理的角色（k6单进程只能绑定一个商户，seedAccounts.js按
 * 运行时传入的`-e TENANT_ID=`只建该商户自己的账号，4个商户要跑4次）。
 * @param {string|number} tenantId
 * @returns {object[]}
 */
export function getActiveRolesForTenant(tenantId) {
    return ACTIVE_ROLES.filter((r) => String(r.tenantId) === String(tenantId));
}
