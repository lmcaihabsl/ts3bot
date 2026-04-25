$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

& (Join-Path $PSScriptRoot "configure-bot.ps1")
docker compose up -d
& (Join-Path $PSScriptRoot "start-chat-bridge.ps1")
