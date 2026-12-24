# 验证/判定类脚本命名规约

> 2026-12-23 起生效。配套改造见同目录下 `testAssert.js`（断言+结构化记录）、
> `testDataMarker.js` + `testDataCleanup.js`（测试数据出厂标记/识别）。

## 规约

**所有"验证/判定类"脚本（职责是判断"这个行为对不对"，而不是单纯生成数据）统一用
`*.test.js` 后缀命名。**

选 `*.test.js` 而不是 `*Verify.js`/`verify*.js`/`audit*.js`/`probe*.js`，是因为改造前
统计全项目 474 个文件里 `*.test.js` 已经有 141 个（远多于 `*Verify.js` 的 40 个），且
`*.test.js` 更贴近行业惯例（Jest/Mocha 等测试框架的默认约定）。

**不受此规约约束的文件类型**（保持各自现有命名习惯即可，不用强行套 `.test.js`）：
- 造数脚本（`create*.js`）—— 职责是生成数据，不是判定对错。
- 入口/驱动脚本（`run*.js`、各 `options.scenarios` 编排脚本）—— 编排层，判定逻辑应
  该在它调用的子模块里，不在它自己身上。
- `lib/`、`common/` 目录下的辅助模块 —— 本来就不是独立运行的脚本。

## 存量重命名执行规范（必须遵守，否则会破坏 scriptHub 引用）

1. 用 `git mv` 重命名，不要删除重建（保留 git 历史）。
2. 重命名后，必须 Grep 全项目搜索旧文件名/旧路径的引用点，逐一同步更新：
   - 其它脚本里的 `import ... from '.../旧文件名'`
   - `scriptHub/` 的脚本注册表（45 个已注册脚本，是最高风险点）
   - `README`/文档里对该脚本相对路径的提及
3. 改完一批后：
   - 对改动文件跑 `node --input-type=module --check` 语法检查
   - 在 scriptHub 页面（localhost:4600）确认脚本仍能被正常列出、正常运行
   - 有代表性的文件额外用 k6 实跑一次，对照日志确认行为未变

## 存量重命名进度跟踪

> 按业务目录分批推进，完成一批在这里打勾并写上日期，方便随时查看整体进度。
> 这是一个长期、可以分批慢慢做的改造，不要求一次性做完，但要求最终 100% 覆盖。

- [x] champion（2026-12-23）：本目录内没有需要重命名的"验证/判定类"文件——
      `createChampion.js`/`createChampion_dispatch.js` 是造数+驱动脚本（已按规则排除在
      命名规约外），只补了基础健康检查 `check()`；无自由字段，造了
      `identifyChampionTestData.js` 作为永久的只读候选识别工具（见文件内注释）。
      `champion.test.js`（实际是数据聚合 helper，不是判定脚本，名不副实）和
      `adminlogin.test.js` 的"名不副实"问题是跨项目共性模式，记入后续专项命名清理，
      不在本批处理。⚠️ 本批过程中发现 `createChampion_dispatch.js` 不是幂等的——
      实跑时未触发预期的 6026 拒绝，反而真造出了1条重复记录，已在该文件头和
      `identifyChampionTestData.js` 注释里写明风险，后续批次严禁为了"验证改动"而
      投机式重跑任何造数 dispatch 脚本。
- [x] inmail（2026-12-23）：目录内3个文件都是造数/驱动类，没有真正的判定类脚本——
      `createInmail.js`（阶段1试点已加 `markTitle` 标记标题/内容字段，本批补了3处
      `check()` 基础健康检查：Add/GetPageList/UpdateState 三个请求点）、
      `createInmail_dispatch.js`（自动登录版驱动脚本）、`test_createInmail.js`
      （手填token版驱动脚本，和 dispatch 调同一个 `createInmail()`，scriptHub 注册表里
      已如实写明"疑似新旧两版不确定哪个权威"）。`test_createInmail.js` 的 `test_`
      前缀命名容易让人误以为是判定脚本，实际只是参数来源不同的驱动脚本外壳，这个
      "名不副实"问题跟 champion 批次的 `champion.test.js` 一样记入后续专项命名清理，
      本批不改名。
- [x] withdraw（含 ifscSuite）—— ✅ 已完成（2026-12-23，共四轮），规模远超
      champion/inmail（`tests/api/withdraw/` 本身22个 + `ifscSuite/` 5个 = 27个
      文件，第一轮记录的"21个"少数了`deleteWalletOrderCore.js`），按"可以慢慢弄"
      节奏分四轮处理完毕。
      **本轮已处理**：
      - `concurrentBindVerify.js`：接入 `assertCase()`（三态：两边都没卡=null未判定，
        而不是强判 false，因为那种情况多半是请求本身都失败，不是业务规则没生效）。
      - `usdtWithdrawLimitInviteWheelVerify.js`：3个判定点接入 `assertCase()`（含2个
        "环境前置条件不满足没测成"分支，标 `passed:null`，不计入通过率）。
      - `autoWithdrawBetRatioVerify.js` / `autoWithdrawFullVerify.js` /
        `autoWithdrawNewRulesVerify.js`：这三个是同一家族的"只读查询+计算展示"工具——
        阈值(后台配置)和实际值(注单流水)虽是独立数据源不是假验证，但脚本本身没有
        预设"应该通过/不通过"的期望值，综合结论就是要展示给用户看的业务事实，
        **不接入 assertCase()**，只在文件头补了说明记录这个分类决策（避免被误以为
        漏做）。
      - 以上5个文件均未实跑验证（都涉及真实会员/提现/绑卡写操作，按 champion 批次
        踩过的教训，只做纯追加式改动+代码审查+语法检查，不投机式重跑有副作用脚本）。
      **第二轮已处理**：
      - `concurrentLockWithdraw.test.js`：真判定类，但判定逻辑分散在两个VU各自的
        日志里（k6每个VU内存隔离，VU执行期间彼此看不到对方结果，没法在 `default()`
        里下结论）。方案：新增两个独立 `Counter`（`admin_lock_success`/
        `limited_lock_success`），各VU成功时各自 `.add(1)`；真正的跨VU汇总判定挪到
        `handleSummary(data)` 里，读 `data.metrics.<name>.values.count` 做判定。
        **关键点**：`handleSummary` 阶段只用 `reportTestCase()`（纯 console.log，
        不依赖k6 metric/VU运行时），不用 `assertCase()`/`check()`——`check()` 在
        `handleSummary` 阶段调用不会被正确计入最终统计（此时 `data` 已经是静态
        快照）。真断言为"有且仅有一个VU锁单成功"，两边都失败判 `passed:null`（订单
        状态异常需人工核对，不计入通过率）。新机制已单独起一个一次性临时脚本
        （跑完即删，非同名覆盖）实跑k6验证通过（2VU模拟，`handleSummary`正确读到
        adminCount=1/limitedCount=0），真实文件本身因外部前置条件（需要一笔
        真实待审核提现单）按惯例未实跑。
      - `ifscSuite/ifscAutoMatchVerify.js`：已有成熟的手写 `check()+reportTestCase()`
        搭配（9个真判定点全覆盖），**不改造**，维持现状。
      - `ifscSuite/lib/ifscCommon.js` 的共享 `createResultRecorder()`/`rec()`：
        评估过"在 rec() 内部统一加 reportTestCase()"的单点修复方案，**否决**——
        `ifscAutoMatchVerify.js` 的9个真判定点本身就是"先 rec() 再紧跟一次独立
        reportTestCase()"的写法，若在 rec() 内部再加一次，会让这9个点产出
        **重复**的结构化记录。`lib/ifscCommon.js` 本身未改动，零风险。
      - `ifscSuite/ifscFormatAndFieldValidationVerify.js`：14个用例里，6个有明确
        预设期望值的真判定点（对照组/C02a/C02b/C03/C04/D02a）补了
        `reportTestCase()`（紧跟既有 `rec()` 调用之后，和 `ifscAutoMatchVerify.js`
        同款写法）；另外7个"如实记录现象、不预设对错"的探索性用例
        （C05/C06/C07/D01a/D01b/D02b/D05，原脚本注释里已写明原因，比如C07底层
        封装对空字符串会自动兜底生成随机IFSC没法真正测"传空值"）**不接入**，文件
        头补了分类说明。
      - `ifscSuite/bankDictionaryEdgeCasesVerify.js`：22个用例里，14个真判定点
        （A12/A05b/A07/A08/A14/B03/B04/B05/B06a/B06b/B07/B09a/B09b/B10）补了
        `reportTestCase()`；8个只检查"有响应返回"、没有真正比对期望值的探索性
        用例（A06a/A06b/A06c/A04/A05a/A16/B06c/B08）不接入，文件头补了分类说明。
        纯后台操作、不涉及会员，`reportTestCase()` 的 `memberId` 字段留空
        （函数本身对此有安全兜底，不会报错）。
      - 以上4个ifscSuite相关改动均为对既有 `check()`/`rec()` 逻辑的纯追加（新增
        变量+一次`reportTestCase()`调用，原有判定表达式原样保留），未改变任何
        既有判定条件；仅语法检查通过，未实跑（涉及真实后台银行字典写操作+会员
        注册绑卡，按惯例不投机式重跑）。
      **第三轮已处理**：
      - `usdtWithdrawLimitVerify.js`：原本2处判定点已经是"手算pass+reportTestCase
        上报"的成熟写法，字段签名跟 `assertCase()` 完全兼容，纯替换升级
        （场景A/B/C/D共用的 `assertUsdtAttempt` 判定函数一处 + 场景C单独一处），
        补上k6原生 `check()` 统计维度，判定逻辑未改动一行。
      - `walletUniquenessVerify.js`：TC1/TC3/TC4(每种钱包类型银行卡/USDT/电子
        钱包各跑一轮，代码层3个判定表达式)接入 `assertCase()`；TC2"不预设对错"
        的探索性记录维持现状。
      - `bindCountLimitVerify.js`：循环内每一次绑定（4种类型×(LIMIT+2)次）都是
        有预设期望值的真判定点，全部接入 `assertCase()`。
      - `negativeBalanceWithdraw.test.js`：Case1的3个分支 + Case2/Case3各1个真
        判定点 + Case5的2个真判定点（前置条件+"合计未超余额应成功"）接入
        `assertCase()`；Case4"有明确后端响应"check、Case2/3的跳过分支占位check、
        Case5"有明确后端响应"check维持现状不升级（只校验"有响应"非真正比对期望
        值）。Case4(同通道并发)/Case5合计超余额分支需要的跨VU对比判定(两VU是否
        都成功)仍靠人工看日志确认——按memory记录"场景5测完无问题含边界case、
        场景4已和用户确认放弃深入追"，不在这次断言补充范围内重新设计跨VU聚合
        逻辑（跟 `concurrentLockWithdraw.test.js` 的"真·需要重新设计"是两种
        不同处境，不能一概而论强行升级）。
      - 以上4个文件均为对既有判定表达式的纯追加（新增变量+一次`assertCase()`
        调用，原判定条件原样保留），仅语法检查通过，均涉及真实会员/提现写操作，
        按惯例未实跑。
      **第四轮已处理（API封装/清理类，全部按需补"基础健康检查check()"，不是
      业务判定——这类库函数不知道调用方的业务期望，只能确认"该发生的HTTP动作
      确实成功了"）**：
      - `deleteWalletOrderCore.js`：删除类工单的通用骨架（`deleteBankCardOrder.js`/
        `deleteEWalletOrder.js`/`deleteUsdtOrder.js` 三个薄封装共用），给
        `submitDeleteWalletOrder`(提交)和 `approveAndExecuteDeleteWalletOrder`
        (锁定+专属删除接口)各自的核心判定点补 `check()`；3个薄封装零改动（一次
        改core文件即可让三者受益，且不像ifscCommon.js那样有重复记录风险——这里
        是从0到1新增，不是在已有check()之上叠加）。"状态流转Submit失败但不影响
        核心结果"那条warn分支保持不加check()。
      - `rechargeWithdrawSetting.js`：3处配置写入判定点（`updateRechargeWithdrawSetting`
        通用函数1处 + `setUsdtWithdrawLimitBySuccessCount` 1处）补 `check()`。
      - `withdrawApi.js`：`getWithdrawBasicInfo`/`getUserWithdrawWallet`/
        `withdrawApply`/`getWithdrawHistory` 四个查询/申请函数补 `check()`；
        `setWithdrawPassword` **刻意不改**——该函数注释明确写"返回真实响应体，
        用于在业务层判断成功或跳过"（提现密码可能已设置过），加check()会破坏
        这个故意"交给调用方自己判断"的设计。
      - `backendWithdrawApi.js`：`getWithdrawLockPageList`/`lockWithdrawOrder`/
        `getCanWithdrawChannelByOrder`/`thirdWithdraw`/`confirmWithdrawOrder`/
        `cancelWithdrawOrder`/`artificialConfirmWithdrawOrder`（含msgCode=8"订单
        已处理"视为成功的特殊分支）共7个函数补"HTTP请求应成功"check()；"没有
        待审核订单"/"没有可用三方通道"这类业务结果判断本身不加check()——文件内
        注释明确这是已知正常业务态（环境未配置通道/订单不在待审核状态），不是
        请求失败。顶层编排函数 `runBackendWithdrawApproval` 完全不改——它只是
        依次调用已经补好check()的底层函数，再加一层会对同一件事重复判定。
      - `addWalletApi.js`：**关键发现**——`addUserBank`/`addUserWallet`/
        `addUserPix`/`addUserUsdt`/`addUserUpi`（走后台`/api/Users/AddUserWallet`）
        是文件内自己注释标注的已知"假成功"接口（msgCode=0但data=13001不落库，
        对应 memory `admin-add-wallet-silent-fail`）；Grep确认`addUserBank`/
        `addUserWallet`/`addUserUsdt` 已无任何调用方(纯遗留死代码)，`addUserPix`/
        `addUserUpi`仍被`withdraw.test.js`按用户明确要求继续走后台方式调用
        （该文件332-334行注释写明"仅代表接口层面成功，不代表真实落库"）。**这5个
        函数故意不补check()**——加`msgCode===0`健康检查只会制造一个掩盖"不落库"
        真相的虚假绿色通过，和"覆盖要真实"的要求直接冲突。真正补了check()的是：
        `getBankCode`(字典查询)、`addFrontWithdrawWalletRaw`(前台真实落库接口，
        已绑满/成功两种"ok=true"场景都算通过)、`addAllWallets`/
        `addAllWalletsByFront`里已有的"后台GetWallet实查确认至少落库1条"判定
        （这是全文件质量最高的真判定点，之前只有console.error没有计入k6统计）、
        `getUserWalletCount`(查询健康检查)。
      - `withdraw.test.js`/`batchWithdraw.test.js`/`withdrawFlood.test.js`/
        `withdrawFloodRunner.js`：确认均为驱动/编排类（前两者+withdrawFlood.test.js
        是k6脚本且调用链已全部指向本轮补好check()的底层API封装；
        withdrawFloodRunner.js是纯Node CLI包装器，spawn子进程跑k6，不含业务判定）。
        按计划"驱动/入口脚本保持现状，不强加判定逻辑"的规则**不改动**。
        `withdraw.test.js`/`batchWithdraw.test.js` 命名"名不副实"（实际是造数/
        驱动类）问题记入后续命名清理专项，本轮不改名。
      - 以上5个API封装文件改动均为对既有if/else判定分支的纯追加（新增变量+一次
        `check()`调用，原有return值逻辑原样保留），语法检查全部通过；均为library
        模块（非独立脚本），未单独实跑。
- [x] agentHierarchy —— ✅ 已完成（2026-12-23，一轮做完，规模小，共4个文件）。
      验代理层级一致性+总代归属+转线闭合性，抓脏节点（见 memory
      `agent-hierarchy-verify-tool`）。
      - `agentVerifyCore.js`：**刻意保持零k6依赖**——文件头本身就明确写了"不依赖
        k6，可被k6测试与Node离线校验共用"，这是硬约束，绝不能 `import` 任何
        `'k6'`/`'k6/*'` 模块（包括 `check()`），否则会让"Node 离线校验"这条
        使用路径直接因模块找不到而崩溃。只在文件头补了一条说明注释记录这个
        约束，逻辑本身（`verifyHierarchy`/`verifyTransfers`/
        `deriveStrayGeneralAgents` 返回的 `errors` 数组）一行未改。
      - `agentHierarchyApi.js`：纯API封装（分页拉取代理线/转线记录），`sendRequest`
        本身已依赖k6（`request.js` import了 `k6`），无跨环境复用顾虑，给两处
        分页循环各补一条基础健康检查（"本页请求应有有效响应"），不对"查到0条"
        这个业务结果下判断（总代无下级/当天无转线都是正常态）——避免 `if (!res)
        break` 静默截断分页循环却不留任何信号。
      - `agentHierarchyValidation.test.js`：末尾原有的手写汇总 `check()`（Step1/
        Step2两个判定点）升级为 `assertCase()`，`actual` 字段带上具体的
        `errors` 明细，判定条件本身未改动。
      - `verifyAllGeneralAgents.test.js`：已有的2处 `reportTestCase()`（含
        "拉取代理线为空"异常分支 + 正常判定分支）纯替换升级为 `assertCase()`；
        末尾原有的手写汇总 `check()`（"所有总代一致"/"无野生总代"两个全局
        结论）同样升级为 `assertCase()`，让这两条此前只有console.log能看到的
        结论也落结构化记录。判定条件均未改动。
      - 以上改动均为对既有判定逻辑的纯替换/追加（check→assertCase/
        reportTestCase→assertCase，或新增check()包裹原有的 `if(!res)`
        判断），语法检查全部通过；涉及真实后台代理数据查询，按惯例未实跑。
- [x] workOrderSuite —— ✅ 已完成（2026-12-23，一轮做完，共14个文件，判定逻辑
      分散在多个handler/lib文件里，和 withdraw 批次第四轮"API封装类"模式类似）。
      工单巡检/半自动化处理套件：拉取待处理工单 → 按 workOrderTypeId 路由到
      对应handler → handler内部统一调 `submitHelper.js` 的 `signAndPost` 提交。
      - `lib/submitHelper.js`：**关键风险识别**——`signAndPost` 是全套件被调用
        最多的最底层通信函数，调用语境里既有"预期成功"也有"预期被拒绝"
        （`depositWorkOrderRepeatVerify.js` 故意要看第二次提交被14013拒绝），
        所以不能像 withdraw 批次 `deleteWalletOrderCore.js` 那样在底层统一加
        "业务code必须为0"的判定，只补了最基础、不会在任何业务语境下产生误判的
        健康检查（"请求本身应有可解析的响应"，`result !== null`）。
      - `handlers/closeHandler.js`：工单关闭操作补 `check()`（明确的真判定：
        "关闭应成功"）。
      - `handlers/simpleHandler.js`：半自动通过/拒绝处理器，2处真判定补
        `check()`——前置接口`UpdateLoginPassword`（typeId=8修改登录密码）+
        最终提交通过/拒绝。"锁定失败重试后仍失败则跳过"/"20%概率只锁不处理"
        这些是设计好的正常分支，不加check()。
      - `handlers/csDialogHandler.js`：一对一客服多轮对话处理器，3个核心操作
        函数（`adminReply`客服回复/`memberReply`会员回复/`adminCloseOrder`
        关闭）补 `check()`；大量"锁定失败就降级/跳过"的并发竞争正常分支
        （`lockOrderWithRetry`）不加check()。
      - `lib/triggerAll.js`（未登录工单造数）/`lib/triggerLogin.js`（已登录
        工单造数，680行体量最大，两者是镜像实现）：均为**造数类脚本**，按
        计划"纯造数脚本补充最基础健康检查"规则，各自在流程末尾补一条
        `check(null, {...: () => failCount === 0})`——"跳过"（表单未开启/
        同类型工单进行中/字段脚本不支持如图形验证码）是允许的正常业务态不
        计入判定，只有真正的提交失败（网络异常/签名错误/后台报错）才会让
        这条check失败，避免造数失败被静默吞掉却没有任何信号。内部各个
        `trigger*Order`/`submitOrder`/`fetchFirstActiveForm` 等函数自身的
        三态判定逻辑（true=成功/null=跳过/false=失败）均未改动。
      - `depositWorkOrderRepeatVerify.js`：原本已是"手算passed+reportTestCase
        上报"的成熟写法，字段签名跟 `assertCase()` 完全兼容，纯替换升级，
        判定逻辑（第2次提交是否被14013正确拒绝）未改动一行。
      - **以下文件确认不需要改动，维持现状**：
        - `handlers/index.js`：纯路由分发（按workOrderTypeId转发到对应
          handler），没有自己的业务判定点，判定逻辑已下沉到被调用的handler。
        - `lib/pendingHelper.js`：`getPendingOrders`/`getProcessingOrders`
          查询类，空列表是正常业务状态（今天没有待处理工单）；`lockOrder`/
          `unlockOrder` 在所有调用点（closeHandler/simpleHandler/
          csDialogHandler）都是"锁定失败就跳过/重试/降级继续处理下一个"，是
          多账号并发抢单场景下的正常竞争态，不是bug信号，和之前批次
          `userIdHelper.js`"查不到账号可能是正常边界情况"的先例一致。
        - `lib/upload.js`：已有2处 `check()` 覆盖"HTTP状态码200"这个最基础
          的健康检查（图片上传受网络/后端影响较大），`extractAttachment`
          提取失败属于 `maybeUpload` 概率上传机制本身容忍的正常降级分支
          （失败就"退回纯文字"），现状已足够，不重复补充。
        - `lib/userIdHelper.js` 的 `fetchLongUserId`：查不到会员可能是调用方
          传错账号的正常边界情况，非明显bug信号。
        - `runWorkOrderFull.test.js`/`runWorkOrderSubmitOnly.test.js`：均为
          **驱动/入口脚本**（有`options.scenarios`），核心业务判定已全部下沉
          到本批次补过check的子模块；setup阶段的致命错误已用`throw new
          Error()`处理；环境巡检/自动创建工单类型这类setup辅助逻辑属于
          "环境自愈"而非核心业务测试判定，已有日志+既有`measure()`监控
          指标体系覆盖，不重复叠加check()。
        - `depositWorkOrderRepeatRunner.js`：纯Node CLI包装器（spawn子进程
          跑k6+落档结果），和withdraw批次`withdrawFloodRunner.js`同款模式。
      - 以上改动均为对既有判定逻辑的纯追加（新增变量+一次`check()`/
        `assertCase()`调用，原有if/else判断和return值逻辑原样保留），7个
        被编辑文件语法检查（`node --input-type=module --check`）全部通过；
        涉及真实工单/会员数据写操作，按惯例未实跑。
- [x] blacklistDeviceSuite —— ✅ 已完成（2026-12-23，一轮做完，共4个文件，是继
      workOrderSuite之后又一次复现"既有预期成功又有预期失败"风险模式的批次）。
      黑名单设备号扩展（Linear 2300）：拉黑既拦注册也拦登录（按设备号/浏览器
      指纹维度），关联拉黑会连带拉黑发起请求的真实出口IP必须立刻解除（见
      memory `blacklist-device-suite-progress`）。
      - `blacklistDeviceVerify.js`（305行，主验证脚本）：**确认不需要改动**，
        维持现状——这是已经达到改造目标状态的成熟脚本：8个场景函数
        （E01/E02/B04/DeviceChain/FingerprintChain/B01/LinkedDiff/LinkedSame）
        已有7处手写 `check()`（覆盖所有有预设期望值的判定点，如"手动拉黑
        指纹后应登录失败"/"干净设备应登录成功"/"解除设备号应成功"/"关联拉黑
        会员本人后应登录失败"），每个场景末尾都调用 `rec()` 做结构化记录，
        同时具备k6统计和结构化记录两要素，和 withdraw 批次
        `ifscSuite/ifscAutoMatchVerify.js`"已有成熟手写搭配，不改造"是同一
        先例，不为了纯代码风格统一（改成调用 `assertCase()`）而重构引入
        不必要风险。
      - `lib/loginWithDevice.js`（56行，支持指定deviceId/browserId的前台
        登录函数）：**确认不需要改动**——和 workOrderSuite 批次 `signAndPost`
        完全同款的"既有预期成功又有预期失败"风险：被 `blacklistDeviceVerify.js`
        在所有场景下调用，"登录应该成功"和"登录应该失败（被黑名单拦截）"两种
        都是合法预期，判定权必须完全留给调用方（调用方已经在正确地做这件
        事），不能在函数内部加"必须成功"的 `check()`。
      - `lib/blacklistDeviceCommon.js`：5个导出函数里4个**确认不需要改动**——
        `setupAdminAndEnv`（管理员登录失败已用 `throw new Error` 处理）、
        `getUserId`（查询类带重试，查不到返回null，和之前批次 `userIdHelper.js`
        先例一致，可能是新注册会员未被索引的正常边界情况）、
        `registerAndClassify`（专门给"预期这次注册可能会被黑名单拦截"场景用，
        和 `loginWithDevice`/`signAndPost` 同款风险模式，不能加"注册应该
        成功"的判定）、`createResultRecorder`/`rec()`（内部已调用
        `reportTestCase()`，check()留给调用方做，职责边界清晰，不存在覆盖
        缺口）。唯一需要补充的是 `registerFreshMemberWithDevice`——这个函数
        的所有调用场景（E01/B04/B01/场景1/场景2）都是"预期注册会成功、后续
        才测别的东西"，不存在"预期注册失败"的反常语境，所以给失败分支补了
        `check(null, {...: () => false})`（和 workOrderSuite 批次
        `triggerAll.js`/`triggerLogin.js`"纯造数脚本补充最基础健康检查"同一
        处理原则），限流重试这个正常业务态分支不受影响、判定逻辑本身一行
        未改。
      - `lib/blacklistDeviceApi.js`：6个导出函数里5个**确认不需要改动**——
        `addSingleBlackDevice`/`deleteSingleBlackDevice`（裸HTTP封装，调用方
        已自己判定）、`singleAddUser`（文件注释明确标注"不要直接用这个裸
        函数，除非你很清楚自己在做什么"）、`deleteSingleBlackIP`（裸封装，
        被下面的函数内部调用并已处理判定）、`getUserRealIp`（查询类，调用方
        已妥善处理null情况）。**本批次唯一新确立的判断标准**用在了
        `linkedBlacklistThenReleaseIp` 上——这是全套件"安全铁律"级别的原子
        操作（关联拉黑会连带拉黑当前出口IP，解除失败会影响共享测试环境所有
        人），原本只有console.error警告（含三个🚨强调）没有任何k6统计信号；
        即使这不是典型的"业务判定点"，但关系到共享测试环境安全，补了2处
        `check()`（"关联拉黑应成功"+"出口IP解除应成功(共享环境安全红线)"），
        让这类严重问题计入k6统计而不是只停留在容易被忽略的日志文字里；
        不管关联拉黑本身是否成功，IP解除这一步都会继续执行（这个既有行为
        未改动）。
      - 以上2个被编辑文件（`lib/blacklistDeviceApi.js`/
        `lib/blacklistDeviceCommon.js`）改动均为对既有判定/返回逻辑的纯追加
        （新增变量+一次`check()`调用，原有if/else判断和return值逻辑原样
        保留），语法检查（`node --input-type=module --check`）全部通过；
        涉及真实会员注册/设备黑名单/IP拉黑解除等共享测试环境写操作，按惯例
        未实跑。
- [x] systemActive —— ✅ 已完成（2026-12-23，一轮做完，核心只有1个文件要改，
      是本改造里风险等级最高的批次之一——系统活动是"覆盖已有生产记录"型）。
      - 范围确认：`tests/api/activity/systemActive/` 下只有2个文件
        （`createSystemActive.js`/`createSystemActive_dispatch.js`）。同名含
        "systemActive"但物理上不在这个目录的其它文件已逐一排查并排除：
        `tests/api/uploadFile/uploadSystemActive.js` 当前已是未提交的`M`状态，
        内容是另一个独立任务（跨租户域名取值bug修复，`ENV_CONFIG.BASE_ADMIN_URL`
        →`getTenantBaseUrl(false)`）留下的改动，和本次质量改造无关，不在本批次
        触碰；`tests/api/uploadFile/figma-sync/` 下的 `downloadSystemActiveBanners.js`
        / `tasks/systemActive.js` / `tasks/systemActive-test.js` /
        `systemActiveMapping.3006.json` 及 `test-systemActive.sh` 均为纯Node/Shell
        CLI工具（"从Figma下载设计稿banner图"工具链，`require`非`import`，无HTTP
        压测、无业务判定概念），不属于k6测试脚本范围，排除。
      - `createSystemActive.js`：**关键风险识别**——`updateSystemActivity()`调用
        `/api/ActivityInformation/Update`、`enableSystemActive()`调用
        `/UpdateState`，都是"先查出已有记录id再覆盖字段"模式，不是新建（只有
        找不到对应pageType记录才走`addSystemActivity()`的`/Add`新建分支）。
        按计划里针对这类"覆盖已有生产记录"型的专门处理方案：
        1. 在文件顶部补了一条醒目的⚠️风险注释，把"运行会直接覆盖已有记录、
           无备份、历史上曾因此类操作误覆盖约54条生产记录至今未恢复（关联
           memory `group-priority-per-request-fallback-progress`）"这个已知
           事实第一次写进代码注释里（之前只存在于memory/口头认知里）。
        2. 给3个底层请求函数（`updateSystemActivity`/`addSystemActivity`/
           `enableSystemActive`）各补一条`check()`基础健康检查——这3个函数
           目前所有调用场景都是"预期应该成功"（没有"预期失败"的语境），和
           withdraw批次第四轮`backendWithdrawApi.js`"API封装类补充基础健康
           检查"是同一处理模式。check名字统一用固定文案（不拼接动态pageType/
           activityId），让k6按操作类型自动聚合统计通过率，不产生几十个独立
           check条目。
        3. **明确没有做**：不加测试数据出厂标记——这正是计划里"覆盖已有记录
           型，绝不能加标记"的典型案例，`title`字段用的是`systemJumpType`里
           固定的业务文案（如"现金雨"/"全名召回"），加任何自动化测试前缀都会
           污染真实后台展示给会员看的内容。也不加汇总层`check()`（比如在
           `createSystemActive`主函数末尾再加一条"totalSkip===0"），因为底层
           3个函数各自的check()已经能让k6聚合呈现清晰的通过率，没必要叠加。
      - `createSystemActive_dispatch.js`：**确认不需要改动**——纯驱动入口
        （k6默认导出函数，无`options.scenarios`），只负责登录+切租户域名+调用
        +打印结果，判定逻辑已全部下沉到`createSystemActive.js`，和之前批次
        `runWorkOrderFull.test.js`类驱动脚本同一处理原则。
      - 以上改动为对既有判定/返回逻辑的纯追加（新增`ok`变量+一次`check()`
        调用，原有`!!result`判定表达式和catch块逻辑原样保留），语法检查
        （`node --input-type=module --check`）通过；本脚本涉及覆盖生产已有
        系统活动配置，风险等级远高于普通造数脚本，严格按"纯追加不实跑"执行，
        绝不投机式重跑验证。
- [x] activity 下其余子目录——✅ 已全部完成（2026-12-23）。**规模摸底**：实际有28个子目录（远超
      计划原文列出的"MegaJackpot/signin/freeWeeklySuite/giftPack/rechargeGiftPack/
      activityGuide/downloadReward/cycle相关"这几个代表性例子；另确认"cycle相关"
      实际在 `tests/api/rechargeCycleReward/`，不在activity目录下，已剔除）。
      决定按"先易后难"分轮次推进，champion/inmail/systemActive/workOrderSuite已在
      前面批次完成，不重复列入。
      **第一轮已完成（2026-12-23，选取总行数最小的6个目录）**：
      - `GiftCodes/createGiftCodes.js`：纯造数脚本（`/api/GiftCode/CreateGiftCodes`
        新建非覆盖，`codePrefix`不算用户可见展示文案不适用出厂标记），给底层
        `createGiftCodeActivity` 的核心请求补了基础健康检查 `check()`（固定文案，
        成功/失败分支共用同一个check名字）；`giftCodes.test.js`（纯数据聚合查询
        helper，名不副实）、`createGiftCodes_dispatch.js`（标准驱动入口）均确认
        不需要改动。
      - `RedRainActivity/createRedRainActivity.js`：新建类脚本，核心创建函数补了
        成功/失败对称的 `check()`（**修正了一处只在失败分支触发的设计缺陷**，见下）；
        `redRainActivity.test.js`（名不副实的聚合查询helper）确认不改动。
      - `activityGuide/activityGuide.test.js` 原本0覆盖；对应的造数脚本是本轮
        风险等级最高的文件（覆盖已有记录型，同systemActive）——
        `createActivityGuide.js`：
        1. 文件顶部补⚠️风险注释（引用systemActive批次同款，明确"绝不能对
           description/name/videoUrl等字段加测试数据标记"）；
        2. `createActivityGuide`主函数Update请求、`enableActivityGuide`函数各补
           `check()`（固定文案"...应成功(覆盖式写操作)"）；
        3. 顺手修正了 `enableActivityGuide` 一处既有bug（`result.msg` 在result为
           falsy时会再抛TypeError，已改成不依赖result本身的固定错误文案）；
        4. `queryActivityGuide`函数**修正了一处设计缺陷**（见下）。
        `activityGuide.test.js`（名不副实聚合查询helper）、
        `createActivityGuide_dispatch.js`（标准驱动入口）确认不改动。
      - `codeWashing/createCodeWashing.js`：**发现这是一个未完成脚本**——第39行
        `// TODO: 在这里添加具体的创建活动逻辑`，目前只实现了"检查并配置洗码设置"
        这一步，核心判定已通过下面的共享模块 `activityConfigHandler.js` 覆盖；
        脚本本身不需要额外改动，但TODO未完成这个事实如实记录在此，供后续如果
        要补全这个脚本时参考。`codeWashing.test.js`（名不副实聚合查询helper）
        确认不改动。
      - `banner/createBanner.js`：新建类脚本（`/api/Message/Add`新建+
        `/api/Message/UpdateState`针对新建记录设状态，非覆盖），无用户可见文本
        标题字段（只有jumpUrl/imageUrl），不适用出厂标记；`createBanners`/
        `startBanners`两个循环请求点各补 `check()`（固定文案）；
        `createBanner_dispatch.js`确认不改动。
      - `loginPopup/createLoginPopup.js`：**本轮第一个真正落地出厂标记方案的
        场景**（新建+有用户可见文本字段）——`title`字段格式
        `${config.title} (${lang})` 会真实展示给登录前的会员看，用
        `markTitle()` 包裹（只标记title，不动content富文本HTML字段，避免破坏
        HTML结构）；`createPopups`/`startPopups`两个函数各补 `check()`
        （固定文案）；`createLoginPopup_dispatch.js`确认不改动。
      - **共享模块 `tests/api/activity/common/activityConfigHandler.js`**（关键
        发现，一次改动惠及7个目录）：`grep -rl` 确认被champion/codeWashing/
        common/dailyTasks/inviteTurntable/MegaJackpot/newagent共7个目录的造数
        脚本引用，原本完全0覆盖。给 `handleSwitchConfig`（close+open两处）/
        `handleNumberConfig`/`handleStringConfig` 共4个请求点补了 `check()`
        （固定文案，均为"每次执行都会走到"的正常触发模式，无单分支触发问题）。
        这意味着codeWashing/dailyTasks/inviteTurntable/MegaJackpot/newagent/
        champion这几个目录调用这个共享模块的"配置开关初始化"部分，已经不需要
        在各自目录重复处理。
      - **⚠️⚠️⚠️ 本轮发现并修正的系统性设计缺陷（最重要的技术发现，可能影响
        之前批次遗留的同类写法，需要留意）**：此前多处存在"只在失败分支加
        `check(null, {名字: () => false})`，成功分支不调用同名check"的错误
        模式——这会导致该check的pass rate在k6统计报表里永远显示0%（因为这条
        check只在失败路径被触发，从不在成功路径触发），具有严重误导性，违反
        了"断言补充"改造的本意。正确做法：无论走成功还是失败分支，都用
        **同一个check名字**调用check()，用已计算好的布尔表达式（而非写死的
        字面量true/false）作为结果，这样k6才能正确统计"N次成功/M次总调用"的
        真实通过率。本轮已确认并修正3处：
        1. `createActivityGuide.js` 的 `queryActivityGuide`——原本"列表为空"
           和"查找目标活动"两处check各用不同名字且各自独立，合并为同一个
           check名字共用。
        2. `createRedRainActivity.js` 的 `createRedRainActivity`——在"创建成功"
           分支补充了之前缺失的同名check(`()=>true`)。
        3. `blacklistDeviceSuite/lib/blacklistDeviceCommon.js` 的
           `registerFreshMemberWithDevice`——在"注册成功"分支补充了之前缺失的
           同名check(`()=>true`)（这是blacklistDeviceSuite批次遗留的修正，本轮
           顺带发现补上）。
        **已排查确认没有这个问题的**（全项目 `grep -rn "check(null,"` 过了一遍）：
        `triggerAll.js`/`triggerLogin.js`（用failCount===0变量，函数末尾统一
        调用）、`fbAd/verifyAttribution.test.js:141`（用pass变量，每次循环都触发）、
        `blacklistDeviceVerify.js`全部check（实时计算表达式）、withdraw批次
        ifscSuite系列全部check（变量/动态计算表达式）、`libs/testAssert.js:50`
        （用passed变量，统一封装设计正确）。
        **此前发现但当时刻意不处理的同类问题，已在"命名规约"批次处理fbAd域
        时一并解决（2026-12-23）**：`fbAd/verifyAttribution.js:113`原本的
        `check(null, { '本地造数账号在后端归因表里都能找到': () => false })`
        只在 `!row`（账号在后端归因表里找不到）这个分支触发，`row`存在时这个
        check名字根本不会被调用，pass rate会永远显示 missing次数/missing次数
        （恒为0%），是同一类设计缺陷。修复：把这个check调用挪到循环顶部、对
        每个本地造数账号都调用，表达式改为实时计算的`() => !!row`，使pass
        rate能正确反映"N个账号里有M个在后端归因表里找到"的真实比例；原有
        `if (!row) { stat.missing++; ...continue; }`业务逻辑一字不改。语法
        检查通过。
      - 以上改动均为对既有判定/返回逻辑的纯追加（新增变量+一次`check()`调用，
        原有if/else判断和return值逻辑原样保留），6个被编辑文件语法检查
        （`node --input-type=module --check`）全部通过；涉及真实活动配置/
        会员可见内容写操作，按惯例未实跑。
      - **剩余工作量**：本轮只处理了6个最小的目录，28个子目录里还剩约20个
        小目录（GiftCodes/RedRainActivity/activityGuide/codeWashing/banner/
        loginPopup之外的——含MegaJackpot、coupon、customizePopup、dailyTasks、
        downloadReward、firebase、giftPack、luckyDoubleBonus、
        memberLimitAdapter、newagent、orderSystem、partnerBonus、ranking、
        rechargeGiftPack、rechargeWheel、rescue、signin本层、tag、weekCard、
        withdrawalTimeout等）待处理，以及2个大型目录（inviteTurntable约29个
        文件、signin/freeWeeklySuite约30+个文件）需要单独分轮处理。
      **第二轮已完成（2026-12-23，次小的6个目录）**：
      - `coupon/createCoupon.js`：新建类（`/api/Coupon/Add`），
        `backstageDisplayName`+`translations[].name`是用户可见展示文本，
        加 `markTitle()`（description维持不标记，和之前批次"只标title/name
        不动description"的一贯原则一致）；`createCoupons`/`startCouponsById`
        两处HTTP判定点补 `check()`（沿用既有判定表达式`!!result`，未改成
        msgCode判断——纯追加原则，不改变既有判定松紧度）。
        `querycoupon.test.js`（名不副实聚合查询helper）、
        `createCoupon_dispatch.js`（标准驱动入口）确认不改动。
      - `customizePopup/createCustomizePopup.js`：新建类
        （`/api/CustomizePopup/Add`），`title`字段（如"跳每日签到"）给
        `markTitle()`；`createPopups`/`startPopups`两处判定点补 `check()`。
        `createCustomizePopup_dispatch.js`确认不改动（无独立`.test.js`
        查询文件）。
      - `withdrawalTimeout/createWithdrawalTimeout.js`：**覆盖已有记录型**
        （`UpdateSettingConfig`覆盖全局"提现预计到账时间"系统设置+
        `UpdateCompensationConfig`用已查出的id覆盖赔付配置档位），补风险
        注释，无自由文本字段不加标记；3个函数
        （`updateWithdrawalTimeout`/`queryDefaultConfig`/
        `createCompensationConfig`）补check()，其中`queryDefaultConfig`
        有3个失败分支+1个成功分支，4处都用同一个check名字（避免"只在
        失败分支触发"的设计缺陷）。`createWithdrawalTimeout_dispatch.js`/
        `withdrawalTimeout.test.js`（名不副实聚合查询helper）确认不改动。
      - `giftPack/createGiftPack.js`：新建类（`/api/GiftPack/Add`），
        `giftPackName`变量在生成处统一加`markTitle()`，自动惠及下游所有
        引用它的`translations[].name`/`description`字段（一次改动覆盖
        多处引用，比逐个字段加标记更简洁）；`createGiftPackActivity`
        判定点补check()。`createGiftPack_dispatch.js`/`giftPack.test.js`
        （名不副实聚合查询helper）确认不改动。
      - `weekCard/createWeekCard.js`：**覆盖已有记录型**（`CardPlan/Update`
        用查出的已有id覆盖周卡/月卡配置+`CardPlan/UpdateState`先关后开
        覆盖开关状态），补风险注释，无自由文本字段不加标记；
        `queryCardConfigs`（同withdrawalTimeout手法，4处同名check）/
        `createCard`/`enableCard`（关闭+开启两个独立check名字，周卡月卡
        共用同一组固定文案，不拼接cardId/cardName）补check()。
        `createWeekCard_dispatch.js`/`weekCard.test.js`（名不副实聚合查询
        helper）确认不改动。
      - `rechargeGiftPack/createRechargeGiftPack.js`：5步流程混合型——
        `createRechargeGiftPackActivity`（新建充值礼包，`title`+
        `translateList[].notificationText`加`markTitle()`，且确认了
        `title`同时被`queryRechargeGiftPackList`用于按值匹配刚创建的记录，
        标记前后两端用的是同一个变量引用，不会破坏匹配逻辑）/
        `queryRechargeGiftPackList`（查询类，3失败+1成功同名check，同
        withdrawalTimeout手法）/`updateRechargeGiftPackState`（覆盖已有
        记录的开关状态，关闭+开启两个check）/`createActivityRecharge`
        （新建"惊喜礼包活动"，`activityName`加`markTitle()`）。
        `createRechargeGiftPack_dispatch.js`/`rechargeGiftPack.test.js`
        （名不副实聚合查询helper）确认不改动。
      - 以上6个被编辑文件均为对既有判定/返回逻辑的纯追加，语法检查全部
        通过；涉及真实活动配置/会员可见内容写操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前两轮共处理了12个，还剩约14个小目录
        （MegaJackpot、dailyTasks、downloadReward、firebase、
        luckyDoubleBonus、memberLimitAdapter、newagent、orderSystem、
        partnerBonus、ranking、rechargeWheel、rescue、signin本层、tag）
        待处理，以及2个大型目录（inviteTurntable约29个文件、
        signin/freeWeeklySuite约30+个文件）需单独分轮处理。
      **第三轮已完成（2026-12-23，6个目录：memberLimitAdapter/dailyTasks/
      MegaJackpot/tag/ranking/firebase）**：
      - `dailyTasks/createDailyTasks.js`：新建类（`/api/DayWeek/AddTask`），
        两个任务对象的`name`字段均加`markTitle()`（本轮开头补齐上一轮遗漏的
        第二个任务对象）；`checkAndConfigureDailyTasksSettings`（4失败分支+
        1成功分支同名check，同withdrawalTimeout手法）/
        `addOrUpdateAccumulateConfig`/`createDailyTasksActivity`（固定文案
        不拼task名，两个任务调用自动聚合）补check()。
        `createDailyTasks_dispatch.js`（标准驱动）/`dailyTasks.test.js`
        （纯数据聚合查询类）确认不改动。
      - `MegaJackpot/createMegaJackpot.js`：混合型——`checkAndConfigureMegaJackpotSettings`
        覆盖全局超级大奖设置+`createMegaJackpotActivity`新建但payload只有
        强类型字段不适用标记，补风险注释；`getActivityId`/`enableActivity`/
        `getJackpotConfig`（重构：先提升`hasValidConfig`为顶层变量再统一
        check，避免早退漏check）/`createMegaJackpotActivity`共4处补check()。
        `MegaJackpot/megaJackpotVerify.js`（今天被另一个独立任务修改过，
        据memory是已完成的"超级大奖触发验证工具"）**刻意跳过不处理**，避免
        干扰另一个独立任务。`createMegaJackpot_dispatch.js`/
        `megaJackpot.test.js`确认不改动。
      - `tag/createTag.js`：新建类（手动/基础/组合三类标签各自create+query），
        文件头注释说明`name`/`tagName`是后台规则命名标识符（非用户可见展示
        文案，且`compositeTagConfigs.basicTagNames`依赖和`tagName`逐字精确
        匹配）不适用`markTitle()`标记——这是对"新建+有用户可见文本字段"分类
        的重要反例细化；6个函数（3类标签各自的create循环+query函数，均为
        3/4失败分支+1成功分支同名check手法）补check()。**顺手发现并修复一个
        与本次改造无关的现存bug**：`createTag_dispatch.js`原本
        `import { createTag } from './createTag.js'`并调用`createTag(...)`，
        但`createTag.js`实际导出的是`createTagfunc`，没有`createTag`这个
        导出，会导致运行时`TypeError`；Grep确认其余5个真实调用方
        （`testActive.js`及`testActive_3001/3002/3006/3007_multilang.js`）
        都正确使用`createTagfunc`，判定为纯拼写错误予以最小化修复
        （只改import和调用处的函数名引用，不改业务逻辑）。该目录无
        `.test.js`文件（只有`TAG_USAGE_GUIDE.md`文档）。
      - `ranking/createRanking.js`：**覆盖已有记录型**（日/周/月三档排行榜是
        系统预置记录，无Add新建接口，只有查id后覆盖），补风险注释，无自由
        文本字段不加标记；`queryRankConfigList`（3失败+1成功同名check）/
        `updateRankSetting`/`editUserRankConfig`（保留原有特殊判定写法
        `result===true||msgCode===0`）/`updateUserBonusConfig`/
        `toggleUserRankState`（先关后开两个独立check）共5处补check()。
        `createRanking_dispatch.js`/`ranking.test.js`（纯数据聚合查询类）
        确认不改动。
      - `firebase`目录（结构特殊，含数据文件+独立工具链组件）：
        `collectUsers.js`文件头已明确标注"已被 k6/playwrith/collect-users.js
        替代"（纯Node CLI工具，非k6脚本）**刻意跳过**；数据/缓存文件
        （`1.txt`/`2.txt`/`dup-check-accounts.txt`等）不处理。4个真正的
        k6测试脚本——`collectUserIds.test.js`（纯数据采集类，setup首页请求
        +分页翻页循环共2处补check，固定文案不拼页码）、
        `firebaseBatchImport.test.js`/`firebaseCompositeTagPush.test.js`/
        `firebaseSingleUserPush.test.js`（3个Firebase真实推送场景，
        title/content均加`markTitle()`——**本轮新确立的判断标准**：真实
        触达会员设备的推送通知内容，加标记不仅是数据清理需要，更是避免
        误导真实收到推送的会员以为是正式运营消息的重要手段；各补1处
        check()判定推送是否成功）全部补齐。
      - `memberLimitAdapter`目录（通用会员准入测试框架，结构特殊：
        adapter.js/api.js/exampleUsage.js/memberLimitPayloadBuilder.js/
        supplier.js，被`partnerBonus/runPartnerBonusLimit.test.js`复用）——
        **本轮确立的框架层断言职责划分原则**：真正的业务判定逻辑
        （期望vs实际对比）应该留在调用方传入的`triggerActivity`回调里，
        框架本身只对自己直接发起的HTTP写操作补check，不越俎代庖判定调用方
        的业务逻辑。
        - `adapter.js`：`runTestCase`内部"活动配置应能更新成功"+末尾"应能
          恢复为全平台准入"两处补check()（固定文案，不拼7个测试用例名，
          自动聚合TC-01至TC-07）。
        - `api.js`：6个纯API封装函数（直接透传`sendRequest`/
          `sendQueryRequest`返回值不做判断）**确认不加check**，判定应在
          使用返回值的调用方那里做。
        - `supplier.js`：7个"寻号"函数里，6个按条件查找账号、找不到返回
          null降级跳过的（`supplyForGroup`/`supplyForTime`/`supplyForVip`/
          `supplyForChannel`/`supplyForExclude`/`supplyForTag`）**确认是
          正常容错策略不加check**；唯一有HTTP写操作+明确判定的
          `createNewCleanUser`（调用`phoneRegister`注册新账号）补check()。
        - `memberLimitPayloadBuilder.js`：纯数据转换函数，无HTTP调用，
          **确认不需要改动**。
        - `exampleUsage.js`：示例用法代码，`triggerActivity`回调内已有
          `expectedSuccess === actualSuccess`判定逻辑（原只用logger记录），
          补了`check()`调用作为"如何在框架调用方接入断言"的范本（固定文案
          不拼testName）。
        - **一并顺带处理**：Grep确认真实调用方
          `partnerBonus/runPartnerBonusLimit.test.js`（195-282行，合伙人
          返佣场景的`triggerActivity`）此前和`exampleUsage.js`示例一样只用
          logger记录判定结果，没有接入check机制——既然这是memberLimitAdapter
          框架唯一的实际消费者，为保证断言链条不出现"框架层补了check但真实
          业务判定仍然0覆盖"的假象，顺手给这一处`actualSuccess ===
          expectedSuccess`判定补了check()（同款固定文案手法）。
          `runPartnerBonusLimit.test.js`文件本身（2097行）仍属于`partnerBonus`
          目录，整体改造留待后续专门批次处理，本轮只处理了这一个判定点。
      - 以上14个被编辑文件（含顺带处理的`createTag_dispatch.js`bug修复和
        `runPartnerBonusLimit.test.js`的1处check）均为对既有判定/返回逻辑的
        纯追加或等价替换，语法检查（`node --input-type=module --check`）
        全部通过；涉及真实活动配置/会员可见推送内容写操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前三轮共处理了18个，还剩约8个小目录
        （downloadReward、luckyDoubleBonus、newagent、orderSystem、
        partnerBonus（整体）、rechargeWheel、rescue、signin本层）待处理，
        以及2个大型目录（inviteTurntable约29个文件、
        signin/freeWeeklySuite约30+个文件）需单独分轮处理。
      **第四轮已完成（2026-12-23，3个目录：luckyDoubleBonus/downloadReward/
      rescue）**：
      - `luckyDoubleBonus/createluckyDoubleBonus.js`：新建类（注册/自动/手动
        三种优惠活动，各自Add→Query→Open三步流程），payload无用户可见展示
        文本字段（`displayText`是数字字符串展示值非文案标题）不适用标记；
        9个叶子函数判定点全部补check()——3个Add函数各1处、3个Query函数各
        4处同名check（响应为空/msgCode!==0/列表为空/成功，同之前批次手法）、
        3个Open函数各2处同名check（含msgCode=6063"同类型已开启"视为成功的
        特殊分支）。check文案按"注册/自动/手动"三个硬编码类型名区分（不是
        运行时动态值，可接受）。`createluckyDoubleBonus_dispatch.js`确认
        不改动（无独立`.test.js`查询文件）。
      - `downloadReward`目录：`downloadRewardApi.js`（9个纯API封装函数，
        直接透传/兜底解析，无业务判断）**确认不加check**，判定应在调用方
        做；`downloadRewardVerify.js`（911行核心验证脚本）**纯替换升级**——
        已有成熟的`reportCase()`包装函数（内部调`reportTestCase`，字段签名
        `{caseName,scenario,expected,actual,memberId,passed}`跟`assertCase()`
        完全兼容）+ I组1处独立`reportTestCase`调用，两处替换为`assertCase`，
        判定逻辑（A-J组10个分组函数算出的`passed`布尔/null三态）一行未改。
      - `rescue`目录：`createRescue.js`新建类（按比例返还-JILI/按金额返还-
        AR彩票两个活动，各自Add→Query→Open），`activityName`变量（带
        timestamp，用于标识"这是哪次自动化测试跑出来的记录"，且被
        `queryRescueActivity`用作精确匹配查询键）加`markTitle()`；
        payload里`translations[].name`等多语言硬编码文案字典（不含
        timestamp，是针对"按比例/按金额返还"这两类固定活动模板的产品侧
        统一展示名，每次运行值完全相同）**确认不加标记**——这是对
        `activityName`(动态生成+测试运行标识)与多语言静态文案字典(产品
        固定分类名)两种不同字段性质的区分，和`tag`目录"运营固定命名标识符
        不适用标记"原则同源。4个底层函数（createRescueActivity1/
        createRescue2判定点各1处、queryRescueActivity统一4处同名check、
        enableRescueActivity判定点1处）补check()。`rescueValidation.js`
        （`validateRescue`主流程）**判定为造数/环境构造类而非真正验证类**——
        文件头注释明确写"等待开奖...验证结束"，即脚本本身只负责构造满足
        条件的亏损场景(找VIP用户→充值→投注大额彩票)，不做"开奖后是否真的
        发放了救援金奖励"这最后一步核实；前置条件不满足的降级return分支
        （未找到账号/注册失败/充值失败/获取投注token失败等）不加check（和
        之前批次`supplier.js`"寻号找不到就跳过"同一原则）；只给脚本自己
        发起的最后一步HTTP写操作(`betWingo`投注)补了1处基础健康检查
        check()——**关键细节**：check文案刻意用固定硬编码字符串
        `'[rescueValidation] ...'`，没有拼接模块顶层`tag`变量（因为
        `tag = \`rescue-VU${__VU}\`` 本身含动态`__VU`，若直接拼进check名字
        会在多VU并发时产生N个独立check条目、无法自动聚合统计，这是本轮
        新确认的一个具体反例，强化了"check名字不能拼接动态变量"的既有原则）。
        `createRescue_dispatch.js`/`rescue.test.js`（名不副实聚合查询
        helper）/`runRescueValidation.test.js`（标准三段式驱动入口，setup
        致命错误已throw处理）确认不改动。
      - 以上4个被编辑文件均为对既有判定/返回逻辑的纯追加或等价替换，语法
        检查全部通过；涉及真实活动配置/会员充值投注写操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前四轮共处理了21个，还剩约5个小目录
        （newagent、orderSystem、partnerBonus（整体，此前已顺带处理其中
        1个判定点）、rechargeWheel、signin本层）待处理，以及2个大型目录
        （inviteTurntable约29个文件、signin/freeWeeklySuite约30+个文件）
        需单独分轮处理。

      **第五轮已完成（2026-12-23，2个目录：newagent/rechargeWheel）**：
      - `newagent/createNewagent.js`：代理配置覆盖类（4模块：代理配置/外链/
        奖励/团队返佣等级，均为查现有配置ID后Update，无自由文本字段）—— 4个
        直接发起write操作的点补了check（特殊配置兜底项/外链提交/邀请奖励
        更新/团队等级更新），其内部调用的通用框架`handleMultipleConfigs`
        （`activityConfigHandler.js`）此前批次已自带check，未重复处理。
      - `newagent/createNewagentRank.js`：同类代理排行榜配置覆盖类，5个write
        操作点补check（排行榜配置/奖金分配配置/开关先关后开各2处）。
      - `newagent/newagent.test.js`、`newagentRank.test.js`：纯数据聚合查询类
        （名不副实），`createNewagent_dispatch.js`、
        `createNewagentRank_dispatch.js`标准驱动入口，均确认不改动。
      - `rechargeWheel/createRechargeWheel.js`：新建类（开关/首充配置+4个
        转盘Normal/Gold/Diamond/Special），7个write操作点补check（开关先关
        后开/首充配置/4个转盘配置，4个转盘各自独立check名字区分，不共用）；
        内部复用的`createImageUploader`图片上传工厂（`uploadFile/
        uploadFactory.js`）此前批次已自带check，未重复处理。
      - `rechargeWheel/rechargeWheelValidation.js`：**真判定类**——4个场景
        （无需首充/需首充/二充/三充）各自的前置状态断言（"转盘应/不应
        开启"、"不该有剩余次数"，共6处，均有独立数据源：后台查询转盘状态
        vs 预期状态）+ 最终`executeSpinAndVerify`结果判定（跨4个场景复用
        同一个固定check名字），共9处补check；各状态判定点均无论真假都调用
        同名check（规避"check pass rate永远0%"陷阱）。
      - `rechargeWheel/rechargeWheelExecution.js`：文件头明确声明"职责:
        ...不含任何断言/验证逻辑，只负责纯粹的执行动作"——确认为刻意的
        纯执行层设计，其`verifySpinHistory`函数虽算出`{passed,failed,total}`
        判定结果（有独立数据源：本地旋转记录 vs 后台历史查询），但断言
        职责已交给唯一消费者`rechargeWheelValidation.js`接入，本文件不
        重复加check；`spinWheel`/`manualRechargeWithRetry`等write操作的
        结果已被上层间接check覆盖，`randomRegisterUser`等寻号/注册类
        降级容错分支延续既有原则不加check。确认不改动。
      - `rechargeWheel/rechargeWheelVerify.js`：CLI风格数据统计报表对比
        工具（从③奖励记录+②发放记录两个独立数据源自算，跟后台报表逐
        字段`match`布尔值对比，结果base64编码输出给`rechargeWheelVerify
        Runner.js`解码展示）——沿用此前`retention/retentionVerify.js`的
        既定先例：这类"自算+对比"已在`match`字段完整表达判定结果，供人工/
        外部runner阅读，不接入k6原生`check()`。确认不改动。
      - `rechargeWheel/rechargeWheelVerifyRunner.js`：纯Node CLI包装器
        （spawn k6子进程+解码展示），`createRechargeWheel_dispatch.js`标准
        驱动入口，`rechargeWheel.test.js`纯数据聚合查询类，
        `rechargeWheelValidation.test.js`标准三段式驱动入口（setup致命
        错误已throw处理）——均确认不改动。
      - 以上4个被编辑文件（createNewagent.js/createNewagentRank.js/
        createRechargeWheel.js/rechargeWheelValidation.js）均为对既有判定/
        返回逻辑的纯追加或等价替换，语法检查全部通过；涉及真实代理配置/
        转盘活动配置/会员充值投注写操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前五轮共处理了23个，还剩约3个小目录
        （orderSystem、partnerBonus（整体，此前已顺带处理其中1个判定点）、
        signin本层）待处理，以及2个大型目录（inviteTurntable约29个文件、
        signin/freeWeeklySuite约30+个文件）需单独分轮处理。

      **第六轮已完成（2026-12-23，1个目录：signin本层，6个文件）**：
      - `signin/createSignin.js`：新建类（DailyCheckIn/Add两个活动类型，
        `activityName`/`translations[].name`含时间戳的用户可见文本字段）——
        2处`activityName`+2处`translations[].name`均用`markTitle()`加固定
        前缀标记（已确认`querySigninActivities`是"取列表前N项"而非
        `activityName`精确匹配查询，加标记无兼容性风险）；3个write操作点
        补check（签到活动1/2创建、启用活动循环内统一视msgCode===0或6103
        为成功的同名check，规避"check pass rate永远0%"陷阱）。
      - `signin/signinValidation.js`：**真判定类**——核心判定点
        `result.verifySuccess`（有独立数据源：本地领取动作 vs 后台
        `getDailyCheckInUserList`查询签到记录是否存在）。该文件最近一次
        提交（2026-12-05）属于用户memory记录的"每日签到新类型需求"独立
        任务的核心产物（已验证通过上线），处理时只做纯追加check副作用，
        未改动任何既有判定语义：
        - `validateSingleActivity`（导出但目前项目内无调用方的独立函数，
          与`validateSingleActivityWithUser`逻辑同构但各自自洽）：返回前
          补1处check。
        - `validateDailySignIn`批量编排函数：循环内4个`allResults.push`
          分支（注册/登录失败、获取用户信息失败、无匹配活动、真实验证
          结果）全部改为先算出`result`/`skippedResult`变量、统一用同一个
          固定check名字判定`verifySuccess`字段、再push，确保4种分支都被
          同一check文案覆盖（不会出现只有失败分支调用check导致pass rate
          永远0%的问题；"无匹配活动"分支`verifySuccess:true`是既有既定
          语义，直接复用不做二次推导）。
        - `validateSingleActivityWithUser`本身不重复加check——其唯一
          消费者`validateDailySignIn`已在push点统一处理，遵循"编排层
          断言职责归属消费方"原则。
      - `signin/createSignin_dispatch.js`（标准驱动入口）、`signin/
        signin.test.js`（纯数据聚合查询类，按手动/自动receiveMode汇总）、
        `signin/signinValidation.test.js`（标准三段式驱动入口，setup
        致命错误已throw处理）均确认不改动。
      - `signin/signinApi.js`（纯API封装层，5个导出函数含1个write操作）
        确认不改动——判定应在消费方做；且该文件同样是"每日签到新类型
        需求"任务2026-12-05提交的产物（含一段很长的纠正说明注释），
        刻意规避避免干扰。
      - 以上2个被编辑文件（createSignin.js/signinValidation.js）均为对
        既有判定/返回逻辑的纯追加或等价替换，语法检查全部通过；涉及
        真实会员注册/充值/领奖写操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前六轮共处理了24个，还剩约2个小目录
        （orderSystem、partnerBonus（整体，此前已顺带处理其中1个判定点））
        待处理，以及2个大型目录（inviteTurntable约29个文件、signin/
        freeWeeklySuite约30+个文件）需单独分轮处理。

      **第七轮已完成（2026-12-23，2个目录：orderSystem/partnerBonus，共9
      个文件）**：
      - `orderSystem/createOrder.js`、`orderSystem/createOrdersystem.js`：
        两个独立的工单表单批量创建脚本（历史重复实现，各被不同入口引用，
        非本轮去重范畴）——均调用`/api/TenantForm/Create`，各补1处check
        （循环内固定文案"工单表单应能创建成功"）。payload里`formTitles.
        text`字段来自固定硬编码的`TRANSLATIONS`翻译字典（如"忘记登录
        密码""外部链接-已登陆"等20种工单分类名称），**不加markTitle()**
        ——这是产品侧固定的客服工单分类目录结构，不是"每次新建的动态
        测试记录标识"，加标记会直接污染生产环境真实的会员端客服入口
        分类名称，归为"新建类但字段值是固定产品字典，不适用加标记"的
        新子类。
      - `orderSystem/createOrder_dispatch.js`（标准驱动入口）、
        `orderSystem/oderyconfig.js`（纯配置数据，只有一个导出常量数组，
        无任何逻辑）均确认不改动。
      - `orderSystem/runCsReply.test.js`：客服/会员工单对话模拟脚本
        （已有2处图片上传check先例）——补3处check（工单锁定/客服回复
        提交/会员回复提交，均先算boolean变量再check再走原有if判断）；
        `adminSubmitReply`/`memberSubmitReply`两个底层请求封装函数
        延续"判定应在消费方做"原则不重复加check。
      - `orderSystem/runOrderTrigger.test.js`：前台未登录工单触发脚本
        ——setup阶段"环境巡检与自动修复"补2处check（新建/开启工单表单，
        非致命降级分支，不用throw）；default阶段核心判定"工单应能成功
        触发"补1处check；"获取前台工单列表失败即return"的前置依赖检查
        （非写操作）延续既定原则不加check。
      - `partnerBonus/runPartnerBonusLimit.test.js`：**真判定类**——
        核心判定点（会员准入场景触发结果 vs 预设expected，此前批次已
        顺带完成1处）本轮补充3个环境初始化辅助函数（`getOrCreateGroup`/
        `getOrCreateBasicTag`/`getOrCreateCompositeTag`）各1处check（"环境
        依赖XX应能确保存在"，提前return（已存在）和新建后判断两个分支
        都调用同一check名字，规避"check pass rate永远0%"陷阱）。
      - `partnerBonus/runPartnerBonusExec.test.js`：执行/压测类脚本——
        用专门的`libs/monitor/perfMetrics.js`性能监控机制（`SUCCESS_
        RATES`/`ERROR_COUNTERS`等Rate/Counter指标，可配阈值）记录注册/
        投注/提现成功率，这套机制在更早批次`workOrderSuite`里已确认为
        等价于k6原生check()的判定表达方式，不重复叠加check()。确认
        不改动。
      - `partnerBonus/runPartnerBonusVerify.test.js`：**CLI风格数据统计
        报表对比工具**——`buildDiff`函数从本地按规则计算的合伙人奖励
        （独立数据源：本地计算 vs 系统报表`sysRow`，金额对比带±0.01
        浮点容差）产出`isMatch`字段完整表达判定结果，`printVerifyReport`
        打印一致/差异统计供人工阅读——沿用`retention/retentionVerify.js`
        既定先例，不接入check()。确认不改动。
      - 以上被编辑的5个文件（createOrder.js/createOrdersystem.js/
        runCsReply.test.js/runOrderTrigger.test.js/runPartnerBonusLimit.
        test.js）均为对既有判定/返回逻辑的纯追加或等价替换，语法检查
        全部通过；涉及真实工单创建/客服对话/会员邀请注册充值投注写
        操作，按惯例未实跑。
      - **剩余工作量**：28个子目录里前七轮共处理了26个，还剩2个大型
        目录（inviteTurntable约29个文件、signin/freeWeeklySuite约
        30+个文件）需单独分轮处理，"activity下其余子目录"批次即可
        收尾。
  - **第八轮（inviteTurntable，29个文件，超大目录，分子批次处理）**：
    - 子批次1（创建类+API封装层+查询类，4个文件）：
      - `createInviteTurntable.js`：邀请转盘活动配置类（普通模式Update/
        故事模式Add，`configName`是固定字符串"默认配置"/"故事模式"，
        不需markTitle）——核心创建函数`createInviteTurntableConfig`的
        3分支判定（成功/已存在msgCode6040也算成功/失败）前补1处check
        （"邀请转盘配置应能创建成功（或已存在）"）；`handleMultipleConfigs`
        通用框架已有check不重复加。
      - `createInviteTurntable_dispatch.js`（标准驱动入口）、
        `inviteTurntable.test.js`（纯数据聚合查询类，按userId分组汇总
        提现金额/人数/次数）、`inviteTurntableApi.js`（8个导出函数均为
        纯API封装层：配置获取/更新、点击旋转/分享/提现等）——均确认
        不改动，判定应在消费方做。
    - 子批次2（出款自动审核规则验证类，9个文件，一组"Runner(Node CLI
      包装器)+Verify(k6判定脚本)"配对，另有1个一次性debug探针）：
      - `auditProbe.js`：文件头注明"临时排查...用完删"的一次性debug
        probe，纯console.log打印某用户device/ip/首充/同设备同IP关联数/
        提现记录，无判定逻辑——确认不改动，不属于验证/判定类范畴。
      - `auditRunner.js`/`auditFPRunner.js`/`auditG3Runner.js`/
        `auditRuleRunner.js`：均为纯Node CLI包装器（`require('child_
        process').spawn`调用对应`*Verify.js`的k6子进程，通过正则解析
        stdout/stderr里`##AUDIT##`/`##AUDITFP##`/`##A##`/`##C##`/`##U##`
        等base64编码marker，`printReport`/`report`打印对比报表）——与
        `rechargeWheelVerifyRunner.js`既定先例同类，不接入k6 check。
        确认不改动。
      - `auditVerify.js`（R1-R5渠道+轮次拒绝/通过规则）、`auditFPVerify.js`
        （R7/R8浏览器指纹拒绝规则，需求2142）、`auditRuleVerify.js`
        （通过规则含累计组二）：三者均为**真判定类**——核心判定点`match`/
        `pass`（独立数据源：CASE配置预期`expect` vs 后台
        `GetPageListWithdrawRecord`查询到的实际`auditState`）此前只产出
        `##AUDIT*##`marker给Node包装器解析展示，未接入k6原生check；每个
        文件都有唯一的"结果输出汇聚函数"（`emitResult`/`A`），所有互斥
        分支（造数失败提前return/正常走完查询比对）都统一调用该函数，
        故在该函数内部统一补1处check（覆盖所有分支，规避"check pass
        rate永远0%"陷阱），不改动调用点本身。
      - `auditG3Verify.js`（条件组三新增，1249行超大文件，需求2142
        k6-go已验证通过的延伸）：同样**真判定类**，核心判定`ok`字段
        （独立数据源：预设`expect` vs 观测`actual`，叠加造数无误+提现
        历史复核一致三重条件）汇聚于`emit('A', {...ok...})`——7处调用点
        全部走同一个`emit`函数，故在`emit`函数内部按`kind==='A'`分支
        补1处check（不影响`emit('C',...)`规则配置/`emit('U',...)`账号
        记录这两类非业务判定的marker输出）。
      - 以上被编辑的5个文件（createInviteTurntable.js/auditVerify.js/
        auditFPVerify.js/auditG3Verify.js/auditRuleVerify.js）均为对
        既有marker输出逻辑的纯追加check副作用，未改变判定语义，语法
        检查全部通过；涉及真实邀请注册/充值/转盘提现写操作，按惯例
        未实跑。
    - 子批次1+2汇总：`git status --short`确认改动范围为预期的5个文件
      （上述已编辑的5个），其余4个Runner包装器+1个debug探针+API封装层
      +查询类+驱动入口共5个文件均未改动，符合预期。
    - 子批次3（主验证大文件×3，均已是`.test.js`命名但此前零check接入）：
      - `verifyInviteTurntable.test.js`（919行）：总代注册→开转盘→
        旋转→邀请下级→充值→提现的完整流程驱动脚本，每个步骤都有
        `if (!xxxResult.success) return {success:false,step:'xxx'}`
        式健康判断，但无独立数据源的业务预期对比——判定为**驱动/造数
        类**。在唯一消费点（`default`函数调用`runGeneralAgentFlow`后）
        补1处check（"总代邀请转盘完整流程应能跑通"），覆盖该流程所有
        失败分支，不在每个子步骤内部逐一加check（避免过度设计）。
      - `verifyInviteTurntableManualSpin.test.js`（700行）：9轮手动
        旋转策略(A/B/C)压力测试，复用前者的`registerGeneralAgent`等
        函数；文件自身注释明确"不管次数对不对、不做客户端预判断，直接
        发请求，只看后端怎么处理"——探索性验证，同样在`default`函数
        唯一消费点补1处check（"总代邀请转盘手动旋转流程应能跑通"），
        不强行判定每轮旋转次数这类无固定expected的探索性数据。
      - `verifySameDeviceInvite.test.js`（533行）：验证同设备(并发/
        跨轮/总代自刷三种场景)注册只计一次邀请次数——**关键发现**：
        三个场景的`print*Report`函数全部只打印"预期邀请次数=XXX，
        【请后台手动核查】"，脚本本身**没有任何后端可查的"实际邀请
        次数"字段**可做自动对比(`getUserInvitedWheelInfo`只能查到转盘
        累计金额，查不到次数)，核心业务预期天然无法程序化判定，维持
        原有"人工核查"设计不动。仅在`default`函数两个造数前置健康点
        （总代注册`agentReg.success`、`ensureWheelConfig`配置检查）
        各补1处check，作为造数类脚本的基础健康信号。
      - 以上被编辑的3个文件均为对既有流程判断的纯追加check副作用，
        语法检查全部通过；涉及真实邀请注册/充值/转盘旋转/提现写
        操作，按惯例未实跑。
    - 子批次1+2+3汇总：`git status --short`确认改动范围为预期的8个
      文件（5个+3个），其余文件（4个Runner包装器+1个debug探针+API
      封装层+查询类+驱动入口）均未改动，符合预期。
    - 子批次4（留存+每日发放类，6个文件，同样"Runner(Node CLI包装器)
      +Verify(k6脚本)"配对模式）：
      - `retentionLoginRunner.js`/`inviteWheelDailyGrantRunner.js`：
        均为纯Node CLI包装器（spawn调用对应k6脚本，解析`##ROW##`/
        `##SUM##`/`##R##`marker打印报表+落档）——与既定先例同类，
        确认不改动。`inviteWheelRunner.js`：同样是纯Node CLI包装器，
        但职责是落盘账号状态文件（k6沙箱不能写文件，用`ndjsonStore`
        按account覆盖合并写入`state/accounts_<tenantId>.ndjson`）——
        确认不改动。
      - `retentionLoginVerify.js`：真实留存核验（以后台登录日志为
        判定依据，解决"多人共用后台登录导致本地txt统计偏低"的偏差），
        逐号打印`##ROW##`1/0 明细+`##SUM##`次日/三日留存率百分比——
        **纯统计类留存核验**，无`expect`字段可对比，延续`retention/
        retentionVerify.js`既定先例，不接入check()。确认不改动。
      - `inviteWheelRetention.day.js`：每日造数脚本（新注册总代走完整
        邀请转盘流程 + 老账号按概率模拟登录/重新参与/裂变），生成数据
        供`retentionLoginVerify.js`核验，本身无业务判定——**纯造数
        类**。`registerWithRetry`已内置重试降级容错，`runWheelRounds`
        内每步失败都是`continue`容错（非致命），均不加check；仅在
        `runNewAgents`入口对"新总代注册"结果补1处check作为造数类脚本
        的基础健康检查信号。
      - `inviteWheelDailyGrantVerify.js`：验证"每天00点免费次数发放"
        （印度时区），循环轮询`GetUserInvitedWheelInfo.userInvitedWheelCount`
        ≥1即判定发放成功——**真判定类**，唯一判定输出函数`R()`（2个
        调用点：等待跨天超时异常分支、正常轮询分支）内部统一补1处
        check（覆盖两个互斥分支，规避"check pass rate永远0%"陷阱）。
      - 以上被编辑的2个文件（inviteWheelRetention.day.js/
        inviteWheelDailyGrantVerify.js）均为纯追加check副作用，语法
        检查全部通过；涉及真实邀请注册/登录/充值/转盘写操作，按惯例
        未实跑。
    - 子批次1-4汇总：`git status --short`确认改动范围为预期的10个
      文件（5+3+2），其余5个Node CLI包装器+1个debug探针+API封装层
      +查询类+驱动入口均未改动，符合预期。
    - 子批次5（提现相关审计类，6个文件，同样"Runner(Node CLI包装器)+
      Verify(k6脚本)"配对模式，三组用例测的都是"并发/重放提现 → 查后台
      订单数增量，判定是否产生超过1笔重复订单"这同一类重复提现/竞态
      防护）：
      - `withdrawConcurrentRunner.js`/`withdrawTwiceRoundsRunner.js`/
        `withdrawTwiceRunner.js`：均为纯Node CLI包装器（spawn调用对应
        k6脚本，解析`##C##`/`##W##`marker打印报表+落档）——确认不
        改动。
      - `withdrawConcurrentVerify.js`：CONC个VU同时对同一笔转盘奖金
        发起提现（竞态条件探测），`teardown`里对比提现前后订单数
        `delta`——**真判定类**，唯一判定点补1处check（`delta<=1`，
        覆盖"刚好1笔/0笔全被拒"两种正常情形，只有`delta>1`才是重复
        提现漏洞）。
      - `withdrawTwiceRoundsVerify.js`：多轮(默认2轮)，每轮都用【完全
        相同的payload】重放提现——**真判定类**，判定点在`default`函数
        循环体内（每轮各自独立判定但逻辑相同），用固定check名字（不
        拼接`round`动态值）补1处check（`d2===0`，即相同payload重放
        不应再产生新订单），让k6自动聚合多轮的通过率。
      - `withdrawTwiceVerify.js`：单轮版（同上逻辑的非多轮简化版），
        同样在`default`函数末尾判定点补1处check（`d2===0`）。
      - 以上3个被编辑文件均为对既有判定逻辑的纯追加，语法检查全部
        通过；涉及真实提现/竞态并发写操作，按惯例未实跑。
    - 子批次6（代理通知流程，1个文件）：
      - `agentFullNotifyFlow.test.js`：文件头注释明确"总代全链路造数
        (为触发后台「自动通知」)"——角色是**纯造数类**（文件名虽带
        `.test.js`后缀但职责是造数非验证，跟之前确认的多个同类文件
        一致），目的是依次触发会员注册/充值/邀请转盘审核/申请提现/
        提现到账这几种后台自动通知，全程无独立数据源的业务预期对比，
        每个子步骤失败都是`console.warn/error`降级容错继续往下走。
        按"驱动/造数类大流程脚本在关键造数步骤补1处基础健康检查"
        原则，在"总代本轮充值"(`summary.selfRecharge`)判定点补1处
        check——这是后续转盘审核/提现链路能走通的基础健康信号，且
        有明确boolean结果，不强行在其余降级容错步骤逐一加check。
        语法检查通过；涉及真实总代全链路写操作（注册/充值/投注/
        提现/后台出款），按惯例未实跑。
    - **inviteTurntable目录（第八轮）全部29个文件处理完毕**：
      `git status --short -- tests/api/activity/inviteTurntable/`
      确认改动范围为预期的14个文件（子批次1的1个+子批次2的4个+
      子批次3的3个+子批次4的2个+子批次5的3个+子批次6的1个），14个
      文件批量语法检查全部通过；其余15个文件（6个Node CLI包装器+
      1个一次性debug探针+API封装层+纯统计类留存核验+查询类）均确认
      不改动，符合既定分类原则。
    - **第九轮（signin，含freeWeeklySuite子目录）已完成**（2026-12-23，
      signin本层6个文件+freeWeeklySuite子目录30个文件，共36个文件）：
      - signin本层：`createSignin.js`/`signinValidation.js`补check，
        `signinValidation.test.js`已补check并语法检查通过（均为更早
        批次处理，本轮一并确认收尾）；`createSignin_dispatch.js`（标准
        驱动入口）、`signinApi.js`（纯API封装层）、`signin.test.js`
        （纯查询展示类）确认不改动。
      - freeWeeklySuite辅助模块组（7个纯lib文件，均无`export default
        function`独立运行入口，确认不改动）：`accountRoles.js`/
        `freeWeeklySigninConfig.js`/`vipProgressHelper.js`/
        `freeWeeklySigninApi.js`/`createFreeWeeklySignin.js`（纯API
        封装函数`createFreeWeeklyActivity`）/`dailyRoutineAdvance.js`
        （已自带check确认未改动）/`seedAllMerchantsRunner.js`（纯
        Node CLI包装器）。
      - freeWeeklySuite造数类（5个文件，按"三类脚本分类法"的驱动/
        造数类，补基础健康检查或正反例判定）：
        - `seedAccounts.js`：补1处造数健康检查check。
        - `createFreeWeekly3003.js`：两步结构，第一步正式创建活动补
          造数健康检查check，第二步VIP范围重叠故意撞测试补
          `success===false`判定（对应I04用例）。
        - `createFreeWeekly3006.js`：单步创建，补1处造数健康检查
          check。
        - `createFreeWeekly3007.js`：两步结构，第一步maxTimes=7超
          范围故意触发保存校验补`success===false`判定（对应E21
          用例），第二步正式创建补造数健康检查check。
        - `createInheritanceTestActivities3006.js`：`buildAndEnable`
          辅助函数内补1处造数健康检查check（覆盖两个继承验证专属
          活动的创建）。
        - 以上5个文件均为纯追加check副作用，未改变既有判定语义，
          语法检查（`node --input-type=module --check`）全部通过。
      - freeWeeklySuite验证/探测/查询类（18个文件，均已自带大量精确
        `check()`断言，`git status --short`逐一确认均未被本轮改动，
        判定全部跳过，是开发者/用户本人原本就写好的）：
        `freeWeeklySigninVerify.js`（Day1核心验证，10+维度）/
        `freeWeeklySigninVerify3003.js`（3003商户G16~G19验证）/
        `freeWeeklySigninVerify3006.js`（3006商户缺口覆盖）/
        `freeWeeklySigninVerify3007.js`（3007商户缺口覆盖）/
        `batchVipTransitionSimulate3006.js`（批量跨VIP段过渡模拟）/
        `dec05RecheckYesterdayAccounts.js`（一次性复查脚本）/
        `g13CloseEditReopen3002.js`（SW-G13关闭编辑重开验证）/
        `legacyAndBasicFlowVerify3006.js`（主流程+异常点验证）/
        `mondayResetVerify1214.js`（周一重置专项验证）/
        `riskScenariosVerify.js`（资金/刷奖风险场景补测）/
        `sameDayBugFullProbe.js`（同日先签老类型升VIP探测）/
        `typeRoutingVerify3004.js`（新老类型路由+D10验证）/
        `vipDowngradeCrossDayProbe.js`（VIP锁定跨天归属探测）/
        `vipSegmentInheritanceSameDayVerify3006.js`（同日即时VIP段
        继承验证，5场景）/`vipSegmentInheritanceVerify3006.js`（跨
        天VIP段继承验证，含压缩版dayFast2/3+完整版day1~day8，6场景，
        74处check）/`weeklyResetRoutingVerify.js`（新自然周重置后
        路由复核）/`activityReportVerify.js`（活动报表统计口径核对，
        SW-H08~H14全覆盖）/`expiredForfeitVerify.js`（充值加赠过期
        作废验证）。
      - **signin目录（含freeWeeklySuite子目录）全部36个文件处理完毕**：
        `git status --short -- tests/api/activity/signin/`确认改动
        范围为预期的8个文件（本层3个+freeWeeklySuite子目录5个），
        全部8个文件批量语法检查通过；其余28个文件均确认不改动或
        已自带check，符合既定分类原则。
    - **全量核查确认：activity目录下全部31个子目录已处理完毕**
      （2026-12-23）——通过`git status --short -- tests/api/activity/`
      全量核对发现，除本文档逐轮记录过的目录外，`luckyDoubleBonus`/
      `memberLimitAdapter`/`newagent`/`orderSystem`/`partnerBonus`/
      `ranking`/`rechargeGiftPack`/`rechargeWheel`/`rescue`/`tag`/
      `weekCard`/`withdrawalTimeout`这12个此前未在本文档单独记录过
      的子目录，实际在更早的会话轮次中已经处理完成（改动已存在于
      工作区但未及时文档化）。本次补做的核查动作：
      1. 对`git status --short -- tests/api/activity/`列出的全部
         "M"状态文件（约60+个）跑批量`node --input-type=module
         --check`语法检查，全部通过（ALL_SYNTAX_OK）。
      2. 抽查`memberLimitAdapter`（3个文件）与`rechargeWheel`/
         `orderSystem`/`partnerBonus`的实际diff内容，确认改动模式
         均为"纯追加check()副作用+未改变既有if分支判定语义"，符合
         既定改造原则，无逻辑破坏。
      3. 发现1个未追踪新文件`champion/identifyChampionTestData.js`
         ——Champion类"无自由字段，按时间窗口+vendorCode/gameCode
         特征值识别候选记录"的只读复用helper（计划(b)出厂标记方案
         里为Champion这类无法打标记的对象沉淀的产物），纯只读查询
         展示类，不做任何删除/下线动作，符合既定分类原则不需要补
         check()，语法检查通过。
      4. `codeWashing`目录经核实未出现在git status改动列表里——
         与第一轮记录的结论一致（`createCodeWashing.js`是TODO未
         完成脚本，核心判定已下沉到共享模块`activityConfigHandler.js`，
         脚本本身不需要额外改动）。
      **结论：activity目录下全部31个子目录（第一轮6个+champion/
      inmail/withdraw含ifscSuite/agentHierarchy/workOrderSuite/
      blacklistDeviceSuite/systemActive/signin含freeWeeklySuite共8个
      独立批次+本次核查确认的12个此前已完成但未文档化的目录+
      codeWashing确认不改动）全部处理完毕，"activity下其余子目录"
      批次正式收尾。**
- [x] user 下其余子目录——✅ 已全部完成（2026-12-23）。
      `tests/api/user/` 目录结构：本层7个文件 +
      `blacklistDeviceSuite`子目录4个文件（主文件+3个lib，更早批次
      已处理）+ `userProfile`子目录5个文件，共16个文件。
      **本层7个文件**：
      - `userManagement.js`/`userAccountApi.js`——纯API封装层lib
        模块（导出查询/登录工具函数），无独立运行入口，不改动。
      - `agentTeamReport.test.js`——纯统计类代理团队报表（对比核心
        指标并打印表格），无预设expect字段，与`retentionLoginVerify.js`
        "纯统计类留存核验"既定先例同类，不改动。
      - `analyzeNicknames.js`——纯Node CLI离线分析工具（非k6脚本，
        `#!/usr/bin/env node`），已自带退出码判定机制
        （`process.exit(duplicateCount > 0 ? 1 : 0)`），不改动。
      - `duplicateUserDetect.test.js`——纯只读查询展示类（相同会员
        信息检测），无expect/预期值，不改动。
      - `nickNameDuplicateCheck.test.js`——200 VU高并发压测脚本
        （验证后端昵称分配竞态条件），已用`options.thresholds`
        （`http_req_duration`/成功率阈值）覆盖聚合性能健康检查；
        真正的重复检测依赖离线分析`analyzeNicknames.js`的退出码——
        这是k6`check()`per-VU局限性（无法跨VU聚合比较全局去重
        逻辑）导致的合理架构设计，不需要额外补充check()。
      - `testGetUserInfo.js`——真判定类脚本（测前台GetUserInfo接口），
        原本只用`throw new Error`判定失败、未接入k6原生check统计。
        **已编辑**：补充
        `check(userInfo, { 'GetUserInfo应能成功获取用户信息': () => userInfo !== null });`
        （纯追加，不替换原有throw逻辑），语法检查通过。
      **`userProfile`子目录5个文件**（`getUserInfo.test.js`/
      `updateUserGender.test.js`/`userInviteBind.test.js`/
      `userInviteBindConcurrent.test.js`/`userInviteBindMultiCode.test.js`）
      ——均已自带完整`check()`断言（覆盖`code=1`/`msgCode=0`等判定点），
      `git status --short`逐一确认均未被改动，判定全部跳过。其中后
      两个并发竞态测试脚本的check名字拼接了`exec.vu.idInInstance`/
      账号名/邀请码（违反"check名字不能拼接动态变量"的最佳实践），
      但属既有代码（非本批次新增）且是竞态测试场景下刻意的合理设计
      （需要分开观察每个VU各自的绑定结果，而非聚合统计），不属于本次
      改造范围，不做追溯性修正（避免越界破坏现有脚本逻辑）。
      **汇总**：`git status --short -- tests/api/user/`确认本批次
      共3个文件被改动（`blacklistDeviceSuite/lib/`下2个lib文件+
      `testGetUserInfo.js`），批量语法检查全部通过（SYNTAX_OK）。
- [x] 其余散落在各业务域、命名为小写 `verify*`/`audit*`/`probe*` 的文件——✅ 已全部完成
      （2026-12-23）。全项目 `find`+排除已规范的 `*Verify.js`/`*.test.js` 后，找到19个
      候选文件；其中4个（`verifyInviteTurntable.test.js`/
      `verifyInviteTurntableManualSpin.test.js`/`verifySameDeviceInvite.test.js`/
      `agentHierarchy/verifyAllGeneralAgents.test.js`）本身已是`.test.js`后缀，符合
      既定规约（后缀统一为`.test.js`，不要求文件名前缀大写开头），排除。剩余15个
      逐一读取判定角色，按架构分层分成4类：
      1. **Runner驱动层**（`auditFPRunner.js`/`auditG3Runner.js`/`auditRuleRunner.js`/
         `auditRunner.js`/`fbAd/verifyRechargeRunner.js`/`fbAd/verifyRetentionRunner.js`/
         `groupRechargeWithdrawReport/verifyReportRunner.js`，共7个）——全部是"Node
         包装器"：用`spawn('k6',...)`调用对应k6子脚本、解析标记行、打印汇总报表，部分
         已被scriptHub直接以`scriptPath`+`execMode:'node'`注册。`Runner`后缀本身就是
         项目里清晰一致的驱动层命名约定（与阶段0计划"驱动/入口脚本保持现状，不强加
         判定逻辑"原则吻合），维持现状不改名；强行套上`.test.js`反而会与它们spawn调用
         的k6子脚本（真正的判定逻辑所在）产生命名混淆。
      2. **被Runner调用的k6判定子模块**（`fbAd/verifyRecharge.js`/
         `fbAd/verifyRetention.day.js`/`groupRechargeWithdrawReport/verifyGroupAdmin.day.js`/
         `groupRechargeWithdrawReport/verifyLocalTenant.day.js`，共4个）——确认内部含
         MATCH/MISMATCH判定逻辑（`verifyRecharge.js`/`verifyRetention.day.js`，0个
         `check()`但有完整的自定义标记行判定输出，被Runner解析汇总；这是"用其他机制
         实现同等结构化记录"的既定先例延伸，不需要额外接入check）或纯数据采集
         （`verifyGroupAdmin.day.js`/`verifyLocalTenant.day.js`头部注释明确"只负责查
         并打印标记行，不做对比——对比逻辑统一在verifyReportRunner.js里做"）。这4个
         文件都**不能独立对外提供完整结果**（必须配合Runner才能拿到汇总判定），若
         改名为`.test.js`会误导使用者以为可以`k6 run xxx.test.js`直接拿到完整结果，
         属语义倒退，维持现状不改名。`.day`中缀是项目里"按天运行"的既定语义标记
         （与`inviteWheelRetention.day.js`同类），同样保留。
      3. **纯只读探测工具**（`rptDashboard/probeAccountPackageId.js`/
         `rptDashboard/probeChannelPackageMapping.js`/`rptDashboard/probePackageManageApi.js`，
         共3个）——头部注释均明确"探测工具"/"纯只读探测，不修改任何配置"，目的是摸清
         接口返回什么，不是判定预期=实际，不属于验证/判定类脚本，维持现状不改名。
      4. **临时排查脚本**（`activity/inviteTurntable/auditProbe.js`，1个）——头部注释
         明确"临时排查...用完删"，是一次性调试脚本，不属于命名规约范围，不处理
         （删除属高风险操作，且用户未明确要求，维持现状）。
      **本批次唯一执行的重命名**：`fbAd/verifyAttribution.js` → `verifyAttribution.test.js`
      ——该文件独立运行（无配套Runner）、内部自带2处`check()`判定、被scriptHub直接以
      `scriptPath`引用（无`execMode:'node'`，直接k6执行），完整符合"验证/判定类脚本
      本体"定义，是15个候选里唯一该重命名的。用`git mv`保留历史，同步更新了3处引用
      点：①scriptHub `fbAd.js`注册表的`scriptPath`字段；②文件自身头部注释里的3行
      用法示例；③`libs/NAMING_CONVENTION.md`里对该文件的历史提及（代码路径引用部分，
      历史回顾性文字保留原样）。全项目Grep确认旧文件名`verifyAttribution.js`（不带
      `.test`）已无残留代码引用。
      **顺带解决的技术债**：重命名过程中触碰到该文件，发现正是此前"activity剩余子
      目录"批次里记录的"已发现但刻意不处理的同类问题"（`verifyAttribution.js:113`
      的check只在`!row`失败分支触发、永远硬编码`false`，成功分支从不触发，pass rate
      恒为0%）——这正是"留待处理fbAd域时再一并解决"的时机，已修复：把check调用挪到
      循环顶部、对每个账号都调用、表达式改为实时计算的`() => !!row`，原有业务逻辑
      （`if (!row) {...continue;}`）一字不改。
      **语法检查**：`verifyAttribution.test.js`/`scriptHub/registry/scripts/fbAd.js`
      （CommonJS格式单独用`node --check`）均通过。
      **发现但非本批次范围的事实**：`k6/libs/NAMING_CONVENTION.md`本身经`git status`
      核实从未被git追踪（非`.gitignore`排除，只是一直未`git add`），没有任何commit
      历史保护；这不是账号/密钥类红线文件，但作为记录全部改造进度的核心文档长期
      零版本历史存在丢失风险，留待用户决定是否需要纳入版本控制（不擅自执行commit/add，
      遵循"只在用户明确要求时才commit"的既定规则）。
