param(
  [ValidateSet('status', 'enable', 'disable', 'reset')]
  [string]$Action = 'status',
  [string]$Server = '',
  [string]$Override = '',
  [string]$StatePath = '',
  [string]$ResultPath = '',
  [switch]$Elevated
)

$ErrorActionPreference = 'Stop'
$regPath = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections'
$defaultDir = Join-Path $env:LOCALAPPDATA 'LocalProxyBridge'
if ([string]::IsNullOrWhiteSpace($StatePath)) {
  $StatePath = Join-Path $defaultDir 'winhttp-state.json'
}

function Test-IsAdmin {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Format-CliArg([string]$Value) {
  return '"' + ($Value -replace '"', '\"') + '"'
}

function Test-SafeServer([string]$Value) {
  if ($Value -notmatch '^127\.0\.0\.1:(\d{1,5})$') { return $false }
  $port = [int]$Matches[1]
  return ($port -ge 1 -and $port -le 65535)
}

function Test-SafeBypass([string]$Value) {
  if ([string]::IsNullOrEmpty($Value)) { return $true }
  if ($Value.Length -gt 2000) { return $false }
  return ($Value -notmatch '["=\s\x00-\x1f\x7f]')
}

function Read-SavedState {
  if (-not (Test-Path $StatePath)) { return $null }
  try {
    return Get-Content -Path $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Write-SavedState($Obj) {
  $parent = Split-Path -Parent $StatePath
  if (-not [string]::IsNullOrWhiteSpace($parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $Obj | ConvertTo-Json -Depth 4 | Set-Content -Path $StatePath -Encoding UTF8
}

function Read-WinHttpRegistry {
  $props = Get-ItemProperty -Path $regPath -Name 'WinHttpSettings' -ErrorAction SilentlyContinue
  if ($null -eq $props -or $null -eq $props.WinHttpSettings) {
    return [ordered]@{ enabled = $false; direct = $true; server = ''; bypassList = ''; source = 'default' }
  }
  [byte[]]$bytes = $props.WinHttpSettings
  if ($bytes.Length -lt 20) {
    return [ordered]@{ enabled = $false; direct = $true; server = ''; bypassList = ''; source = 'default' }
  }
  $flags = [BitConverter]::ToInt32($bytes, 8)
  $serverLen = [BitConverter]::ToInt32($bytes, 12)
  $offset = 16
  $server = ''
  if ($serverLen -gt 0 -and ($offset + $serverLen) -le $bytes.Length) {
    $server = [System.Text.Encoding]::UTF8.GetString($bytes, $offset, $serverLen).Trim([char]0)
  }
  $offset = $offset + [Math]::Max(0, $serverLen)
  $bypass = ''
  if (($offset + 4) -le $bytes.Length) {
    $bypassLen = [BitConverter]::ToInt32($bytes, $offset)
    $offset = $offset + 4
    if ($bypassLen -gt 0 -and ($offset + $bypassLen) -le $bytes.Length) {
      $bypass = [System.Text.Encoding]::UTF8.GetString($bytes, $offset, $bypassLen).Trim([char]0)
    }
  }
  $enabled = (($flags -band 2) -ne 0) -and (-not [string]::IsNullOrWhiteSpace($server))
  return [ordered]@{
    enabled = [bool]$enabled
    direct = (-not [bool]$enabled)
    server = if ($enabled) { $server } else { '' }
    bypassList = if ($enabled) { $bypass } else { '' }
    source = 'registry'
  }
}

function Get-WinHttpStatus {
  $current = Read-WinHttpRegistry
  $saved = Read-SavedState
  $recoveryPending = [bool]($saved -and $saved.RecoveryPending)
  $recoveryServer = if ($saved -and $saved.ProxyServer) { [string]$saved.ProxyServer } else { '' }
  $owned = $recoveryPending -and $current.enabled -and ($current.server -eq $recoveryServer)
  return [ordered]@{
    enabled = [bool]$current.enabled
    direct = [bool]$current.direct
    server = [string]$current.server
    bypassList = [string]$current.bypassList
    owned = [bool]$owned
    recoveryPending = $recoveryPending
    recoveryServer = $recoveryServer
    previousDirect = if ($saved) { [bool]$saved.PreviousDirect } else { $true }
    previousServer = if ($saved -and $saved.PreviousServer) { [string]$saved.PreviousServer } else { '' }
    previousBypass = if ($saved -and $saved.PreviousBypass) { [string]$saved.PreviousBypass } else { '' }
  }
}

function Invoke-NetshProxy([string]$TargetServer, [string]$TargetBypass) {
  if ([string]::IsNullOrWhiteSpace($TargetBypass)) {
    $out = & netsh.exe winhttp set proxy "proxy-server=$TargetServer" 2>&1
  } else {
    $out = & netsh.exe winhttp set proxy "proxy-server=$TargetServer" "bypass-list=$TargetBypass" 2>&1
  }
  if ($LASTEXITCODE -ne 0) {
    throw "netsh winhttp set proxy failed: $(($out | Out-String).Trim())"
  }
}

function Invoke-NetshReset {
  $out = & netsh.exe winhttp reset proxy 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "netsh winhttp reset proxy failed: $(($out | Out-String).Trim())"
  }
}

if ($Action -eq 'status') {
  $status = Get-WinHttpStatus
  if (-not [string]::IsNullOrWhiteSpace($ResultPath)) {
    [ordered]@{ ok = $true; data = $status } | ConvertTo-Json -Depth 4 -Compress | Set-Content -Path $ResultPath -Encoding UTF8
  } else {
    $status | ConvertTo-Json -Compress
  }
  exit 0
}

if ($Action -eq 'enable') {
  if (-not (Test-SafeServer $Server)) { [Console]::Error.WriteLine('Invalid local WinHTTP proxy server address.'); exit 1 }
  if (-not (Test-SafeBypass $Override)) { [Console]::Error.WriteLine('Invalid WinHTTP bypass list.'); exit 1 }
}

if (-not (Test-IsAdmin)) {
  if ($Elevated) {
    [Console]::Error.WriteLine('Administrator permission is required to modify WinHTTP proxy settings.')
    exit 1
  }
  $tempResult = Join-Path ([System.IO.Path]::GetTempPath()) ("winhttp-res-" + [guid]::NewGuid().ToString('N') + '.json')
  $argList = @(
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', (Format-CliArg $PSCommandPath),
    '-Action', $Action,
    '-Server', (Format-CliArg $Server),
    '-Override', (Format-CliArg $Override),
    '-StatePath', (Format-CliArg $StatePath),
    '-ResultPath', (Format-CliArg $tempResult),
    '-Elevated'
  )
  try {
    try {
      $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $argList
    } catch [System.ComponentModel.Win32Exception] {
      if ($_.Exception.NativeErrorCode -eq 1223) {
        [Console]::Error.WriteLine('WinHTTP administrator prompt was cancelled.')
        exit 1
      }
      [Console]::Error.WriteLine($_.Exception.Message)
      exit 1
    }
    if (Test-Path $tempResult) {
      $payload = Get-Content -Path $tempResult -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $payload.ok) {
        $msg = if ([string]::IsNullOrWhiteSpace([string]$payload.error)) { 'Elevated WinHTTP update failed.' } else { [string]$payload.error }
        [Console]::Error.WriteLine($msg)
        exit 1
      }
      $payload.data | ConvertTo-Json -Compress
      exit 0
    }
    if ($proc.ExitCode -ne 0) {
      [Console]::Error.WriteLine("Elevated WinHTTP helper exited with code $($proc.ExitCode).")
      exit 1
    }
    (Get-WinHttpStatus) | ConvertTo-Json -Compress
    exit 0
  } finally {
    if (Test-Path $tempResult) { Remove-Item -Path $tempResult -Force -ErrorAction SilentlyContinue }
  }
}

try {
  if ($Action -eq 'enable') {
    $before = Read-WinHttpRegistry
    $saved = Read-SavedState
    if (-not ($saved -and $saved.RecoveryPending)) {
      Write-SavedState ([ordered]@{
        RecoveryPending = $true
        PreviousDirect = [bool]$before.direct
        PreviousServer = [string]$before.server
        PreviousBypass = [string]$before.bypassList
        ProxyServer = $Server
        UpdatedAt = (Get-Date).ToString('o')
      })
    } else {
      Write-SavedState ([ordered]@{
        RecoveryPending = $true
        PreviousDirect = [bool]$saved.PreviousDirect
        PreviousServer = [string]$saved.PreviousServer
        PreviousBypass = [string]$saved.PreviousBypass
        ProxyServer = $Server
        UpdatedAt = (Get-Date).ToString('o')
      })
    }
    Invoke-NetshProxy $Server $Override
    $after = Get-WinHttpStatus
    if (-not $after.enabled -or $after.server -ne $Server) {
      throw 'WinHTTP proxy change could not be verified after applying.'
    }
    $resultStatus = $after
  } elseif ($Action -eq 'disable') {
    $saved = Read-SavedState
    $before = Read-WinHttpRegistry
    if ($saved -and $saved.RecoveryPending) {
      if ($saved.PreviousDirect -or [string]::IsNullOrWhiteSpace([string]$saved.PreviousServer)) {
        Invoke-NetshReset
      } else {
        Invoke-NetshProxy ([string]$saved.PreviousServer) ([string]$saved.PreviousBypass)
      }
      Write-SavedState ([ordered]@{
        RecoveryPending = $false
        PreviousDirect = $true
        PreviousServer = ''
        PreviousBypass = ''
        ProxyServer = ''
        UpdatedAt = (Get-Date).ToString('o')
      })
    } elseif ($before.enabled -and -not [string]::IsNullOrWhiteSpace($Server) -and $before.server -eq $Server) {
      Invoke-NetshReset
    }
    $resultStatus = Get-WinHttpStatus
  } elseif ($Action -eq 'reset') {
    Invoke-NetshReset
    Write-SavedState ([ordered]@{
      RecoveryPending = $false
      PreviousDirect = $true
      PreviousServer = ''
      PreviousBypass = ''
      ProxyServer = ''
      UpdatedAt = (Get-Date).ToString('o')
    })
    $resultStatus = Get-WinHttpStatus
  }

  if (-not [string]::IsNullOrWhiteSpace($ResultPath)) {
    [ordered]@{ ok = $true; data = $resultStatus } | ConvertTo-Json -Depth 4 -Compress | Set-Content -Path $ResultPath -Encoding UTF8
  } else {
    $resultStatus | ConvertTo-Json -Compress
  }
} catch {
  $msg = $_.Exception.Message
  if (-not [string]::IsNullOrWhiteSpace($ResultPath)) {
    [ordered]@{ ok = $false; error = $msg } | ConvertTo-Json -Depth 4 -Compress | Set-Content -Path $ResultPath -Encoding UTF8
  }
  Write-Error $msg
  exit 1
}
