# Stops the background NEXUS watchdog, Discord bot, and ngrok tunnel cleanly
Stop-ScheduledTask -TaskName "NEXUS-Discord-Assistant" -ErrorAction SilentlyContinue
$RootDir = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $RootDir "data"

foreach ($name in @("windows-watchdog.pid", "bot.pid", "ngrok.pid")) {
    $pFile = Join-Path $DataDir $name
    if (Test-Path $pFile) {
        $procId = (Get-Content $pFile -ErrorAction SilentlyContinue).Trim()
        if ($procId -match "^\d+$") {
            Stop-Process -Id ([int]$procId) -Force -ErrorAction SilentlyContinue
            Write-Host "Stopped $name (PID $procId)"
        }
        Remove-Item $pFile -Force -ErrorAction SilentlyContinue
    }
}
Write-Host "NEXUS background services stopped."
