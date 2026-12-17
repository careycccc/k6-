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

## 五、开放问题（需要产品/开发确认）

1. **value2 上限未被后端校验**：后台页面标注"正整数，1-99"，实测后端只校验了
   "必须是正整数(>=1)"，`value2=100`一样会设置成功。需要确认这是UI-only的软限制
   还是应该在后端也补上硬校验。

## 六、本次产出的文件

- [USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md) 完整测试用例
- [usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js) 可重复运行的验证脚本
- [rechargeWithdrawSetting.js](./rechargeWithdrawSetting.js) 新增 `setUsdtWithdrawLimitBySuccessCount`
- [backendWithdrawApi.js](./backendWithdrawApi.js) 修复 `runBackendWithdrawApproval`，新增 `cancelWithdrawOrder`
