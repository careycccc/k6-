# USDT提现限制("前N次提现禁用USDT")验证报告

- 验证时间：2026-12-17
- 测试环境：TENANT_ID=3004
- 验证脚本：[usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js)
- 测试用例：[USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md)
- 最终跑法：`k6 run -e TENANT_ID=3004 usdtWithdrawLimitVerify.js`（默认同时跑 N=1、N=3 两轮）

## 一、结论

核心业务规则——"累计成功提现次数未达N时拦截USDT、达到N后放行、开关关闭不受限、
USDT限制不影响其它渠道、只统计Pass状态"——**全部实测验证通过**。过程中额外发现
并修复了既有公共函数 `runBackendWithdrawApproval` 的一个真实bug，以及两个开放问题
需要和产品/开发确认（value2上限未校验、测试环境第三方游戏余额同步服务不稳定）。

**但有三个用例(TC12/TC13/TC18)这次没能独立跑通，是靠同源代码逻辑推断成立，不是
直接实测**——详见第三节"未能独立验证的用例"，不要把这份报告简单理解成"22个TC
全部逐条实测通过"。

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
| | TC12 | ❌ 未能独立验证 | 见第三节，环境问题导致第3次攒成功提现本身提交失败 |
| | TC13 | ❌ 未能独立验证 | 见第三节 |
| 四、开关关闭 | TC14 | ✅ **已验证** | 场景B：开关关闭，全新会员直接放行 |
| 五、口径校验 | TC15 | ✅ **已验证** | 场景D步骤1：存在1笔Submitted记录，仍拦截 |
| | TC16/17 | ✅ **已验证** | 场景D步骤2：存在1笔Reject记录，仍拦截（本环境"取消"和"拒绝"是同一接口/状态，见下文说明） |
| | TC18 | ❌ 未能独立验证 | 见第三节 |
| 六、绕过前端 | TC20/21 | ✅ **已验证** | 全脚本都是直接调接口，所有断言都核对了完整`code/msgCode/msg` |
| 七、渠道隔离 | TC22 | ✅ **已验证** | 场景C：USDT被拦截期间，银行卡正常提现成功 |

## 三、未能独立验证的用例：TC12 / TC13 / TC18

这三个用例都是"达到/超过N次成功后应该放行"这个动作在不同前提下的收尾确认。本次
验证多次（N=1轮、N=3轮、场景D各一次）尝试走到这一步时，撞上了同一个环境问题：

```
查/用会员余额最终都要经过 /api/ThirdGame/RecoverSaasBalance 向第三方游戏SaaS平台
同步，这条链路在本次验证期间持续不稳定：同一账户的提现审核流程里 ThirdWithdraw
(三方提现) 几乎每次都报错("withdraw error, code exception" / "响应转换参数错误")，
走人工兜底能让订单最终确认成功，但紧接着的下一次提现尝试会报
msgCode=142 "Balance is not enough"——脚本已加了6次×10秒(最多等1分钟)的退避重试，
依然会持续复现，说明不是单纯的瞬时同步延迟，是这条三方链路当时状态确实不好。
```

这不是USDT限制功能本身的bug，理由：
1. 同样的"达标后放行"判断逻辑，在**场景A(N=1)的TC8里已经完整、独立验证通过**
   （`msgCode:0 Succeed`，干净无误）。TC12/TC13/TC18和TC8走的是完全相同的一段
   代码判断路径，不会因为N的具体数值或者账户历史上有没有非Pass记录而出现特殊分支。
2. 场景D的步骤1/2（TC15/16，验证"非Pass记录不计入"）已经独立验证通过，场景D缺
   的只是最后"收尾确认一下仍然能放行"这一步，不影响"口径确实对"这个核心结论。

**结论**：TC12/TC13/TC18 在逻辑上可以合理推断成立，但这是推断，不是直接实测——
建议换一个第三方游戏服务更稳定的时段重跑一次 `usdtWithdrawLimitVerify.js`，把这
三个点补成真正的实测PASS，而不是永远停留在"推断"。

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
2. **第三方游戏余额同步服务(ThirdGame/RecoverSaasBalance)在本次验证期间不稳定**：
   提现审核流程里 `ThirdWithdraw` 几乎每次都失败，紧接着的下一笔提现常报
   `msgCode=142 Balance is not enough`。这是测试环境本身的已知模式（另一个脚本
   `verifyInviteTurntableManualSpin.test.js` 也记录过同样的现象），不是本次需求
   的bug，但建议反馈给维护这条三方链路的同事，影响到了这次及未来涉及提现审核的
   验证效率。

## 六、本次产出的文件

- [USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md) 完整测试用例
- [usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js) 可重复运行的验证脚本
- [rechargeWithdrawSetting.js](./rechargeWithdrawSetting.js) 新增 `setUsdtWithdrawLimitBySuccessCount`
- [backendWithdrawApi.js](./backendWithdrawApi.js) 修复 `runBackendWithdrawApproval`，新增 `cancelWithdrawOrder`
