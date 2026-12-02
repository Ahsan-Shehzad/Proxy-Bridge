$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class BridgeProcessOwner {
  [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(IntPtr p, ref int size, bool order, int family, int table, uint reserved);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int length);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static int Port(uint value) { return (int)(((value & 255) << 8) | ((value >> 8) & 255)); }
  public static string Find(int clientPort, int proxyPort) {
    int size = 0;
    GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 5, 0);
    IntPtr table = Marshal.AllocHGlobal(size);
    try {
      if (GetExtendedTcpTable(table, ref size, false, 2, 5, 0) != 0) return null;
      int count = Marshal.ReadInt32(table);
      for (int i=0; i<count; i++) {
        IntPtr row = IntPtr.Add(table, 4 + i*24);
        if ((uint)Marshal.ReadInt32(row,4) != 0x0100007f || (uint)Marshal.ReadInt32(row,12) != 0x0100007f ||
            Port((uint)Marshal.ReadInt32(row,8)) != clientPort || Port((uint)Marshal.ReadInt32(row,16)) != proxyPort) continue;
        IntPtr process = OpenProcess(0x1000, false, (uint)Marshal.ReadInt32(row,20));
        if (process == IntPtr.Zero) return null;
        try { int length=32768; var name=new StringBuilder(length); return QueryFullProcessImageName(process,0,name,ref length) ? name.ToString() : null; }
        finally { CloseHandle(process); }
      }
      return null;
    } finally { Marshal.FreeHGlobal(table); }
  }
}
'@
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $request = $line | ConvertFrom-Json
    $clientPort = [int]$request.clientPort
    $proxyPort = [int]$request.proxyPort
    if ($clientPort -lt 1 -or $clientPort -gt 65535 -or $proxyPort -lt 1 -or $proxyPort -gt 65535) { throw 'Invalid port' }
    $result = @{ id = [int]$request.id; path = [BridgeProcessOwner]::Find($clientPort, $proxyPort) }
    [Console]::WriteLine(($result | ConvertTo-Json -Compress))
  } catch { [Console]::WriteLine('{"id":0,"path":null}') }
}
