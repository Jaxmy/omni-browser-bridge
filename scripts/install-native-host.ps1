param(
  [string]$ExtensionId = "dklakjfijgonjagdnhkobjppoibeeifo",
  [switch]$SkipMcp,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

$HostName = "com.omnibridge.host"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BridgeDir = Join-Path $env:USERPROFILE ".omni-bridge"
$NativeExePath = Join-Path $BridgeDir "omnibridge-native-host.exe"
$LauncherTargetTxt = Join-Path $BridgeDir "launcher-target.txt"
$NativeManifestPath = Join-Path $BridgeDir "$HostName.json"
$NativeJsPath = Join-Path $RepoRoot "apps\bridge-daemon\dist\native-host.js"
$ServerJsPath = Join-Path $RepoRoot "apps\bridge-daemon\dist\server.js"
$StdioProxyJsPath = Join-Path $RepoRoot "apps\bridge-daemon\dist\mcp\stdio-proxy.js"
$SyncHookMjsPath = Join-Path $RepoRoot "scripts\sync-antigravity-ls.mjs"
$CSharpSourcePath = Join-Path $RepoRoot "scripts\NativeHostLauncher.cs"

$ChromeRegKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$EdgeRegKey = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"

if ($Uninstall) {
  foreach ($key in @($ChromeRegKey, $EdgeRegKey)) {
    if (Test-Path $key) {
      Remove-Item -Path $key -Force
      Write-Host "[Removed Registry] $key" -ForegroundColor Yellow
    }
  }
  Write-Host "OmniPage Bridge Native Host registry entries uninstalled." -ForegroundColor Green
  exit 0
}

New-Item -ItemType Directory -Force -Path $BridgeDir | Out-Null

$NodeExe = (Get-Command node -ErrorAction Stop).Source

# 1. Stop any running old omnibridge-native-host.exe so we can recompile cleanly
Get-Process -Name "omnibridge-native-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 2. Compile zero-window Windows GUI subsystem launcher (/target:winexe -> 0 console popups!)
$CscExe = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $CscExe)) {
  $CscExe = "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
& $CscExe /nologo /target:winexe /optimize+ "/out:$NativeExePath" "$CSharpSourcePath"
if ($LASTEXITCODE -ne 0) {
  throw "Failed compiling NativeHostLauncher.cs"
}

[System.IO.File]::WriteAllLines($LauncherTargetTxt, @($NodeExe, $NativeJsPath), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "[Compiled Silent WinExe Launcher] $NativeExePath" -ForegroundColor Green

# 3. Seed current Antigravity Desktop App LS endpoint immediately if available
if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
  $LsObj = @{
    lsAddress = $env:ANTIGRAVITY_LS_ADDRESS
    csrfToken = $env:ANTIGRAVITY_CSRF_TOKEN
    appDataDir = if ($env:ANTIGRAVITY_APP_DATA_DIR) { $env:ANTIGRAVITY_APP_DATA_DIR } else { Join-Path $env:USERPROFILE ".gemini\antigravity" }
    agentApiExe = if ($env:ANTIGRAVITY_AGENTAPI_EXE) { $env:ANTIGRAVITY_AGENTAPI_EXE } else { "" }
    updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  $LsPath = Join-Path $BridgeDir "antigravity-ls.json"
  [System.IO.File]::WriteAllText($LsPath, ($LsObj | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "[Linked Active Antigravity Desktop App] $($env:ANTIGRAVITY_LS_ADDRESS)" -ForegroundColor Green
}

# 4. Create Native Messaging Host Manifest pointing directly to silent .exe
$ManifestObj = @{
  name = $HostName
  description = "OmniPage Bridge Silent Local Daemon & MCP Launcher"
  path = $NativeExePath
  type = "stdio"
  allowed_origins = @(
    "chrome-extension://$ExtensionId/"
  )
}
$ManifestJson = $ManifestObj | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($NativeManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

foreach ($regPath in @($ChromeRegKey, $EdgeRegKey)) {
  $parent = Split-Path -Parent $regPath
  if (-not (Test-Path $parent)) {
    New-Item -Path $parent -Force | Out-Null
  }
  New-Item -Path $regPath -Force | Out-Null
  Set-ItemProperty -Path $regPath -Name "(Default)" -Value $NativeManifestPath
  Write-Host "[Registered Native Host] $regPath -> $NativeManifestPath" -ForegroundColor Cyan
}

# 5. Configure MCP & Antigravity Desktop SessionStart Link Hook + Continuous Sidecar
if (-not $SkipMcp) {
  $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $AgyConfigDir = Join-Path $env:USERPROFILE ".gemini\config"
  New-Item -ItemType Directory -Force -Path $AgyConfigDir | Out-Null

  # 5a. Antigravity MCP (~/.gemini/config/mcp_config.json)
  $AgyMcpFile = Join-Path $AgyConfigDir "mcp_config.json"
  $AgyJson = @{ mcpServers = @{} }
  if (Test-Path $AgyMcpFile) {
    Copy-Item -Path $AgyMcpFile -Destination "$AgyMcpFile.$Stamp.bak" -Force
    try {
      $Parsed = Get-Content -Path $AgyMcpFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($Parsed -and $Parsed.mcpServers) {
        $ServersMap = @{}
        foreach ($prop in $Parsed.mcpServers.PSObject.Properties) {
          $ServersMap[$prop.Name] = $prop.Value
        }
        $AgyJson = @{ mcpServers = $ServersMap }
      }
    } catch {}
  }
  $AgyJson.mcpServers["omni-browser-bridge"] = @{
    command = $NodeExe
    args = @($StdioProxyJsPath)
  }
  [System.IO.File]::WriteAllText($AgyMcpFile, ($AgyJson | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "[Configured Antigravity MCP] $AgyMcpFile" -ForegroundColor Green

  # 5b. Antigravity SessionStart Hook (~/.gemini/config/hooks.json) to keep Desktop LS port/token synced automatically
  $HooksFile = Join-Path $AgyConfigDir "hooks.json"
  $HooksMap = @{}
  if (Test-Path $HooksFile) {
    Copy-Item -Path $HooksFile -Destination "$HooksFile.$Stamp.bak" -Force
    try {
      $ParsedHooks = Get-Content -Path $HooksFile -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($prop in $ParsedHooks.PSObject.Properties) {
        $HooksMap[$prop.Name] = $prop.Value
      }
    } catch {}
  }
  $HooksMap["omni-browser-bridge-sync"] = @{
    SessionStart = @(
      @{
        type = "command"
        command = "`"$NodeExe`" `"$SyncHookMjsPath`""
        timeout = 5
      }
    )
    PreInvocation = @(
      @{
        type = "command"
        command = "`"$NodeExe`" `"$SyncHookMjsPath`""
        timeout = 5
      }
    )
  }
  [System.IO.File]::WriteAllText($HooksFile, ($HooksMap | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "[Configured Antigravity Desktop Auto-Sync Hook] $HooksFile" -ForegroundColor Green

  # 5c. Antigravity Persistent Daemon Sidecar (~/.gemini/config/sidecars/omni-browser-bridge/sidecar.json)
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
  Write-Host "[Created Antigravity Background Sidecar] $SidecarDir\sidecar.json" -ForegroundColor Green

  # 5d. Claude Global MCP (~/.claude.json)
  $ClaudeJsonFile = Join-Path $env:USERPROFILE ".claude.json"
  if (Test-Path $ClaudeJsonFile) {
    Copy-Item -Path $ClaudeJsonFile -Destination "$ClaudeJsonFile.$Stamp.bak" -Force
    try {
      $ClaudeParsed = Get-Content -Path $ClaudeJsonFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $ClaudeParsed.PSObject.Properties["mcpServers"]) {
        $ClaudeParsed | Add-Member -NotePropertyName "mcpServers" -NotePropertyValue ([pscustomobject]@{})
      }
      $ClaudeParsed.mcpServers | Add-Member -NotePropertyName "omni-browser-bridge" -NotePropertyValue ([pscustomobject]@{
        command = $NodeExe
        args = @($StdioProxyJsPath)
      }) -Force
      [System.IO.File]::WriteAllText($ClaudeJsonFile, ($ClaudeParsed | ConvertTo-Json -Depth 12), (New-Object System.Text.UTF8Encoding($false)))
      Write-Host "[Configured Claude MCP] $ClaudeJsonFile" -ForegroundColor Green
    } catch {
      Write-Warning "Skipped ~/.claude.json merge (backup saved); Claude CLI still receives --mcp-config automatically."
    }
  }

  # 5e. OpenAI Codex (~/.codex/config.toml)
  $CodexDir = Join-Path $env:USERPROFILE ".codex"
  $CodexToml = Join-Path $CodexDir "config.toml"
  New-Item -ItemType Directory -Force -Path $CodexDir | Out-Null
  $EscapedNode = $NodeExe.Replace('\', '\\')
  $EscapedProxy = $StdioProxyJsPath.Replace('\', '\\')
  $TomlBlock = "`n[mcp_servers.omni-browser-bridge]`ncommand = `"$EscapedNode`"`nargs = [`"$EscapedProxy`"]`n"
  if (Test-Path $CodexToml) {
    $RawToml = Get-Content -Path $CodexToml -Raw -Encoding UTF8
    if ($RawToml -notmatch "\[mcp_servers\.omni-browser-bridge\]") {
      [System.IO.File]::AppendAllText($CodexToml, $TomlBlock, (New-Object System.Text.UTF8Encoding($false)))
    }
  } else {
    [System.IO.File]::WriteAllText($CodexToml, $TomlBlock.TrimStart(), (New-Object System.Text.UTF8Encoding($false)))
  }
}

Write-Host "`nOmniPage Bridge v0.2 installation complete!" -ForegroundColor Green
