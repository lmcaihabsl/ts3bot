$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $Root "data\logs"
$LatestMetaFile = Join-Path $LogDir "chat-bridge.latest.json"
Set-Location $Root

if (Test-Path $LatestMetaFile) {
    $Meta = Get-Content $LatestMetaFile -Encoding UTF8 | ConvertFrom-Json
    Write-Host "Latest chat bridge stdout: $(Join-Path $LogDir $Meta.stdout)"
    Write-Host "Latest chat bridge stderr: $(Join-Path $LogDir $Meta.stderr)"
}

docker compose logs -f ts3-music-bot
