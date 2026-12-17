#Requires -Version 7.0
param([string]$Python = 'python')

$ErrorActionPreference = 'Stop'
$Python = (Get-Command $Python -CommandType Application | Select-Object -First 1).Source
$root = Split-Path $PSScriptRoot -Parent
$tauri = Join-Path $root 'desktop/src-tauri'
$name = 'phainon-agent-sidecar'
$work = Join-Path $tauri 'target/phase6-sidecar'
$dist = Join-Path $tauri 'resources/sidecar'

& $Python -c 'import struct, sys; from PyInstaller import __version__; sys.exit(0 if sys.platform == "win32" and struct.calcsize("P") == 8 else "需要 Windows x64 Python")'
if ($LASTEXITCODE -ne 0) { throw '需要已安装 PyInstaller 的 Windows x64 Python。' }

New-Item -ItemType Directory -Path $work -Force | Out-Null
$data = @()
foreach ($folder in Get-ChildItem -LiteralPath (Join-Path $root 'config/characters') -Directory) {
    if (Test-Path -LiteralPath (Join-Path $folder.FullName 'character.yaml') -PathType Leaf) {
        foreach ($file in Get-ChildItem -LiteralPath $folder.FullName -File) {
            if ($file.Extension -in '.yaml', '.md') {
                $data += '--add-data', "$($file.FullName):phainon_agent/config/characters/$($folder.Name)"
            }
        }
    }
}
foreach ($path in (& (Join-Path $PSScriptRoot 'prepare-dsh-bundle.ps1'))) {
    $data += '--add-data', "$(Join-Path $root $path):$(Split-Path $path -Parent)"
}
foreach ($file in 'silero_vad_v5.onnx', 'silero-vad-LICENSE.txt') {
    $data += '--add-data', "$(Join-Path $root "src/phainon_agent/voice/assets/$file"):phainon_agent/voice/assets"
}

$build = @(
    '--onedir', '--console', '--noupx', '--noconfirm', '--name', $name,
    '--specpath', $work, '--workpath', $work, '--distpath', $dist,
    '--paths', (Join-Path $root 'src'), '--paths', $root,
    '--hidden-import', 'phainon_agent.config',
    '--additional-hooks-dir', (Join-Path $PSScriptRoot 'freeze-hooks'),
    '--exclude-module', 'IPython'
)
Push-Location -LiteralPath $work
$previousCache = $env:PYINSTALLER_CONFIG_DIR
try {
    $env:PYINSTALLER_CONFIG_DIR = Join-Path $work 'cache'
    & $Python -m PyInstaller @build @data (Join-Path $PSScriptRoot 'sidecar_entry.py')
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller 打包失败，退出码 $LASTEXITCODE。" }
    $exe = Join-Path $dist "$name/$name.exe"
    $check = [Diagnostics.ProcessStartInfo]::new($exe, '--check-bundle')
    $check.WorkingDirectory = $work
    foreach ($key in @('PYTHONPATH', 'PYTHONHOME', 'PHAINON_ROOT', 'PHAINON_PYTHON')) {
        [void]$check.Environment.Remove($key)
    }
    $check.Environment['PATH'] = Join-Path $env:SystemRoot 'System32'
    $process = [Diagnostics.Process]::Start($check)
    try {
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "冻结资源检查失败，退出码 $($process.ExitCode)。" }
    } finally {
        $process.Dispose()
    }
    Write-Host "独立 Sidecar: $exe"
} finally {
    $env:PYINSTALLER_CONFIG_DIR = $previousCache
    Pop-Location
}
