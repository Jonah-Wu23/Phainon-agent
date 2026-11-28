param(
    [Parameter(Mandatory)][int]$NativePid,
    [Parameter(Mandatory)][ValidateSet('verify-port', 'read', 'move', 'close')][string]$Action,
    [int]$Port
)

$ErrorActionPreference = 'Stop'
$native = Get-Process -Id $NativePid
if ($Action -eq 'verify-port') {
    $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') {
        throw 'WebView2 CDP 必须只监听 IPv4 回环地址。'
    }
    $owner = Get-Process -Id $listeners[0].OwningProcess
    if ($owner.ProcessName -ne 'msedgewebview2') { throw 'CDP 监听进程并非 WebView2。' }
    $chain = @($owner.Id)
    while ($chain[-1] -ne $NativePid) {
        $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($chain[-1])" -Property ParentProcessId
        if (-not $proc.ParentProcessId -or $proc.ParentProcessId -in $chain) {
            throw 'WebView2 CDP 不属于本次启动的 Tauri 进程。'
        }
        $chain += $proc.ParentProcessId
    }
    @{ address = $listeners[0].LocalAddress; port = $Port; webviewPid = $owner.Id; ownerChain = $chain; version = $owner.ProductVersion } | ConvertTo-Json -Compress
    exit 0
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class M22Window {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
'@
if (-not [M22Window]::SetProcessDpiAwarenessContext([IntPtr](-4))) {
    throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
}
$handle = $native.MainWindowHandle
if ($handle -eq [IntPtr]::Zero) { throw '本次 Tauri 进程没有主窗口。' }
[uint32]$ownerPid = 0
if (-not [M22Window]::GetWindowThreadProcessId($handle, [ref]$ownerPid) -or $ownerPid -ne $NativePid) {
    throw '主窗口句柄不属于本次 Tauri 进程。'
}
if ($Action -eq 'close') {
    if (-not $native.CloseMainWindow()) { throw '无法关闭本次 Tauri 主窗口。' }
    exit 0
}
function Read-NativeRect {
    $rect = [M22Window+Rect]::new()
    if (-not [M22Window]::GetWindowRect($handle, [ref]$rect)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    @{ x = $rect.Left; y = $rect.Top; right = $rect.Right; bottom = $rect.Bottom }
}
$before = Read-NativeRect
$requested = $null
if ($Action -eq 'move') {
    $requested = @{ x = $before.x + $(if ($before.x -gt 120) { -57 } else { 57 }); y = $before.y + $(if ($before.y -gt 120) { -39 } else { 39 }) }
    # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
    if (-not [M22Window]::SetWindowPos($handle, [IntPtr]::Zero, $requested.x, $requested.y, 0, 0, 0x15)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
}
@{ nativePid = $ownerPid; hwnd = ('0x{0:x}' -f $handle.ToInt64()); before = $before; requested = $requested; after = (Read-NativeRect) } | ConvertTo-Json -Compress
