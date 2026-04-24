$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$DataVolume = "ts3-music-bot-data"
$EnvFile = Join-Path $Root ".env"

if (Test-Path $EnvFile) {
    Get-Content $EnvFile -Encoding UTF8 | ForEach-Object {
        if ($_ -match "^\s*([^#][^=]+)=(.*)$") {
            [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), "Process")
        }
    }
}

$Image = if ($env:TS3AUDIOBOT_IMAGE) { $env:TS3AUDIOBOT_IMAGE } else { "igorferreir4/ts3audiobot:stable" }

Write-Host "Starting TS3AudioBot first-run setup with image $Image"
Write-Host "Data volume: $DataVolume"
Write-Host "When setup finishes, press Ctrl+C to stop this temporary container."

docker volume create $DataVolume | Out-Null
docker run --rm -it -v "${DataVolume}:/app/data" $Image
