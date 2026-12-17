# USDT提现限制("前N次提现禁用USDT")测试用例

对应验证脚本：[usdtWithdrawLimitVerify.js](./usdtWithdrawLimitVerify.js)
对应验证报告：[USDT_WITHDRAW_LIMIT_VERIFY_REPORT.md](./USDT_WITHDRAW_LIMIT_VERIFY_REPORT.md)

## 需求与口径

后台新增开关 `IsLimitUSDTWithdrawBySuccessCount`（走 `/api/RechargeWithdrawSetting/UpdateSetting`，
`settingKey=IsLimitUSDTWithdrawBySuccessCount`，`value1`=开关状态"0"/"1"，开启时还要带
`value2`=禁用次数N）。开启后，会员在**累计成功提现次数**达到 N 次之前，不能用 USDT
方式提现；达到 N 次后解除限制，此后无论再提现多少次都一直放行。开关默认关闭；开启时
N 默认为 1，后台页面标注"正整数，1-99"。

**口径确认**（均来自用户在需求评审阶段的明确澄清，不是本文档自行假设）：
- "累计成功提现次数"统计**全部提现渠道总和**，不是只统计 USDT 自己的历史提现次数。
- 只统计**"成功"(Pass)**状态的提现，审核中/已拒绝/已取消都不计入。
- 拦截既要在前端做 Toast 提示（文案：`USDT withdrawal is available after {N} successful
  withdrawals`），也要在服务端独立拦截，防止绕过前端直接调接口。

**服务端拦截响应**（2026-12-17 用户提供的真实网络面板截图确认，非本文档推测）：
```json
{ "code": 11, "data": null, "msgCode": 10070,
  "msg": "USDT withdrawal is available after {N} successful withdrawals" }
```

## 环境相关事实（实测确认，供编写/复跑用例时参考）

- 后台 `value2` 边界：实测只真正校验了"必须是正整数(>=1)"，`value2=100`（超过页面
  UI 标注的 1-99 上限）一样会被接受——这是环境/实现上的一个真实发现，已记录在验证
  报告里，不在本文档的用例判定范围内（测试用例按"后端应该拒绝超过99的值"设计，实测
  不符，结论是**开放问题**，不是脚本bug）。
- 本后台没有独立的 `Reject`/`Refuse`/`Deny` 接口（实测均为404）。"拒绝/取消"这个
  业务动作统一走 `CancelWithdrawOrder`，落地的 `withdrawState` 字段值叫 `"Reject"`。
  没有发现独立的 `"Failed"` 终态；刚提交未处理对应的是 `"Submitted"`。
- 提现最低金额：实测 100 会报 `msgCode=10023 Cannot less then min withdraw amount`，
  200 可以成功（BankCard、USDT 两个渠道都是如此）。
- 银行卡 `bankCode` 不能硬编码：固定值 `'INR10125'` 在当前环境会报 `msgCode=10010
  The bank code not exists`（银行字典会被后台改动），要用 `getBankCode()` 动态查询。

## 测试用例

### 一、后台配置项校验

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC1 | 开关默认状态 | 新环境/未配置过的状态下查询该设置 | 默认关闭 |
| TC2 | 开启开关，不传N | `value1="1"`，不传`value2` | 后端应拒绝或使用默认值1（本文档按"应使用默认值1"设计；若后端行为不同以实测报告为准） |
| TC3 | N边界值——下限 | `value1="1" value2="0"` 或 `value2="-1"` | 应拒绝（实测确认：确实拒绝，`msgCode:2034 The parameters do not meet the conditions`） |
| TC4 | N边界值——上限 | `value1="1" value2="100"`（超过UI标注的1-99） | 预期应拒绝；**实测结果为接受**（开放问题，见上文"环境相关事实"） |
| TC5 | N边界值——非整数 | `value2="1.5"` 或 `value2="abc"` | 应拒绝（实测确认：确实拒绝，同`msgCode:2034`） |
| TC6 | 关闭开关 | `value1="0"` | 成功，USDT提现不再受限 |

### 二、N=1核心规则（对应用户提供的真实截图场景）

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC7 | 0次成功，尝试USDT提现 | 全新会员，开关开启N=1，直接发起USDT提现 | 被拦截，`code:11 msgCode:10070`，文案`...after 1 successful withdrawals` |
| TC8 | 攒够1次成功后再试 | 用银行卡渠道走完一笔到Pass状态，再发起USDT提现 | 放行，`msgCode:0 Succeed` |

### 三、N=3边界覆盖

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC9 | 成功次数=0 | 开关开启N=3，全新会员直接USDT | 拦截，文案`...after 3 successful withdrawals` |
| TC10 | 成功次数=1 | 攒1次成功后再试 | 仍拦截 |
| TC11 | 成功次数=2 | 攒2次成功后再试 | 仍拦截 |
| TC12 | 成功次数=3（刚好达标） | 攒3次成功后再试 | 放行 |
| TC13 | 成功次数=4（超过N） | 达标后再成功1次，继续试USDT | 仍放行（一次性解除，不是只放行"第N+1次"这一次） |

### 四、开关关闭

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC14 | 开关关闭，0次成功 | 全新会员，开关设为关闭，直接USDT提现 | 正常放行，不受限制 |

### 五、只统计"成功"状态的口径校验

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC15 | 存在审核中(Submitted)记录 | 提交1笔提现但不审核（停留审核中），此时成功次数应仍为0，尝试USDT | 仍被拦截 |
| TC16 | 存在已拒绝(Reject)记录 | 把TC15那笔锁定后取消（落地状态Reject），尝试USDT | 仍被拦截 |
| TC17 | 存在已取消记录 | 同TC16——本环境"取消"与"拒绝"是同一个`CancelWithdrawOrder`接口、同一个`Reject`状态值，不是两条独立路径 | 仍被拦截（并入TC16验证） |
| TC18 | 真正达到Pass后 | 在TC15/16基础上，再真正走完一笔到Pass（第1笔成功） | 放行 |

### 六、绕过前端直接调接口

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC20 | 直接调WithdrawApply接口 | 不经过前端Toast提示逻辑，直接构造USDT提现请求 | 服务端依然独立拦截，返回`code:11 msgCode:10070` |
| TC21 | 响应格式精确比对 | 核对拦截响应的`code`/`msgCode`/`msg`文案与截图完全一致 | 完全一致 |

> 说明：本验证脚本全程都是直接调接口（不走前端UI），TC20/TC21 等价于脚本里所有
> `assertUsdtAttempt` 断言本身——脚本能跑通就是在验证"后端独立拦截"这件事。

### 七、其它渠道不受影响

| TC | 场景 | 步骤 | 预期结果 |
|----|------|------|----------|
| TC22 | USDT被拦截期间测银行卡 | 开关开启N=1，全新会员（USDT应被拦截），同时尝试银行卡提现 | 银行卡正常放行，不受USDT限制牵连 |
