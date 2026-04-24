$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$PidFile = Join-Path $Root "config\chat-bridge.pid"

if (-not (Test-Path $PidFile)) {
    Write-Host "Chat bridge is not running."
    exit 0
}

$PidValue = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()

if ($PidValue -match '^\d+$') {
    $Process = Get-Process -Id ([int]$PidValue) -ErrorAction SilentlyContinue
    if ($Process) {
        Stop-Process -Id $Process.Id -Force
        Wait-Process -Id $Process.Id -Timeout 5 -ErrorAction SilentlyContinue
        Write-Host "Stopped chat bridge PID $($Process.Id)."
    }
}

Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
