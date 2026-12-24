param(
  [string]$Version = "0.2.2",
  [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ReleaseRoot = Join-Path $RepoRoot "release"
$BundleName = "OmniPage-Bridge-v$Version-win-x64"
$StageDir = Join-Path $ReleaseRoot $BundleName
$ZipPath = Join-Path $ReleaseRoot "$BundleName.zip"

Write-Host "=== Packaging $BundleName ===" -ForegroundColor Cyan

# 1. Build all workspaces cleanly
if (-not $SkipBuild) {
  Push-Location $RepoRoot
  try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
  } finally {
    Pop-Location
  }
}

# 2. Prepare clean staging directory
if (Test-Path $StageDir) {
  Remove-Item -Path $StageDir -Recurse -Force
}
if (Test-Path $ZipPath) {
  Remove-Item -Path $ZipPath -Force
}
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "extension") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "daemon") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "bin") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "scripts") | Out-Null

# 3. Copy built Chrome/Edge MV3 extension
Copy-Item -Path (Join-Path $RepoRoot "apps\extension\dist\*") -Destination (Join-Path $StageDir "extension") -Recurse -Force
Write-Host "[1/6] Copied browser extension -> extension/" -ForegroundColor Green

# 4. Copy compiled daemon + standalone production package.json + runtime node_modules
Copy-Item -Path (Join-Path $RepoRoot "apps\bridge-daemon\dist") -Destination (Join-Path $StageDir "daemon\dist") -Recurse -Force

$DaemonPkg = @{
  name = "@omnibridge/bridge-daemon"
  version = $Version
  type = "module"
  main = "./dist/server.js"
  dependencies = @{
    "@google/genai" = "^3.11.1"
    "@modelcontextprotocol/sdk" = "^1.10.0"
    "ws" = "^8.18.1"
    "zod" = "^3.24.2"
  }
}
[System.IO.File]::WriteAllText(
  (Join-Path $StageDir "daemon\package.json"),
  ($DaemonPkg | ConvertTo-Json -Depth 5),
  (New-Object System.Text.UTF8Encoding($false))
)

# Install production-only dependencies into daemon/node_modules (no devDependencies!)
Push-Location (Join-Path $StageDir "daemon")
try {
  & npm.cmd install --omit=dev --no-audit --no-fund --prefer-offline
  if ($LASTEXITCODE -ne 0) { throw "npm install --omit=dev failed for release daemon" }
} finally {
  Pop-Location
}

# Bundle compiled @omnibridge/shared directly into daemon/node_modules/@omnibridge/shared
$SharedDest = Join-Path $StageDir "daemon\node_modules\@omnibridge\shared"
New-Item -ItemType Directory -Force -Path $SharedDest | Out-Null
Copy-Item -Path (Join-Path $RepoRoot "packages\shared\package.json") -Destination $SharedDest -Force
Copy-Item -Path (Join-Path $RepoRoot "packages\shared\dist") -Destination (Join-Path $SharedDest "dist") -Recurse -Force
Write-Host "[2/6] Bundled standalone daemon & production runtime dependencies -> daemon/" -ForegroundColor Green

# 5. Compile zero-window Windows GUI Native Host launcher -> bin/omnibridge-native-host.exe
$CscExe = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $CscExe)) {
  $CscExe = "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
$NativeExeOut = Join-Path $StageDir "bin\omnibridge-native-host.exe"
& $CscExe /nologo /target:winexe /optimize+ "/out:$NativeExeOut" (Join-Path $RepoRoot "scripts\NativeHostLauncher.cs")
if ($LASTEXITCODE -ne 0) { throw "Failed compiling NativeHostLauncher.cs" }
Write-Host "[3/6] Compiled silent WinExe Native Host launcher -> bin/omnibridge-native-host.exe" -ForegroundColor Green

# 6. Copy sync hook & generate self-contained Windows install / uninstall scripts
Copy-Item -Path (Join-Path $RepoRoot "scripts\sync-antigravity-ls.mjs") -Destination (Join-Path $StageDir "scripts\sync-antigravity-ls.mjs") -Force

$InstallPs1 = @'
param(
  [string]$ExtensionId = "dklakjfijgonjagdnhkobjppoibeeifo",
  [switch]$SkipMcp
)

$ErrorActionPreference = "Stop"

$HostName = "com.omnibridge.host"
$PkgRoot = Split-Path -Parent $PSScriptRoot
$BridgeDir = Join-Path $env:USERPROFILE ".omni-bridge"
$NativeExeSrc = Join-Path $PkgRoot "bin\omnibridge-native-host.exe"
$NativeExeDst = Join-Path $BridgeDir "omnibridge-native-host.exe"
$LauncherTargetTxt = Join-Path $BridgeDir "launcher-target.txt"
$NativeManifestPath = Join-Path $BridgeDir "$HostName.json"
$NativeJsPath = Join-Path $PkgRoot "daemon\dist\native-host.js"
$ServerJsPath = Join-Path $PkgRoot "daemon\dist\server.js"
$StdioProxyJsPath = Join-Path $PkgRoot "daemon\dist\mcp\stdio-proxy.js"
$SyncHookMjsPath = Join-Path $PkgRoot "scripts\sync-antigravity-ls.mjs"
$ExtDir = Join-Path $PkgRoot "extension"

$ChromeRegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$EdgeRegKey = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"

Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  OmniPage Bridge (Windows) 一键安装程序" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Check Node.js >= 18
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Host "[错误] 未检测到 Node.js，请先安装 Node.js 18+ (https://nodejs.org/) 后重新运行。" -ForegroundColor Red
  exit 1
}
$NodeExe = $NodeCmd.Source
$NodeVer = (& $NodeExe -v).Trim()
Write-Host "[OK] 检测到 Node.js $NodeVer ($NodeExe)" -ForegroundColor Green

New-Item -ItemType Directory -Force -Path $BridgeDir | Out-Null

# 2. Stop previous daemon & native host if running
$DaemonLock = Join-Path $BridgeDir "daemon.json"
if (Test-Path $DaemonLock) {
  try {
    $LockObj = Get-Content $DaemonLock -Raw | ConvertFrom-Json
    if ($LockObj.pid) {
      Stop-Process -Id $LockObj.pid -Force -ErrorAction SilentlyContinue
    }
  } catch {}
}
Get-Process -Name "omnibridge-native-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

# 3. Install silent WinExe Native Host launcher
Copy-Item -Path $NativeExeSrc -Destination $NativeExeDst -Force
[System.IO.File]::WriteAllLines($LauncherTargetTxt, @($NodeExe, $NativeJsPath), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "[OK] 已安装静默 Native Host 启动器 -> $NativeExeDst" -ForegroundColor Green

# 4. Register Native Messaging Host for Edge & Chrome
$ManifestObj = @{
  name = $HostName
  description = "OmniPage Bridge Silent Local Daemon & MCP Launcher"
  path = $NativeExeDst
  type = "stdio"
  allowed_origins = @(
    "chrome-extension://$ExtensionId/"
  )
}
[System.IO.File]::WriteAllText($NativeManifestPath, ($ManifestObj | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

foreach ($regPath in @($ChromeRegKey, $EdgeRegKey)) {
  $parent = Split-Path -Parent $regPath
  if (-not (Test-Path $parent)) { New-Item -Path $parent -Force | Out-Null }
  New-Item -Path $regPath -Force | Out-Null
  Set-ItemProperty -Path $regPath -Name "(Default)" -Value $NativeManifestPath
}
Write-Host "[OK] 已注册 Edge & Chrome Native Messaging Host" -ForegroundColor Green

# 5. Seed active Antigravity Desktop endpoint if launched from Antigravity
if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
  $LsObj = @{
    lsAddress = $env:ANTIGRAVITY_LS_ADDRESS
    csrfToken = $env:ANTIGRAVITY_CSRF_TOKEN
    appDataDir = if ($env:ANTIGRAVITY_APP_DATA_DIR) { $env:ANTIGRAVITY_APP_DATA_DIR } else { Join-Path $env:USERPROFILE ".gemini\antigravity" }
    agentApiExe = if ($env:ANTIGRAVITY_AGENTAPI_EXE) { $env:ANTIGRAVITY_AGENTAPI_EXE } else { "" }
    updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  [System.IO.File]::WriteAllText((Join-Path $BridgeDir "antigravity-ls.json"), ($LsObj | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
}

# 6. Auto-configure MCP & Antigravity Desktop Hook/Sidecar
if (-not $SkipMcp) {
  $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $AgyConfigDir = Join-Path $env:USERPROFILE ".gemini\config"
  New-Item -ItemType Directory -Force -Path $AgyConfigDir | Out-Null

  # Antigravity MCP
  $AgyMcpFile = Join-Path $AgyConfigDir "mcp_config.json"
  $AgyJson = @{ mcpServers = @{} }
  if (Test-Path $AgyMcpFile) {
    Copy-Item -Path $AgyMcpFile -Destination "$AgyMcpFile.$Stamp.bak" -Force
    try {
      $Parsed = Get-Content -Path $AgyMcpFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($Parsed -and $Parsed.mcpServers) {
        $ServersMap = @{}
        foreach ($prop in $Parsed.mcpServers.PSObject.Properties) { $ServersMap[$prop.Name] = $prop.Value }
        $AgyJson = @{ mcpServers = $ServersMap }
      }
    } catch {}
  }
  $AgyJson.mcpServers["omni-browser-bridge"] = @{ command = $NodeExe; args = @($StdioProxyJsPath) }
  [System.IO.File]::WriteAllText($AgyMcpFile, ($AgyJson | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))

  # Antigravity SessionStart Hook
  $HooksFile = Join-Path $AgyConfigDir "hooks.json"
  $HooksMap = @{}
  if (Test-Path $HooksFile) {
    Copy-Item -Path $HooksFile -Destination "$HooksFile.$Stamp.bak" -Force
    try {
      $ParsedHooks = Get-Content -Path $HooksFile -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($prop in $ParsedHooks.PSObject.Properties) { $HooksMap[$prop.Name] = $prop.Value }
    } catch {}
  }
  $HooksMap["omni-browser-bridge-sync"] = @{
    SessionStart = @(
      @{ type = "command"; command = "`"$NodeExe`" `"$SyncHookMjsPath`""; timeout = 5 }
    )
    PreInvocation = @(
      @{ type = "command"; command = "`"$NodeExe`" `"$SyncHookMjsPath`""; timeout = 5 }
    )
  }
  [System.IO.File]::WriteAllText($HooksFile, ($HooksMap | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))

  # Antigravity Sidecar
  $SidecarDir = Join-Path $AgyConfigDir "sidecars\omni-browser-bridge"
  New-Item -ItemType Directory -Force -Path $SidecarDir | Out-Null
  $SidecarObj = @{
    command = $NodeExe
    args = @($ServerJsPath)
    restart_policy = "always"
    display_name = "OmniPage Browser Bridge"
    description = "Persistent background bridge connecting Edge/Chrome SidePanel with Antigravity Desktop App and Claude."
  }
  [System.IO.File]::WriteAllText((Join-Path $SidecarDir "sidecar.json"), ($SidecarObj | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

  # Claude MCP (~/.claude.json)
  $ClaudeJsonFile = Join-Path $env:USERPROFILE ".claude.json"
  if (Test-Path $ClaudeJsonFile) {
    Copy-Item -Path $ClaudeJsonFile -Destination "$ClaudeJsonFile.$Stamp.bak" -Force
    try {
      $CJson = Get-Content -Path $ClaudeJsonFile -Raw -Encoding UTF8 | ConvertFrom-Json
      $McpMap = @{}
      if ($CJson.mcpServers) {
        foreach ($prop in $CJson.mcpServers.PSObject.Properties) { $McpMap[$prop.Name] = $prop.Value }
      }
      $McpMap["omni-browser-bridge"] = @{ type = "stdio"; command = $NodeExe; args = @($StdioProxyJsPath) }
      $CJson | Add-Member -NotePropertyName "mcpServers" -NotePropertyValue $McpMap -Force
      [System.IO.File]::WriteAllText($ClaudeJsonFile, ($CJson | ConvertTo-Json -Depth 12), (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
  }

  # Codex MCP (~/.codex/config.toml)
  $CodexDir = Join-Path $env:USERPROFILE ".codex"
  $CodexToml = Join-Path $CodexDir "config.toml"
  New-Item -ItemType Directory -Force -Path $CodexDir | Out-Null
  $ExistingToml = if (Test-Path $CodexToml) { Get-Content -Path $CodexToml -Raw -Encoding UTF8 } else { "" }
  if ($ExistingToml -notmatch "\[mcp_servers\.omni_browser_bridge\]") {
    $EscNode = $NodeExe.Replace("\", "\\")
    $EscProxy = $StdioProxyJsPath.Replace("\", "\\")
    $Block = "`r`n[mcp_servers.omni_browser_bridge]`r`ncommand = `"$EscNode`"`r`nargs = [`"$EscProxy`"]`r`n"
    [System.IO.File]::WriteAllText($CodexToml, ($ExistingToml + $Block), (New-Object System.Text.UTF8Encoding($false)))
  }

  Write-Host "[OK] 已配置 Antigravity / Claude / Codex MCP 与桌面端同步 Hook" -ForegroundColor Green
}

# 7. Start Bridge Daemon silently in background
Start-Process -FilePath $NodeExe -ArgumentList "`"$ServerJsPath`"" -WindowStyle Hidden
Start-Sleep -Milliseconds 1200

try {
  $Health = Invoke-RestMethod -Uri "http://127.0.0.1:18971/health" -TimeoutSec 3
  if ($Health.ok) {
    Write-Host "[OK] 本地 Bridge Daemon 已在后台静默启动 (PID: $($Health.pid), 端口 18971)" -ForegroundColor Green
  }
} catch {
  Write-Host "[提示] 后台 Daemon 将在首次打开侧边栏时由 Native Host 自动拉起。" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "================ 下一步：加载浏览器扩展 ================" -ForegroundColor Cyan
Write-Host "1. 在 Edge 打开 edge://extensions（或在 Chrome 打开 chrome://extensions）"
Write-Host "2. 打开「开发人员模式」开关"
Write-Host "3. 点击「加载解压缩的扩展」，选择以下文件夹："
Write-Host ""
Write-Host "   $ExtDir" -ForegroundColor Yellow
Write-Host ""
Write-Host "4. 点击工具栏中的 OmniPage Bridge 图标，选择后台与模型即可开始使用！"
Write-Host "========================================================" -ForegroundColor Cyan
'@

$UninstallPs1 = @'
$ErrorActionPreference = "SilentlyContinue"

$HostName = "com.omnibridge.host"
$BridgeDir = Join-Path $env:USERPROFILE ".omni-bridge"
$ChromeRegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$EdgeRegKey = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"

Write-Host "正在停止 OmniPage Bridge 后台进程..." -ForegroundColor Yellow
$DaemonLock = Join-Path $BridgeDir "daemon.json"
if (Test-Path $DaemonLock) {
  try {
    $LockObj = Get-Content $DaemonLock -Raw | ConvertFrom-Json
    if ($LockObj.pid) { Stop-Process -Id $LockObj.pid -Force }
  } catch {}
}
Get-Process -Name "omnibridge-native-host" | Stop-Process -Force

foreach ($key in @($ChromeRegKey, $EdgeRegKey)) {
  if (Test-Path $key) {
    Remove-Item -Path $key -Force
    Write-Host "[已移除注册表] $key" -ForegroundColor Green
  }
}

Write-Host "已完成卸载清理。如需彻底删除本地配置与快照，可手动删除目录：$BridgeDir" -ForegroundColor Cyan
'@

[System.IO.File]::WriteAllText((Join-Path $StageDir "scripts\install-win.ps1"), $InstallPs1, (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText((Join-Path $StageDir "scripts\uninstall-win.ps1"), $UninstallPs1, (New-Object System.Text.UTF8Encoding($false)))

$InstallBat = "@echo off`r`nchcp 65001 >nul`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0scripts\install-win.ps1`"`r`npause`r`n"
$UninstallBat = "@echo off`r`nchcp 65001 >nul`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0scripts\uninstall-win.ps1`"`r`npause`r`n"
[System.IO.File]::WriteAllText((Join-Path $StageDir "一键安装.bat"), $InstallBat, (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText((Join-Path $StageDir "卸载清理.bat"), $UninstallBat, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "[4/6] Generated Windows install & uninstall scripts" -ForegroundColor Green

# 7. Copy README.md into release root
$ReadmeSrc = Join-Path $RepoRoot "README.md"
if (Test-Path $ReadmeSrc) {
  Copy-Item -Path $ReadmeSrc -Destination (Join-Path $StageDir "README.md") -Force
  Write-Host "[5/6] Copied README.md -> release root" -ForegroundColor Green
} else {
  Write-Host "[5/6] Warning: README.md not found at repo root" -ForegroundColor Yellow
}

# 8. Create ZIP archive
Compress-Archive -Path $StageDir -DestinationPath $ZipPath -CompressionLevel Optimal -Force
$ZipSizeMb = [Math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
Write-Host "[6/6] Created Windows release archive: $ZipPath ($ZipSizeMb MB)" -ForegroundColor Cyan
