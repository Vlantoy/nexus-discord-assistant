# NEXUS Windows Background Watchdog (runs NEXUS Bot + static ngrok domain silently)
$ErrorActionPreference = "Continue"

$RootDir = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $RootDir "data"
$EnvFile = Join-Path $RootDir ".env"
$LogFile = Join-Path $DataDir "nexus-windows.log"
$PidFile = Join-Path $DataDir "windows-watchdog.pid"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

# Prevent duplicate watchdogs
if (Test-Path $PidFile) {
    $oldPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($oldPid -and ($oldPid.Trim() -match "^\d+$") -and (Get-Process -Id ([int]$oldPid.Trim()) -ErrorAction SilentlyContinue)) {
        exit 0
    }
}
$PID | Out-File -FilePath $PidFile -Encoding ascii -Force

function Log-Msg($msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path $LogFile -Value "[$ts] $msg"
}

function Read-EnvValue($key, $default = "") {
    if (!(Test-Path $EnvFile)) { return $default }
    $line = Get-Content $EnvFile | Where-Object { $_ -match "^$key=" } | Select-Object -Last 1
    if ($line) { return ($line -replace "^$key=", "").Trim() }
    return $default
}

function Resolve-Exe($name, $fallbacks) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    foreach ($fb in $fallbacks) {
        if (Test-Path $fb) { return $fb }
    }
    return $name
}

$NodeExe = Resolve-Exe "node" @(
    "C:\Program Files\nodejs\node.exe",
    "$env:LOCALAPPDATA\Programs\nodejs\node.exe"
)
$NgrokExe = Resolve-Exe "ngrok" @(
    "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Ngrok.Ngrok_Microsoft.Winget.Source_8wekyb3d8bbwe\ngrok.exe",
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ngrok.exe"
)

$McpPort = Read-EnvValue "MCP_PORT" "3737"
$NgrokDomain = Read-EnvValue "NGROK_DOMAIN" ""

$nodeProc = $null
$ngrokProc = $null

Log-Msg "=== NEXUS Windows Watchdog started (port=$McpPort, domain=$NgrokDomain, node=$NodeExe, ngrok=$NgrokExe) ==="

try {
    while ($true) {
        # 1. Ensure NEXUS Node.js Discord Voice + MCP Bot is running
        if ($null -eq $nodeProc -or $nodeProc.HasExited) {
            Log-Msg "Starting NEXUS bot (node src/index.js)..."
            $nodeProc = Start-Process -FilePath $NodeExe `
                -ArgumentList "src/index.js" `
                -WorkingDirectory $RootDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $DataDir "bot-out.log") `
                -RedirectStandardError (Join-Path $DataDir "bot-err.log") `
                -PassThru
            $nodeProc.Id | Out-File -FilePath (Join-Path $DataDir "bot.pid") -Encoding ascii -Force
            Log-Msg "NEXUS bot started (PID=$($nodeProc.Id))."
        }

        # 2. Ensure ngrok static domain tunnel is running (if NGROK_DOMAIN is configured)
        if ($NgrokDomain -and ($null -eq $ngrokProc -or $ngrokProc.HasExited)) {
            Log-Msg "Starting ngrok static tunnel ($NgrokDomain -> $McpPort)..."
            $ngrokProc = Start-Process -FilePath $NgrokExe `
                -ArgumentList "http", "--domain=$NgrokDomain", $McpPort, "--log=stdout" `
                -WorkingDirectory $RootDir `
                -WindowStyle Hidden `
                -RedirectStandardOutput (Join-Path $DataDir "ngrok-out.log") `
                -RedirectStandardError (Join-Path $DataDir "ngrok-err.log") `
                -PassThru
            $ngrokProc.Id | Out-File -FilePath (Join-Path $DataDir "ngrok.pid") -Encoding ascii -Force
            Log-Msg "ngrok started (PID=$($ngrokProc.Id))."
        }

        Start-Sleep -Seconds 5
    }
} finally {
    if ($nodeProc -and !$nodeProc.HasExited) { Stop-Process -Id $nodeProc.Id -Force -ErrorAction SilentlyContinue }
    if ($ngrokProc -and !$ngrokProc.HasExited) { Stop-Process -Id $ngrokProc.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}
