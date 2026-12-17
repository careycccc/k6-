# USDT提现限制("前N次提现禁用USDT") · 邀请转盘提现入口测试用例

对应验证脚本：[usdtWithdrawLimitInviteWheelVerify.js](./usdtWithdrawLimitInviteWheelVerify.js)
对应验证报告：[USDT_WITHDRAW_LIMIT_INVITE_WHEEL_VERIFY_REPORT.md](./USDT_WITHDRAW_LIMIT_INVITE_WHEEL_VERIFY_REPORT.md)

本文档是对 [USDT_WITHDRAW_LIMIT_TESTCASES.md](./USDT_WITHDRAW_LIMIT_TESTCASES.md)（常规提现接口
`/api/Withdraw/WithdrawApply`）的需求补充，不是另一个独立需求——同一条"累计成功提现次数<N时
禁用USDT"规则，这里验证它在**第二个、独立的提现入口**上是否同样生效。

## 需求背景

2026-12-17 用户提供真实抓包证据：邀请转盘(Invited Wheel)活动在以下条件下，也存在一条独立的
USDT提现通道：

1. `GET /api/InvitedWheel/GetConfig` 查 `isInvitedWheelCashToMainWallet.value1`；
2. 若不等于`"0"`，调 `POST /api/InvitedWheel/UpdateConfig` 强制改成`"0"`（即"转盘奖金不自动转入
   主钱包，而是直接提现到外部钱包"这个分支）；
3. 绑定提现钱包；
4. 转盘攒钱（已有业务逻辑）；
5. 可提现金额足够后，调 `POST /api/Activity/SumitInvitedWheelWithdraw`，payload含
   `withdrawWalletInfo:{walletId, withdrawType:"USDT", withdrawCategoryId, withdrawPassword}`。

用户给出的真实响应，跟常规提现入口被拦截时**一字不差**：
```json
{ "data": false, "code": 11, "msgCode": 10070,
  "msg": "USDT withdrawal is available after 1 successful withdrawals" }
```

用户随后补充关键业务规则：通过邀请转盘提现到**银行卡**的订单，一开始会进入独立的"转盘出款审核"
队列（`auditState` 0/1=审核中，2=通过，3=拒绝；规则见
[withdrawAuditTestGuide.md](../activity/inviteTurntable/withdrawAuditTestGuide.md)），只有审核通过
的才会流入统一的提现订单池，之后走的就是和常规提现完全一样的逻辑。

## 验证范围（已与用户确认，AskUserQuestion 用户选择"只验证提交阶段的拦截/放行"）

**本脚本/本文档只验证"提交"这一步本身**：
- 0次成功提现时，通过邀请转盘提交USDT提现，提交动作本身应被拦截（`code:11 msgCode:10070`）。
- 达到N次成功提现后，再次通过邀请转盘提交USDT提现，提交动作本身应被放行（`code:0 msgCode:0`）。

**不在本次验证范围内**（已跟用户确认过边界，不是遗漏）：
- 提交成功之后，"转盘出款自动审核"（R1-R6拒绝规则+通过规则）能否最终判定`auditState=2`。
- 审核通过后的订单是否真的推进到提现订单池、状态变成`Pass`。
- 这条邀请转盘入口产生的成功记录是否计入"累计成功提现次数"这个全局计数。

这三项属于另一套已经独立验证过的业务规则（`auditVerify.js`/`auditG3Verify.js`等），不需要在本
脚本里重复验证。

## 环境相关事实（实测确认，供编写/复跑用例时参考）

- **邀请转盘提现到"外部钱包"(`IsInvitedWheelCashToMainWallet=0`)分支，在本次验证中实测发现订单
  提交成功后，长时间(实测观察超过4分钟)`auditState`仍停留在0(Pending Review)**，跟项目里已有的
  "提现到主钱包"分支(=1)60秒内大概率出结果的历史经验不一致。这是一个**环境事实记录**，不是本脚本
  验证范围内的断言失败，也不是结论——根因未深究（候选猜测包括：本轮下级未真实充值不满足通过规则、
  或"外部钱包"分支本身审核节奏/人工复核周期不同于"主钱包"分支），留待后续如需要再专项排查。
- `/api/Activity/SumitInvitedWheelWithdraw` 的`withdrawWalletInfo`是**嵌套对象**，项目底层签名
  工具(`SignatureUtil.calculateSignature`)只对payload**顶层**字段做字母序排序，不会递归排序嵌套
  对象内部字段；但后端对这个接口的签名校验要求嵌套字段本身也必须严格字母序
  (`walletId < withdrawCategoryId < withdrawPassword < withdrawType`)，否则报`msgCode:3
  "Wrong signature"`。`withdrawCategoryId`必须保持数字类型，转成字符串同样会导致签名校验失败。
- **邀请转盘的可提现余额不是"免费刷新"出来的**：旋转机会靠真实邀请下级换取（每成功邀请1个下级
  给2次旋转机会），只点一次"首次免费旋转"、不邀请任何下级也能拿到几百块账面余额，但这笔钱来自
  一次性的"首次邀请奖励"通道，不是业务设计上合法的转盘余额——用这种钱去提交第二次提现会报
  `msgCode:7050 "Insufficient balance"`（哪怕提交金额远小于账面显示余额），污染USDT限制本身的
  验证结果。正确判断"是否满足提现条件"的官方口径是 `totalPrizeAmount === userWheelAmount`（代表
  "赚到的奖金已经全部旋转到账，没有攒着没转的次数"），不是单纯比较金额数字大小。

## 测试用例

| 编号 | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC1 | 配置切换 | 后台将`IsInvitedWheelCashToMainWallet`从默认值改为`"0"` | 配置切换成功，后续提现走"外部钱包"分支 |
| TC2 | 0次成功，提交USDT提现 | 全新会员，开关开启N=1，通过真实邀请下级+充值攒够可提现转盘余额后，走邀请转盘入口提交USDT提现 | 被拦截，`code:11 msgCode:10070`，文案`USDT withdrawal is available after 1 successful withdrawals`，与用户提供的真实抓包完全一致 |
| TC3 | 攒够N次成功后再试 | 用银行卡渠道（常规提现入口）走完N笔到Pass状态，再通过邀请转盘入口提交USDT提现 | 放行，`code:0 msgCode:0` |
| TC4 | 跨入口累计计数 | TC3里累计的N次成功，全部来自常规提现入口（银行卡渠道），不是邀请转盘入口自己攒的 | 依然放行，证明"累计成功提现次数"是全渠道统一计数，不是按入口分别计数（与`USDT_WITHDRAW_LIMIT_TESTCASES.md`已验证的口径一致，这里是跨入口角度的交叉验证） |
| TC5 | 外部钱包分支的审核时效(环境事实，非断言) | TC2的拦截响应之外，若有提交成功的订单，持续轮询其`auditState` | 实测观察4分钟以上仍为0(Pending Review)，记录为环境事实，不计入PASS/FAIL判定 |

> 说明：TC1-TC4 的真实断言点都在脚本的两段`clickWheelWithdrawToExternalWallet`调用及其返回值
> 校验里（对应脚本注释里的"断言1"/"达到N次后应放行"）；TC5 是本次探索过程中记录下来的环境
> 观察，脚本本身不对其做PASS/FAIL判定。
