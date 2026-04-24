$ErrorActionPreference = "Stop"

function Clean-Output($Value) {
    return (($Value | Out-String) -replace "`0", "").Trim()
}

Write-Host "Checking Docker CLI..."
docker --version
if ($LASTEXITCODE -ne 0) { throw "Docker CLI is not available." }

Write-Host "Checking WSL2 backend..."
$BootConfig = & bcdedit /enum "{current}" 2>$null
if (($BootConfig | Select-String -Pattern "hypervisorlaunchtype\s+Off" -Quiet)) {
    throw "Windows hypervisor is disabled in boot configuration. Run as Administrator: bcdedit /set hypervisorlaunchtype auto, then reboot."
}

$WslOutput = & wsl -d docker-desktop -e sh -lc "echo ok" 2>&1
if ($LASTEXITCODE -ne 0) {
    $Message = Clean-Output $WslOutput
    if ($Message -match "Virtual Machine Platform|HCS_E_HYPERV_NOT_INSTALLED|virtualization") {
        throw "WSL2 cannot start. Run scripts\enable-wsl2.ps1 as Administrator, make sure virtualization is enabled in BIOS/UEFI, then reboot. Original error: $Message"
    }

    throw "WSL2 docker-desktop backend cannot start. Original error: $Message"
}

Write-Host "Checking Docker daemon..."
docker info | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker daemon is not running. Start Docker Desktop, wait until it says it is running, then run this script again."
}
Write-Host "Docker daemon is running."

Write-Host "Checking Docker Compose..."
docker compose version
if ($LASTEXITCODE -ne 0) { throw "Docker Compose is not available." }

Write-Host "Checking Node..."
node --version
if ($LASTEXITCODE -ne 0) { throw "Node is not available." }

Write-Host "All required tools are available."
