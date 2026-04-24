$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root ".env"
$BotDir = Join-Path $Root "config\bots\default"
$BotFile = Join-Path $BotDir "bot.toml"

function Read-EnvFile($Path) {
    $Values = @{}

    if (-not (Test-Path $Path)) {
        return $Values
    }

    Get-Content $Path -Encoding UTF8 | ForEach-Object {
        if ($_ -match "^\s*([^#][^=]+)=(.*)$") {
            $Values[$matches[1].Trim()] = $matches[2].Trim().Trim('"').Trim("'")
        }
    }

    return $Values
}

function Escape-TomlString($Value) {
    return ($Value -replace "\\", "\\" -replace '"', '\"')
}

function Normalize-Text($Value) {
    if ($null -eq $Value) {
        return ""
    }

    return ([string]$Value).Normalize([Text.NormalizationForm]::FormC)
}

function Read-BotIdentity($Path) {
    $Identity = @{
        Key = ""
        Offset = 0
    }

    if (-not (Test-Path $Path)) {
        return $Identity
    }

    $Raw = Get-Content -Path $Path -Raw -Encoding UTF8

    if ($Raw -match '(?ms)^\[connect\.identity\]\s*(.*?)(?=^\[|\z)') {
        $Section = $matches[1]

        if ($Section -match '(?m)^\s*key\s*=\s*"([^"]*)"') {
            $Identity.Key = $matches[1]
        }

        if ($Section -match '(?m)^\s*offset\s*=\s*([0-9]+)') {
            $Identity.Offset = [int]$matches[1]
        }
    }

    return $Identity
}

function Write-TextWithRetry($Path, $Value, $Encoding) {
    $LastError = $null

    for ($Attempt = 1; $Attempt -le 8; $Attempt++) {
        try {
            Set-Content -Path $Path -Value $Value -Encoding $Encoding
            return
        } catch [System.IO.IOException] {
            $LastError = $_
            Start-Sleep -Milliseconds (250 * $Attempt)
        }
    }

    throw $LastError
}

$Env = Read-EnvFile $EnvFile
$Address = Normalize-Text $Env["TS3AB_SERVER_ADDRESS"]
$Name = if ($Env["TS3AB_BOT_NAME"]) { Normalize-Text $Env["TS3AB_BOT_NAME"] } else { "TS3AudioBot" }
$Channel = if ($Env["TS3AB_DEFAULT_CHANNEL"]) { Normalize-Text $Env["TS3AB_DEFAULT_CHANNEL"] } else { "" }
$Language = if ($Env["TS3AB_BOT_LANGUAGE"]) { Normalize-Text $Env["TS3AB_BOT_LANGUAGE"] } else { "en" }
$Run = if ($Address) { "true" } else { "false" }
$Identity = Read-BotIdentity $BotFile
$IdentityContent = ""

if (-not (Test-Path $BotDir)) {
    New-Item -ItemType Directory -Path $BotDir | Out-Null
}

if ($Identity.Key) {
    $IdentityContent = @"

[connect.identity]
key = "$(Escape-TomlString $Identity.Key)"
offset = $($Identity.Offset)
"@
}

$Content = @"
# Default TS3AudioBot template.
# Fill TS3AB_SERVER_ADDRESS in .env, then run scripts\configure-bot.ps1.

run = $Run
language = "$(Escape-TomlString $Language)"

[connect]
address = "$(Escape-TomlString $Address)"
name = "$(Escape-TomlString $Name)"
channel = "$(Escape-TomlString $Channel)"
server_password = { pw = "", hashed = false, autohash = false }
channel_password = { pw = "", hashed = false, autohash = false }
$IdentityContent

[audio]
send_mode = "voice"
volume = { default = 50.0, min = 25.0, max = 75.0 }

[commands]
matcher = "exact"
long_message = "Drop"
long_message_split_limit = 0
color = false

[commands.alias]
q = "!print \" \""
qq = "!print \" \""
p = "!print \" \""
play = "!print \" \""
stop = "!print \" \""
pl = "!print \" \""
playlist = "!print \" \""
al = "!print \" \""
album = "!print \" \""
ly = "!print \" \""
lrc = "!print \" \""
lyrics = "!print \" \""
pause = "!print \" \""
resume = "!print \" \""
next = "!print \" \""
prev = "!print \" \""
previous = "!print \" \""
clear = "!print \" \""
vol = "!print \" \""
volume = "!print \" \""
now = "!print \" \""
here = "!print \" \""
"@

Write-TextWithRetry -Path $BotFile -Value $Content -Encoding UTF8

if ($Address) {
    Write-Host "Configured bot '$Name' for $Address."
    Write-Host "Run scripts\restart.ps1 to apply it."
} else {
    Write-Host "No TS3AB_SERVER_ADDRESS set. Wrote a non-running default bot template."
}
