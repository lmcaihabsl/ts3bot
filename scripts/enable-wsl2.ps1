$ErrorActionPreference = "Stop"

$Principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$IsAdmin = $Principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $IsAdmin) {
    throw "Run this script from an Administrator PowerShell window."
}

Write-Host "Enabling Windows Subsystem for Linux..."
dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
if ($LASTEXITCODE -ne 0) { throw "Failed to enable Microsoft-Windows-Subsystem-Linux." }

Write-Host "Enabling Virtual Machine Platform..."
dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
if ($LASTEXITCODE -ne 0) { throw "Failed to enable VirtualMachinePlatform." }

Write-Host "Setting WSL default version to 2..."
wsl.exe --set-default-version 2
if ($LASTEXITCODE -ne 0) {
    Write-Warning "Could not set WSL default version yet. Reboot, then run: wsl --set-default-version 2"
}

Write-Host "Enabling Windows hypervisor at boot..."
bcdedit.exe /set hypervisorlaunchtype auto
if ($LASTEXITCODE -ne 0) { throw "Failed to enable hypervisorlaunchtype auto." }

Write-Host "Done. Reboot Windows, start Docker Desktop, then run .\scripts\check.ps1 again."
