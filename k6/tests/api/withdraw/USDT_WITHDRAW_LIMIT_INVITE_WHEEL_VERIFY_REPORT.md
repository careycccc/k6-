# USDT提现限制("前N次提现禁用USDT") · 邀请转盘提现入口验证报告

- 验证时间：2026-12-17
- 测试环境：TENANT_ID=3004
- 验证脚本：[usdtWithdrawLimitInviteWheelVerify.js](./usdtWithdrawLimitInviteWheelVerify.js)
- 测试用例：[USDT_WITHDRAW_LIMIT_INVITE_WHEEL_TESTCASES.md](./USDT_WITHDRAW_LIMIT_INVITE_WHEEL_TESTCASES.md)
- 关联主需求：[USDT_WITHDRAW_LIMIT_VERIFY_REPORT.md](./USDT_WITHDRAW_LIMIT_VERIFY_REPORT.md)（常规提现接口`/api/Withdraw/WithdrawApply`）
- 最终跑法：`k6 run -e TENANT_ID=3004 -e N=1 usdtWithdrawLimitInviteWheelVerify.js`，连续跑2次结果一致

## 一、结论

用户补充发现的第二个USDT提现入口——邀请转盘(Invited Wheel)在`IsInvitedWheelCashToMainWallet=0`
（提现到外部钱包而非主钱包）分支下的`/api/Activity/SumitInvitedWheelWithdraw`接口——**同样遵守
"累计成功提现次数<N时禁用USDT"这条规则**，提交阶段的拦截/放行行为与常规提现入口完全一致，
与用户提供的真实抓包证据一致。按用户确认的范围（见下文"二、验证范围"），仅验证"提交"这一步本身，
不涉及提交之后独立的"转盘出款自动审核"流程。

过程中发现并修复了该接口独有的一个真实bug：嵌套payload字段的签名排序要求（见第四节）。

## 二、验证范围（AskUserQuestion，用户选择"只验证提交阶段的拦截/放行(推荐)"）

| 范围 | 是否本次验证 |
|------|------|
| 0次成功时提交USDT提现应被拦截 | ✅ 验证 |
| 达到N次成功后提交USDT提现应被放行 | ✅ 验证 |
| "转盘出款自动审核"能否最终判定通过(`auditState=2`) | ❌ 不验证（另一套已独立验证的规则，见`auditVerify.js`） |
| 审核通过后订单是否推进到提现订单池、状态变Pass | ❌ 不验证（同上） |
| 邀请转盘入口的成功记录是否计入全局"累计成功提现次数" | ⚠️ 间接验证（见下方TC4说明——本次N次成功全部来自银行卡渠道攒出来，邀请转盘入口自己的提交从未推进到Pass，因此没有产生可用于反向验证"邀请转盘入口自己的成功是否计数"的独立样本；这一项仍是环境限制下的未覆盖点，不等同于"已验证不计数"） |

## 三、用例覆盖情况总表

| TC | 结果 | 证据 |
|----|----|------|
| TC1 | ✅ **已验证** | `ensureWheelConfigExternal`成功将`IsInvitedWheelCashToMainWallet`设为`'0'` |
| TC2 | ✅ **已验证** | 0次成功时提交，`code=11 msgCode=10070 msg="USDT withdrawal is available after 1 successful withdrawals"`，连续2次独立运行结果一致 |
| TC3 | ✅ **已验证** | 攒够N=1次成功（银行卡渠道走完整提交+后台审核）后再提交，`code=0 msgCode=0 msg="Succeed"`，连续2次独立运行结果一致 |
| TC4 | ⚠️ 部分验证 | 证明了"全渠道统一计数"这个方向（银行卡渠道攒的次数能解除邀请转盘入口的USDT限制），但未能反向验证"邀请转盘入口自己的USDT提现一旦真正到Pass，是否也会计入该计数"——因为本次验证范围内邀请转盘入口的USDT提交从未真正流转到Pass（见第五节环境事实） |
| TC5 | 📝 环境事实，非PASS/FAIL判定 | 邀请转盘→外部钱包分支下，提交成功的订单持续轮询观察4分钟以上`auditState`仍为0(Pending Review) |

## 四、发现并修复的真实bug

### 4.1 `SumitInvitedWheelWithdraw`嵌套字段签名排序

**现象**：按"直觉顺序"(`walletId, withdrawType, withdrawCategoryId, withdrawPassword`)构造
`withdrawWalletInfo`嵌套对象发起请求，始终返回`msgCode:3 "Wrong signature"`。

**根因**：项目底层签名工具`SignatureUtil.calculateSignature`（`k6/libs/utils/signature.js`）只对
payload**顶层**字段做字母序排序后再签名，不会递归排序嵌套对象内部字段；但这个接口后端对嵌套字段
本身也要求严格字母序(`walletId < withdrawCategoryId < withdrawPassword < withdrawType`)才能通过
签名校验，这是现有所有其它项目接口都没有暴露出来过的一个隐藏要求（因为没有其它接口在顶层payload
里带这种多字段嵌套对象）。另外确认`withdrawCategoryId`必须保持数字类型，转字符串同样会导致签名
校验失败。

**定位方法**：没有依赖本地重算历史抓包hash做比对（那样做不出任何结论——历史抓包来自真实生产
客户端，签名实现和密钥都无从验证），而是针对测试环境发起真实的活请求，用不同payload变体直接观察
服务端的真实响应，分离出`msgCode:3`(签名错) vs `msgCode:502`(业务错，签名已通过)两种不同失败，
反推出正确的字段顺序组合。

**修复**：[inviteTurntableApi.js](../activity/inviteTurntable/inviteTurntableApi.js) 新增的
`clickWheelWithdrawToExternalWallet`函数，payload里`withdrawWalletInfo`严格按字母序构造字段，
并在函数注释里完整记录了这个踩坑过程，避免后续维护者"顺手"把字段顺序改回看起来更直觉的写法。

## 五、开放问题/环境事实（记录，不要求本次解决）

1. **邀请转盘→外部钱包分支的"转盘出款审核"疑似迟滞**：实测提交成功的订单持续等待超过4分钟
   `auditState`仍为0(Pending Review)，跟项目里已验证过的"提现到主钱包"分支(=1)60秒内大概率出
   结果的历史经验不一致。根因未深究（按用户确认的验证范围，这不属于本次需要解决的问题），候选
   猜测：(a) 测试账号邀请的下级未产生足够真实充值，触发了`auditG3Verify.js`里记录的"通过规则"
   判定延迟或未命中；(b) "外部钱包"分支本身的审核节奏/人工复核周期跟"主钱包"分支不同。如果后续
   有实际业务需要（比如要验证这条入口的提现真的能走到账），需要专项排查这一点。
2. **TC4的反向验证缺口**：由于上述1，本次验证未能拿到一个"邀请转盘入口自己提交的USDT提现真正
   推进到Pass"的真实样本，因此无法反向验证这类成功记录是否也会计入全局"累计成功提现次数"。目前
   只验证了"银行卡渠道攒的次数能解除邀请转盘入口的USDT限制"这一个方向。

## 六、本次产出的文件

- [USDT_WITHDRAW_LIMIT_INVITE_WHEEL_TESTCASES.md](./USDT_WITHDRAW_LIMIT_INVITE_WHEEL_TESTCASES.md) 完整测试用例
- [usdtWithdrawLimitInviteWheelVerify.js](./usdtWithdrawLimitInviteWheelVerify.js) 可重复运行的验证脚本
- [inviteTurntableApi.js](../activity/inviteTurntable/inviteTurntableApi.js) 新增
  `clickWheelWithdrawToExternalWallet`（含签名排序bug修复）
