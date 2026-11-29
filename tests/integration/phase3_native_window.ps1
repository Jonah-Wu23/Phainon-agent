param([Parameter(Mandatory)][int]$NativePid, [int]$X, [int]$Y, [int]$Width, [int]$Height)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Phase3Window {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
if ([Phase3Window]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) { throw '无法设置窗口坐标比例。' }
$shell = New-Object -ComObject WScript.Shell
if (-not $shell.AppActivate($NativePid)) { throw '无法激活待截图的原生窗口。' }
$deadline = [DateTime]::UtcNow.AddSeconds(3)
do {
    $window = [Phase3Window]::GetForegroundWindow()
    [uint32]$owner = 0
    [void][Phase3Window]::GetWindowThreadProcessId($window, [ref]$owner)
    if ($owner -eq $NativePid) { break }
    Start-Sleep -Milliseconds 40
} while ([DateTime]::UtcNow -lt $deadline)
if ($window -eq [IntPtr]::Zero -or $owner -ne $NativePid) {
    throw "前台进程 $owner 与待截图原生进程 $NativePid 不同。"
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$bounds = [Drawing.Rectangle]::new($X, $Y, $Width, $Height)
if (-not [Windows.Forms.SystemInformation]::VirtualScreen.Contains($bounds)) { throw '原生窗口超出屏幕。' }
$bitmap = [Drawing.Bitmap]::new($Width, $Height)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$memory = [IO.MemoryStream]::new()
try {
    $graphics.CopyFromScreen($X, $Y, 0, 0, $bounds.Size)
    if ([Phase3Window]::GetForegroundWindow() -ne $window) { throw '截图期间前台窗口变化。' }
    $bitmap.Save($memory, [Drawing.Imaging.ImageFormat]::Jpeg)
    [Convert]::ToBase64String($memory.ToArray())
} finally {
    $memory.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
}
