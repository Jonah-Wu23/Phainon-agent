#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$InstalledExe,
    [string]$TargetDataDir,
    [switch]$ConfirmReset
)

$ErrorActionPreference = 'Stop'
$exe = Get-Item -LiteralPath $InstalledExe
if ($exe.PSIsContainer -or $exe.Extension -ne '.exe' -or $exe.Name -like '*-setup.exe') {
    throw '请指定安装后的应用 EXE。'
}
if ([bool]$TargetDataDir -ne [bool]$ConfirmReset) {
    throw '重置指定测试目录必须同时传入 -TargetDataDir 和 -ConfirmReset。'
}

function Assert-PlainPath($item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw '测试数据目录和重置文件不得通过链接或连接点访问。'
    }
}

function Move-DatabaseToBackup([string]$dir) {
    $names = 'phainon.sqlite3', 'phainon.sqlite3-wal', 'phainon.sqlite3-shm', 'phainon.sqlite3-journal'
    $files = @($names | ForEach-Object {
        $item = Get-Item -LiteralPath (Join-Path $dir $_) -ErrorAction SilentlyContinue
        if ($item) {
            Assert-PlainPath $item
            if ($item.PSIsContainer) { throw '应用数据库路径不能是目录。' }
            $item
        }
    })
    if (!$files.Count) { return }
    $locks = [Collections.Generic.List[IO.FileStream]]::new()
    try {
        foreach ($name in '.desktop.lock', '.sidecar.lock') {
            $path = Join-Path $dir $name
            $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
            if ($item) { Assert-PlainPath $item }
            $stream = [IO.File]::Open($path, 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
            $locks.Add($stream)
            $stream.Lock(0, 1)
        }
        $backup = Join-Path $dir ('backup-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $backup | Out-Null
        $moved = @()
        try {
            foreach ($file in $files) {
                Move-Item -LiteralPath $file.FullName -Destination $backup
                $moved += $file
            }
        } catch {
            foreach ($file in $moved) {
                Move-Item -LiteralPath (Join-Path $backup $file.Name) -Destination $file.FullName
            }
            throw
        }
        Write-Host "备份目录：$backup"
    } finally {
        foreach ($stream in $locks) { $stream.Dispose() }
    }
}

if ($TargetDataDir) {
    $item = Get-Item -LiteralPath $TargetDataDir
    if (!$item.PSIsContainer) { throw '请指定独立的测试数据目录。' }
    for ($parent = $item; $parent; $parent = $parent.Parent) { Assert-PlainPath $parent }
    $state = $item.FullName
    $live = Join-Path $env:LOCALAPPDATA 'PhainonAgent'
    if ($state -eq $live -or $state.StartsWith("$live\", [StringComparison]::OrdinalIgnoreCase)) {
        throw '不能重置日常 Phainon 数据目录，请使用独立测试目录。'
    }
    Move-DatabaseToBackup $state
} else {
    $state = Join-Path (Split-Path $PSScriptRoot -Parent) ('desktop/src-tauri/target/phase6-first-run-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $state -Force | Out-Null
}

$start = [Diagnostics.ProcessStartInfo]::new($exe.FullName)
$start.WorkingDirectory = $state
foreach ($key in @('PHAINON_ROOT', 'PHAINON_PYTHON', 'PHAINON_MOBILE_DIST', 'PYTHONPATH', 'PYTHONHOME',
    'VIRTUAL_ENV', 'PHAINON_DSH_STATE_DIR', 'PHAINON_BACKDROPS_DIR', 'PHAINON_BACKDROPS_FILE', 'WEBVIEW2_USER_DATA_FOLDER')) {
    [void]$start.Environment.Remove($key)
}
$start.Environment['PHAINON_APP_DATA'] = $state
$start.Environment['PATH'] = Join-Path $env:SystemRoot 'System32'
$process = [Diagnostics.Process]::Start($start)
[pscustomobject]@{ ProcessId = $process.Id; DataDir = $state; WebViewDataDir = Join-Path $state 'webview2' }
