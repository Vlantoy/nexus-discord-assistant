# Registers NEXUS + static ngrok tunnel as a Windows Scheduled Task (runs silently at logon, independent of any terminal)
$RootDir = Split-Path -Parent $PSScriptRoot
$PsPath = Join-Path $PSScriptRoot "run-watchdog.ps1"
$TaskName = "NEXUS-Discord-Assistant"

$Action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PsPath`"" `
    -WorkingDirectory $RootDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Days 0) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Description "NEXUS Discord Voice AI Assistant + Permanent Static ngrok Tunnel" `
    -Force | Out-Null

# Also remove legacy Startup .lnk if present so it does not double-launch
$LegacyLnk = Join-Path ([Environment]::GetFolderPath("Startup")) "NEXUS-Assistant.lnk"
if (Test-Path $LegacyLnk) { Remove-Item $LegacyLnk -Force -ErrorAction SilentlyContinue }

Start-ScheduledTask -TaskName $TaskName
Write-Host "Registered and started Scheduled Task: $TaskName"
