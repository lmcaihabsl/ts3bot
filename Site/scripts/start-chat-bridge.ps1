$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$PidFile = Join-Path $Root "config\chat-bridge.pid"
$LogDir = Join-Path $Root "data\logs"
$LatestMetaFile = Join-Path $LogDir "chat-bridge.latest.json"
$Stamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$OutLog = Join-Path $LogDir "chat-bridge_$Stamp.out.log"
$ErrLog = Join-Path $LogDir "chat-bridge_$Stamp.err.log"

if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir | Out-Null
}

if (Test-Path $PidFile) {
    $ExistingPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()

    if ($ExistingPid -match '^\d+$') {
        $ExistingProcess = Get-Process -Id ([int]$ExistingPid) -ErrorAction SilentlyContinue
        if ($ExistingProcess) {
            Write-Host "Chat bridge is already running with PID $ExistingPid."
            exit 0
        }
    }

    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

$Node = (Get-Command node).Source
$Process = Start-Process -FilePath $Node `
    -ArgumentList "tools/ts3ab-chat-bridge.js" `
    -WorkingDirectory $Root `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError $ErrLog `
    -PassThru

Set-Content -Path $PidFile -Value $Process.Id -Encoding ASCII
$Meta = [ordered]@{
    pid = $Process.Id
    started_at = (Get-Date).ToString("o")
    stdout = [IO.Path]::GetFileName($OutLog)
    stderr = [IO.Path]::GetFileName($ErrLog)
}
$Meta | ConvertTo-Json | Set-Content -Path $LatestMetaFile -Encoding UTF8

Write-Host "Started chat bridge with PID $($Process.Id)."
Write-Host "Stdout log: $OutLog"
Write-Host "Stderr log: $ErrLog"
