param(
    [ValidateSet('status', 'enable', 'disable')][string]$Action = 'status',
    [string]$Server,
    [string]$Override = '<local>;localhost;127.0.0.1',
    [string]$NoProxy = 'localhost,127.0.0.1,::1'
)

$ErrorActionPreference = 'Stop'
$registryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$stateDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'LocalProxyBridge'
$statePath = Join-Path $stateDirectory 'proxy-state.json'
$environmentNames = @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY')

function Read-State {
    if (Test-Path -LiteralPath $statePath) { return Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json }
    return $null
}

function Read-Status {
    $properties = Get-ItemProperty -LiteralPath $registryPath
    $saved = Read-State
    $enabled = $properties.PSObject.Properties['ProxyEnable'] -and $properties.ProxyEnable -eq 1
    $address = [string]$properties.PSObject.Properties['ProxyServer'].Value
    $owned = $null -ne $saved -and $enabled -and $address -in @($saved.servers)
    $matches = $owned
    if ($owned -and $saved.override -and $properties.ProxyOverride -ne $saved.override) { $matches = $false }
    foreach ($name in $environmentNames) {
        $expected = if ($name -eq 'NO_PROXY') { if ($saved.noProxy) { $saved.noProxy } else { 'localhost,127.0.0.1,::1' } } else { "http://$address" }
        if ([Environment]::GetEnvironmentVariable($name, 'User') -ne $expected) { $matches = $false }
    }
    return @{ enabled = [bool]$enabled; server = $address; owned = [bool]$owned; environmentMatches = [bool]$matches;
        recoveryPending = $null -ne $saved; recoveryServer = $(if ($null -ne $saved) { $saved.server } else { $null }) }
}

function Notify-Settings {
    $signature = @'
[DllImport("wininet.dll", SetLastError = true)]
public static extern bool InternetSetOption(IntPtr handle, int option, IntPtr buffer, int length);
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr param, string text, uint flags, uint timeout, out IntPtr result);
'@
    $native = Add-Type -MemberDefinition $signature -Name 'ProxyNotifications' -Namespace 'LocalBridge' -PassThru
    if (!$native::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)) { throw 'Windows rejected the settings notification.' }
    if (!$native::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)) { throw 'Windows rejected the proxy refresh.' }
    $result = [IntPtr]::Zero
    [void]$native::SendMessageTimeout([IntPtr]0xffff, 0x001A, [IntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
}

try {
    if ($Action -eq 'enable') {
        if ($Server -notmatch '^127\.0\.0\.1:\d{4,5}$') { throw 'Invalid local proxy address.' }
        $saved = Read-State
        if ($null -eq $saved) {
            $properties = Get-ItemProperty -LiteralPath $registryPath
            $previousRegistry = @{}
            foreach ($name in @('ProxyEnable', 'ProxyServer', 'ProxyOverride')) {
                $property = $properties.PSObject.Properties[$name]
                $previousRegistry[$name] = if ($null -eq $property) { $null } else { $property.Value }
            }
            $previousEnvironment = @{}
            foreach ($name in $environmentNames) { $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'User') }
            $saved = @{ server = $Server; servers = @($Server); registry = $previousRegistry; environment = $previousEnvironment }
            [void](New-Item -ItemType Directory -Path $stateDirectory -Force)
        } else {
            $saved.servers = @(@($saved.servers) + $Server | Select-Object -Unique)
            $saved.server = $Server
        }
        $saved | Add-Member -NotePropertyName noProxies -NotePropertyValue @(@($saved.noProxies) + @($saved.noProxy) + $NoProxy | Where-Object { $_ } | Select-Object -Unique) -Force
        $saved | Add-Member -NotePropertyName noProxy -NotePropertyValue $NoProxy -Force
        $saved | Add-Member -NotePropertyName override -NotePropertyValue $Override -Force
        $saved | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8
        Set-ItemProperty -LiteralPath $registryPath -Name ProxyServer -Value $Server
        Set-ItemProperty -LiteralPath $registryPath -Name ProxyEnable -Value 1
        Set-ItemProperty -LiteralPath $registryPath -Name ProxyOverride -Value $Override
        foreach ($name in $environmentNames) {
            $value = if ($name -eq 'NO_PROXY') { $NoProxy } else { "http://$Server" }
            [Environment]::SetEnvironmentVariable($name, $value, 'User')
        }
        Notify-Settings
    } elseif ($Action -eq 'disable') {
        $saved = Read-State
        if ($null -ne $saved) {
            $properties = Get-ItemProperty -LiteralPath $registryPath
            if ($properties.PSObject.Properties['ProxyServer'].Value -in @($saved.servers)) {
                foreach ($property in $saved.registry.PSObject.Properties) {
                    if ($null -eq $property.Value) {
                        $current = Get-ItemProperty -LiteralPath $registryPath
                        if ($null -ne $current.PSObject.Properties[$property.Name]) {
                            Remove-ItemProperty -LiteralPath $registryPath -Name $property.Name
                        }
                    }
                    else { Set-ItemProperty -LiteralPath $registryPath -Name $property.Name -Value $property.Value }
                }
            }
            foreach ($property in $saved.environment.PSObject.Properties) {
                $expected = if ($property.Name -eq 'NO_PROXY') { @('localhost,127.0.0.1,::1') + @($saved.noProxy) + @($saved.noProxies) } else { @($saved.servers | ForEach-Object { "http://$_" }) }
                if ([Environment]::GetEnvironmentVariable($property.Name, 'User') -in $expected) {
                    [Environment]::SetEnvironmentVariable($property.Name, $property.Value, 'User')
                }
            }
            Notify-Settings
            Remove-Item -LiteralPath $statePath
        }
    }
    Read-Status | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
