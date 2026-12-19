# 读取 credentials/test_accounts.env，拼接 -e 参数后调用 maestro CLI 跑登录冒烟测试
# 用法：在 maestro_ar777 目录下执行 .\scripts\run-smoke.ps1

$ErrorActionPreference = "Stop"
$envFile = Join-Path $PSScriptRoot "..\credentials\test_accounts.env"

if (-not (Test-Path $envFile)) {
    Write-Error "找不到 $envFile，请先复制 credentials/test_accounts.env.example 为 test_accounts.env 并填入真实测试账号"
    exit 1
}

$envArgs = @()
Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -eq "" -or $line.StartsWith("#")) { return }
    $key, $value = $line -split "=", 2
    $envArgs += "-e"
    $envArgs += "$key=$value"
}

$flowPath = Join-Path $PSScriptRoot "..\flows\smoke\login_smoke.yaml"
maestro test @envArgs $flowPath
