# maestro_ar777 —— Flutter App UI 自动化（Maestro）

目标 App：`com.ar3004.fb.app`（Flutter）。基于 Maestro MCP 验证通过，用 MCP 代替裸 `maestro` CLI
以规避 Windows + USB 真机下反复出现的 `DeviceServerDiedException` 连接不稳定问题（MCP 链路下该问题
仍可能间歇出现，但可直接重试恢复，不是持续性阻断）。

## 目录结构

```
maestro_ar777/
├── config.yaml                        # Maestro workspace 配置，声明 flows 匹配规则
├── credentials/
│   ├── test_accounts.env.example      # 账号/密码变量名模板（进 git）
│   └── test_accounts.env              # 真实测试账号（.gitignore 排除，不进 git）
├── flows/
│   ├── base/
│   │   └── login.yaml                 # 登录基类：供其他用例通过 runFlow 复用
│   └── smoke/
│       └── login_smoke.yaml           # 登录基类本身的冒烟测试
└── scripts/
    └── run-smoke.ps1                  # 读取 test_accounts.env 并调用 maestro CLI 跑冒烟测试
```

## 凭据管理（⚠️ 务必遵守）

账号密码**不写死**在任何 flow yaml 里，`flows/base/login.yaml` 只引用
`${MAESTRO_TEST_ACCOUNT}` / `${MAESTRO_TEST_PASSWORD}` 两个变量，运行时注入：

1. 首次使用：复制 `credentials/test_accounts.env.example` 为 `credentials/test_accounts.env`，
   填入真实测试账号。
2. `credentials/test_accounts.env` 已被 `.gitignore` 排除，**不会提交到 git**。
3. 遵循仓库根目录 `CLAUDE.md` 红线规则精神：该文件命名、存放位置均与主仓库 `.env` 明确区分
   （放在本项目独立的 `credentials/` 子目录、文件名带业务语义），**禁止删除/覆盖清空**，
   清理临时文件时不要在本目录下创建与它同名的临时副本。

## 如何运行

### 方式 A：通过 Maestro MCP（推荐，与本项目验证方式一致）

在 Claude 对话里，让 Claude 调用 MCP 的 `run` 工具并传入 `env` 参数：

```
run({
  device_id: "<list_devices 返回的设备号>",
  files: ["flows/smoke/login_smoke.yaml"],
  env: { MAESTRO_TEST_ACCOUNT: "xxx", MAESTRO_TEST_PASSWORD: "xxx" }
})
```

或者在其他 UI 自动化用例的 flow 文件里直接复用登录基类：

```yaml
appId: com.ar3004.fb.app
---
- launchApp
- runFlow:
    file: ../base/login.yaml   # 相对路径按实际文件位置调整
# 登录完成后继续写你自己的测试步骤……
```

调用时同样通过 MCP `run` 工具的 `env` 参数注入 `MAESTRO_TEST_ACCOUNT` / `MAESTRO_TEST_PASSWORD`。

### 方式 B：裸 CLI

```powershell
maestro test -e MAESTRO_TEST_ACCOUNT=xxx -e MAESTRO_TEST_PASSWORD=xxx flows/smoke/login_smoke.yaml
```

或者直接跑封装好的脚本（自动从 `credentials/test_accounts.env` 读取）：

```powershell
.\scripts\run-smoke.ps1
```

## 登录基类说明（`flows/base/login.yaml`）

该 flow 做了以下兼容处理，均来自实测踩坑后的修正：

- 先判断当前是否处于"验证码登录"模式（页面显示 "Password Login" 切换按钮），
  若是则先点击切到密码登录模式；若已经在密码登录模式则跳过，保证从任意登录入口状态
  进入都能正常工作。
- 输入密码后、点击登录按钮前，**必须**先执行 `hideKeyboard`。否则软键盘会遮挡住
  "Sign Up/Sign In" 按钮，导致 Maestro 报 `Element not found` 定位失败（这是实测踩过的坑）。

## 后续扩展

新增其他 UI 自动化用例时，建议：

- 新 flow 放在 `flows/<功能名>/` 下，复用 `flows/base/login.yaml` 作为登录前置步骤；
- 若后续有登出、注册等公共流程，同样放进 `flows/base/`，保持"基类"目录的组织方式一致；
- 账号密码一律走环境变量注入，不要新增任何硬编码凭据的 flow 文件。
