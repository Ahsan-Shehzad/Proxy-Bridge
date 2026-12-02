# install.ps1 - Installer for Chrome Extension Local Proxy Bridge
$ErrorActionPreference = 'Stop'

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " Installing Chrome Extension Local Proxy Bridge..." -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan

# Define paths
$currentDir = $PSScriptRoot
if (!$currentDir) {
    $currentDir = Get-Location
}

$batPath = Join-Path $currentDir "host\bridge.bat"
$jsonPath = Join-Path $currentDir "host\com.localproxy.bridge.json"

Write-Host "Current Directory: $currentDir"
Write-Host "Checking required files..."

# Verify files exist
if (!(Test-Path $batPath)) {
    throw "Required file not found: $batPath"
}
if (!(Test-Path (Join-Path $currentDir "host\bridge.js"))) {
    throw "Required file not found: host\bridge.js"
}
if (!(Test-Path (Join-Path $currentDir "host\proxy.js"))) {
    throw "Required file not found: host\proxy.js"
}
if (!(Test-Path (Join-Path $currentDir "host\ownership.js"))) {
    throw "Required file not found: host\ownership.js"
}
if (!(Test-Path (Join-Path $currentDir "host\proxy_manager.ps1"))) {
    throw "Required file not found: host\proxy_manager.ps1"
}

# Create native host manifest dynamically to resolve absolute paths
Write-Host "Generating Native Messaging Host Manifest..."
$manifest = @{
    name = "com.localproxy.bridge"
    description = "Chrome Extension Local Proxy Bridge"
    path = $batPath
    type = "stdio"
    allowed_origins = @(
        "chrome-extension://gpniebkhcdcnndcbahogmggijeejojhd/"
    )
}

$jsonContent = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($jsonPath, $jsonContent, [System.Text.Encoding]::UTF8)
Write-Host "Manifest written to: $jsonPath" -ForegroundColor Green

# Register in Windows Registry (Current User)
Write-Host "Registering Native Messaging Host in Windows Registry..."
$registryKeyPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.localproxy.bridge"

if (!(Test-Path $registryKeyPath)) {
    New-Item -Path $registryKeyPath -Force | Out-Null
}
Set-ItemProperty -Path $registryKeyPath -Name "(default)" -Value $jsonPath

Write-Host "Registry entry updated successfully!" -ForegroundColor Green
Write-Host "Extension ID authorized: gpniebkhcdcnndcbahogmggijeejojhd" -ForegroundColor Yellow
Write-Host ""
Write-Host "Installation completed successfully! You can now load the extension in Chrome." -ForegroundColor Green
