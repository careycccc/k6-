# USDT提现限制("前N次提现禁用USDT")验证报告

- 验证时间：2026-12-17
- 测试环境：TENANT_ID=3004
- 验证脚本：[usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js)
- 测试用例：[USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md)
- 最终跑法：`k6 run -e TENANT_ID=3004 usdtWithdrawLimitVerify.js`（默认同时跑 N=1、N=3 两轮）
- 需求补充：同一条规则在邀请转盘提现入口(`/api/Activity/SumitInvitedWheelWithdraw`)上的验证，
  见 [USDT_WITHDRAW_LIMIT_INVITE_WHEEL_VERIFY_REPORT.md](./USDT_WITHDRAW_LIMIT_INVITE_WHEEL_VERIFY_REPORT.md)

## 一、结论

核心业务规则——"累计成功提现次数未达N时拦截USDT、达到N后放行、达标后无论再提现
多少次都一直放行、开关关闭不受限、USDT限制不影响其它渠道、只统计Pass状态"——
**全部实测验证通过**，含TC12/TC13/TC18这三个最初多次卡在环境问题上、后来定位根因
并修复后补成真实测的用例（见第三节）。过程中额外发现并修复了既有公共函数
`runBackendWithdrawApproval` 的一个真实bug，以及一个开放问题需要和产品/开发确认
（value2上限未被后端校验）。

**2026-12-17补充：已在TENANT_ID=3101这个UAT租户上重新完整验证一遍，结论同样
全部通过**（见第七节"多租户(3101)验证记录"）。这次切换到3101后脚本一开始反复
报错、也跑不出任何总结/报告，排查后发现是3101这个环境独有的3个真实环境/代码
缺陷共同导致的（详见第四节4.3/4.4/4.5），均已修复，且已用3004回归测试确认
修复对原有环境零行为影响。

## 二、用例覆盖情况总表

| 章节 | TC | 结果 | 证据 |
|------|----|----|------|
| 一、后台配置项 | TC1 | ⚪ 未测 | 默认状态未在本次脚本里断言 |
| | TC2 | ⚪ 未测 | 不传value2的行为未测 |
| | TC3 | ✅ 已验证(独立探针) | `value2<1`被拒绝，`msgCode:2034` |
| | TC4 | ⚠️ 开放问题 | `value2=100`（超过UI的1-99上限）**被接受**，不符合预期 |
| | TC5 | ✅ 已验证(独立探针) | `value2`非整数被拒绝，同`msgCode:2034` |
| | TC6 | ✅ 已验证 | 场景B里开关能成功设为关闭 |
| 二、N=1核心规则 | TC7 | ✅ **已验证** | 场景A(N=1)：0次成功时拦截，`code:11 msgCode:10070` |
| | TC8 | ✅ **已验证** | 场景A(N=1)：达到1次成功后放行，`msgCode:0 Succeed` |
| 三、N=3边界 | TC9 | ✅ **已验证** | 场景A(N=3)：0次成功时拦截 |
| | TC10 | ✅ **已验证** | 场景A(N=3)：1次成功时仍拦截 |
| | TC11 | ✅ **已验证** | 场景A(N=3)：2次成功时仍拦截 |
| | TC12 | ✅ **已验证** | 场景A(N=3)：成功次数=3(刚好达标)，`msgCode:0 Succeed` |
| | TC13 | ✅ **已验证** | 场景A(N=1)成功次数=2、场景A(N=3)成功次数=4，均`msgCode:0 Succeed`——达标后不是只放行一次，持续放行 |
| 四、开关关闭 | TC14 | ✅ **已验证** | 场景B：开关关闭，全新会员直接放行 |
| 五、口径校验 | TC15 | ✅ **已验证** | 场景D步骤1：存在1笔Submitted记录，仍拦截 |
| | TC16/17 | ✅ **已验证** | 场景D步骤2：存在1笔Reject记录，仍拦截（本环境"取消"和"拒绝"是同一接口/状态，见下文说明） |
| | TC18 | ✅ **已验证** | 场景D步骤3：存在Submitted+Reject历史记录时，真正攒够1次Pass后放行，`msgCode:0 Succeed` |
| 六、绕过前端 | TC20/21 | ✅ **已验证** | 全脚本都是直接调接口，所有断言都核对了完整`code/msgCode/msg` |
| 七、渠道隔离 | TC22 | ✅ **已验证** | 场景C：USDT被拦截期间，银行卡正常提现成功 |

## 三、TC12/TC13/TC18 的排查历程（最初多次失败，后定位根因并修复）

这三个用例都是"达到/超过N次成功后应该放行"这个动作的收尾确认，最初验证时反复
撞上两个独立的环境问题，排查过程本身也是有价值的技术记录，保留在这里：

**问题1：`msgCode=142 "Balance is not enough"`，一度被误判为"第三方同步延迟"。**
最初的归因（类比另一个脚本`verifyInviteTurntableManualSpin.test.js`里"充值后
立刻投注会报同样的msgCode"这个现象）是"瞬时同步延迟，等一下就好"，加了6次×10秒
退避重试后依然持续复现，说明这个归因是错的——真正原因是本次验证流程里存在"提交
→取消"这类会让主钱包余额反复扣减/退回的操作序列，加上`ThirdWithdraw`几乎每次
都失败、走人工兜底确认，多轮操作下来会员的真实可提现余额确实会被消耗到不足以
支撑下一笔提现。**修复**：改成遇到142时调用`getAccountBalance()`（内部会调用
`/api/ThirdGame/RecoverSaasBalance`）查一次真实余额，不够就立即补一笔充值再重试，
而不是单纯等待（`ensureSufficientBalance`函数）。

**问题2：`runBackendWithdrawApproval`报"未找到待审核订单"。**
排查后发现不是状态命名差异导致的（直接用`GetWithdrawLockPageList`试探过，不传
`withdrawState`、传`"Wait"`、传`"Submitted"`结果一样，都能查到这笔订单）——单纯
是时序问题：USDT提现刚提交成功，订单还没来得及同步进查询索引，紧跟着立刻查就是
查不到。**修复**：在"达标放行"断言成功后、调用`runBackendWithdrawApproval`前加
`sleep(5)`，给索引同步留出时间。

两个问题都修复后，重新完整跑一次，TC12/TC13/TC18 全部拿到干净的实测PASS（见
第二节表格），不再需要靠"同源代码逻辑推断"去补这三个点。

## 四、发现并修复的真实bug

### 4.1 `runBackendWithdrawApproval` 的"跳过步骤5"bug

**现象**：三方提现(`ThirdWithdraw`)失败、走人工确认(`ArtificialConfirmWithdrawOrder`)
兜底成功后，原代码直接返回`true`并"跳过步骤5"。实测发现这样处理后，订单的
`withdrawState`会永远停留在`"Submitted"`，不会变成最终的`"Pass"`。

**根因**：人工确认成功只代表三方出款动作已经完成，不代表订单的生命周期状态字段
已经被推进到Pass；还要再调一次`ConfirmWithdrawOrder`（原步骤5）才会真正变成Pass。

**修复**：[backendWithdrawApi.js](./backendWithdrawApi.js) 的 `runBackendWithdrawApproval`
现在走人工兜底分支后也会继续调用`ConfirmWithdrawOrder`，不再跳过。此函数被多个既有
脚本复用，修复后它们都会受益于更准确的"真正到账"判定。

### 4.2 拒绝/取消提现的真实接口

实测确认本后台没有独立的`Reject`/`Refuse`/`Deny`接口（均返回404），"拒绝/取消"
这个业务动作统一走 `CancelWithdrawOrder`，落地的 `withdrawState` 值叫 `"Reject"`。
已在 [backendWithdrawApi.js](./backendWithdrawApi.js) 补充 `cancelWithdrawOrder` 封装。

### 4.3 人工充值接口`data=13001`假成功（2026-12-17在3101上发现）

**现象**：切到TENANT_ID=3101后，`manualRecharge`（调`/api/ArtificialRechargeRecord/
ArtificialRecharge`）连续5次独立请求**100%必现**返回`{code:0,msgCode:0,
msg:"Succeed",data:13001}`，外层看起来完全正常，但后台`GetUserDetail`查询确认
`totalRechargeCount:0 totalRechargeAmount:0`——钱根本没有真正入账。不是偶发网络
抖动，是这个环境下该接口本身的系统性问题。

**根因**：这跟项目里[addWalletApi.js:375](./addWalletApi.js)已经记录过的"后台
`AddUserWallet`返回`msgCode=0、data=13001`但不落库"是**同一类已知的后台静默
失败占位模式**（`data=13001`在多个管理员写操作接口上复用，含义待和后端确认，
推测是某种通用的"未处理"内部标记码）。更深一层的代码bug在`manualRecharge.js`：
`sendRequest`最终返回的是`parsedBody.data`本身而不是完整响应体，`data=13001`这个
裸数字没有`msgCode`/`code`属性，导致`manualRecharge.js`走到"可能是data对象"的
无条件成功兜底分支（第75-89行），把这种情况也误判为充值成功。

**修复**：`usdtWithdrawLimitVerify.js`和`usdtWithdrawLimitInviteWheelVerify.js`的
`ensureSufficientBalance`改为：人工充值后用`getAccountBalance`实查余额确认是否
真的变化了，没有生效就降级走`frontendRecharge`（前台真实充值，走LocalUSDT等
本地模拟通道，实测在3101上可行）兜底，不再只信`manualRecharge`自己返回的
`success`字段。**没有修改`manualRecharge.js`本身**（这是被多处复用的公共文件，
参照项目里`freeWeeklySuite/TESTCASES.md`已有先例的处理方式，只在本次两个脚本
内局部规避，是否要根治这个公共函数待产品/开发确认）。

### 4.4 `runBackendWithdrawApproval`"无可用三方通道"场景未降级（2026-12-17在3101上发现）

**现象**：3101这个租户下`GetCanWithdrawChannelByOrder`返回空通道列表（环境没有
配置任何三方出款通道），原代码在这一步直接`return false`终止整个审核流程，没有
机会走第4步"三方提现失败→人工确认出款"这条已有的降级路径——导致这类环境下
提现订单永远卡在无法推进到Pass，首次验证时这个bug还导致场景D被"提前结束"但
脚本汇总逻辑误判成了PASS（假阳性，因为`results.every()`只统计已经跑完的断言点）。

**修复**：[backendWithdrawApi.js](./backendWithdrawApi.js)的`runBackendWithdrawApproval`
现在"无可用三方通道"时也会跳过步骤4、直接走人工确认出款降级分支，跟"三方提现
失败"走完全相同的兜底逻辑。

### 4.5 两个脚本的k6默认10分钟执行上限腰斩（2026-12-17在3101上发现）

**现象**：3101这类需要频繁走前台兜底充值（遍历多个渠道+多次重试）的较慢环境下，
默认`N_LIST='1,3'`两轮边界扫描+B+C+D场景累计耗时超过了k6对`{vus,iterations}`
这种写法隐式使用的per-vu-iterations executor默认`maxDuration:10m`，脚本被强制
中断（`0 complete and 1 interrupted iterations`），完全看不到任何总结/PASS/FAIL
输出——这正是"脚本跑了很久却没有产出任何报告"这个现象的真实原因，不是业务逻辑
卡死或脚本挂起。

**修复**：两个脚本的`options`都改为显式声明`scenarios`，把`maxDuration`调大到
`30m`。

## 五、开放问题（需要产品/开发确认）

1. **value2 上限未被后端校验**：后台页面标注"正整数，1-99"，实测后端只校验了
   "必须是正整数(>=1)"，`value2=100`一样会设置成功。需要确认这是UI-only的软限制
   还是应该在后端也补上硬校验。
2. **`data=13001`这个"假成功"占位码的确切含义**：目前只确认了现象（外层
   `code:0 msgCode:0 msg:Succeed`但实际没有生效）和复现条件（3101这个环境下
   `ArtificialRecharge`接口100%必现），不清楚后端内部`13001`具体代表哪种失败
   原因（比如"该租户未开通此功能"/"参数校验失败但没有走正常错误码分支"等），
   也不确认是否所有管理员写操作接口都共用这同一个占位码。需要和开发确认。
3. **是否要根治`manualRecharge.js`本身**：本次只在两个USDT限制验证脚本内局部
   规避了`data=13001`假成功问题（见4.3），没有修改这个被多处复用的公共文件，
   跟`freeWeeklySuite`那次调查时的处理方式一致——是否要在公共文件层面统一修复
   （比如`sendRequest`在`data`是裸数字/非预期类型时不要直接返回裸数字、或者
   `manualRecharge.js`增加对这种情况的业务层校验），待产品/开发决定。

## 六、多租户(3101)验证记录

**测试环境**：TENANT_ID=3101（UAT租户，域名风格与3004明显不同，充值/提现相关
三方通道大多未配置，仅本地模拟通道`LocalUSDT`等可用）
**跑法**：`k6 run -e TENANT_ID=3101 usdtWithdrawLimitVerify.js`（默认N=1、N=3两轮）
**结果**：5个场景、13个断言点，**全部真实PASS**（会员ID/手机号均为本次运行
实际生成，可用于复查后台记录；每个场景独立使用全新会员，避免相互污染）

| 会员ID(userId) | 手机号 | 场景/用例 | 预期结果 | 实际结果 | 判定 |
|------|------|------|------|------|------|
| 113997 | 919579009704 | 场景A(N=1)：成功次数=0时提USDT | 拦截 | `code=11 msgCode=10070 msg="...after 1 successful withdrawals"` | ✅ PASS |
| 113997 | 919579009704 | 场景A(N=1)：成功次数=1(已达N=1)时再提USDT | 放行 | `code=0 msgCode=0 msg="Succeed"` | ✅ PASS |
| 113998 | 919727014354 | 场景A(N=3)：成功次数=0时提USDT | 拦截 | `msgCode=10070 msg="...after 3 successful withdrawals"` | ✅ PASS |
| 113998 | 919727014354 | 场景A(N=3)：成功次数=1时提USDT | 拦截 | `msgCode=10070` | ✅ PASS |
| 113998 | 919727014354 | 场景A(N=3)：成功次数=2时提USDT | 拦截 | `msgCode=10070` | ✅ PASS |
| 113998 | 919727014354 | 场景A(N=3)：成功次数=3(已达N=3)时提USDT | 放行 | `msgCode=0 msg="Succeed"` | ✅ PASS |
| 113999 | 919926028528 | 场景B：开关关闭，全新会员直接提USDT | 放行 | `msgCode=0 msg="Succeed"` | ✅ PASS |
| 114000 | 919978036788 | 场景C：开关开启N=1，全新会员提USDT | 拦截 | `msgCode=10070` | ✅ PASS |
| 114000 | 919978036788 | 场景C：同期提银行卡(不应受USDT限制牵连) | 放行 | `msgCode=0` | ✅ PASS |
| 114001 | 918089045980 | 场景D：存在1笔Submitted(审核中)记录时提USDT | 拦截 | `msgCode=10070` | ✅ PASS |
| 114001 | 918089045980 | 场景D：存在1笔Reject(已拒绝)记录时提USDT | 拦截 | `msgCode=10070` | ✅ PASS |
| 114001 | 918089045980 | 场景D：真正攒够1次Pass后提USDT | 放行 | `msgCode=0 msg="Succeed"` | ✅ PASS |

**排查到最终通过的完整过程**：第一次尝试时脚本反复报`msgCode=142 Balance is
not enough`、最后连总结都没打印出来——依次定位并修复了4.3(人工充值假成功)、
4.4(审核通道无降级)、4.5(10分钟执行上限腰斩)这三个真实问题后，才拿到以上这份
干净的完整结果。修复后额外用TENANT_ID=3004跑了一次N=1场景的回归测试（场景
A/B/C/D共4个断言全部PASS，含"超过N次仍放行"复核点），确认这些修复对原本就
验证通过的3004环境零行为影响。

## 七、本次产出的文件

- [USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md) 完整测试用例
- [usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js) 可重复运行的验证脚本
- [rechargeWithdrawSetting.js](./rechargeWithdrawSetting.js) 新增 `setUsdtWithdrawLimitBySuccessCount`
- [backendWithdrawApi.js](./backendWithdrawApi.js) 修复 `runBackendWithdrawApproval`，新增 `cancelWithdrawOrder`，
  本次新增"无可用三方通道"降级分支
