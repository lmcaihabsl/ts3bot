$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

& (Join-Path $PSScriptRoot "stop-chat-bridge.ps1")
docker compose stop ts3-music-bot
Start-Sleep -Seconds 2
& (Join-Path $PSScriptRoot "configure-bot.ps1")
docker compose up -d
& (Join-Path $PSScriptRoot "start-chat-bridge.ps1")
