$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root "dist"
$Stamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$Stage = Join-Path $Dist "ts3-music-bot-vps_$Stamp"
$ZipPath = "$Stage.zip"

if (-not (Test-Path $Dist)) {
    New-Item -ItemType Directory -Path $Dist | Out-Null
}

if (Test-Path $Stage) {
    Remove-Item $Stage -Recurse -Force
}

New-Item -ItemType Directory -Path $Stage | Out-Null

$Include = @(
    ".env",
    ".env.example",
    "docker-compose.yml",
    "package.json",
    "README.md",
    "DEPLOY_VPS.md",
    "GEMINI_DEPLOY.md",
    "config",
    "data",
    "deploy",
    "scripts",
    "tools",
    "web"
)

foreach ($Item in $Include) {
    $Source = Join-Path $Root $Item
    if (Test-Path $Source) {
        Copy-Item -Path $Source -Destination $Stage -Recurse -Force
    }
}

$CleanupPaths = @(
    "config\chat-bridge.pid",
    "config\chat-bridge-state.json",
    "data\logs"
)

foreach ($Relative in $CleanupPaths) {
    $Target = Join-Path $Stage $Relative
    if (Test-Path $Target) {
        Remove-Item $Target -Recurse -Force
    }
}

New-Item -ItemType Directory -Path (Join-Path $Stage "data\logs") -Force | Out-Null

if (Test-Path $ZipPath) {
    Remove-Item $ZipPath -Force
}

Compress-Archive -Path (Join-Path $Stage "*") -DestinationPath $ZipPath -CompressionLevel Optimal

Write-Host "Created VPS package:"
Write-Host $ZipPath
