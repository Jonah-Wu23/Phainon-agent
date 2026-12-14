#Requires -Version 7.4
param(
    [Parameter(Mandatory)][string]$Runtime,
    [Parameter(Mandatory)][string]$PreviousExe,
    [Parameter(Mandatory)][string]$CurrentExe,
    [string[]]$Providers = @('relayone', 'minimax-code', 'workbuddy-subscription', 'opendesign', 'qoder'),
    [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' })
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path $PSScriptRoot -Parent
$runtimeRoot = (Get-Item -LiteralPath $Runtime).FullName
$storage = Get-Item -LiteralPath (Join-Path $DshHome 'storages')
$target = Join-Path (Split-Path $runtimeRoot -Parent) "portable-$([guid]::NewGuid().ToString('N'))"
$catalog = ([IO.File]::ReadAllText("$root/runtimes/dsh/manifest.json") | ConvertFrom-Json).pluginCatalog
$links = [Collections.Generic.List[string]]::new()
$oldPath = $env:PYTHONPATH
try {
    # 仅复制已核验的 npm 安装树。登录状态交由 DSH 原生存储管理，不复制认证文件。
    foreach ($version in @($catalog.previousVersion, $catalog.version)) {
        if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '清单中的插件版本无效' }
        $profile = Get-Item -LiteralPath "$runtimeRoot/$version/home/profiles/desktop"
        $dest = Join-Path $target "$version/home"
        $null = New-Item -ItemType Directory -Path "$dest/profiles/desktop" -Force
        $install = "$dest/profiles/desktop"
        Copy-Item -LiteralPath "$($profile.FullName)/package.json" -Destination $install
        $PSNativeCommandUseErrorActionPreference = $false
        robocopy "$($profile.FullName)/node_modules" "$install/node_modules" /E /XJ /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
        $PSNativeCommandUseErrorActionPreference = $true
        if ($LASTEXITCODE -gt 7) { throw "准备插件失败，robocopy $LASTEXITCODE" }
        $junction = New-Item -ItemType Junction -Path "$dest/storages" -Target $storage.FullName
        $links.Add($junction.FullName)
    }
    $env:PYTHONPATH = "$root;$root/src"
    $failures = @()
    foreach ($provider in ($Providers | Select-Object -Unique)) {
        if ($provider -notin $catalog.providers -or $provider -in 'codex-chatgpt','chatgpt-api') { continue }
        $PSNativeCommandUseErrorActionPreference = $false
        python "$root/tests/integration/release_subscription.py" --runtime $target --exe $PreviousExe $CurrentExe --provider $provider
        $PSNativeCommandUseErrorActionPreference = $true
        if ($LASTEXITCODE -eq 0) { Write-Host "四组订阅验收通过 $provider"; return }
        if ($LASTEXITCODE -ne 3) { throw "订阅环境故障，退出码 $LASTEXITCODE" }
        $failures += $provider
    }
    throw "候选线路均未通过，请检查已授权线路：$($failures -join ', ')"
} finally {
    $env:PYTHONPATH = $oldPath
    foreach ($path in $links) {
        $item = Get-Item -LiteralPath $path
        if ($item.LinkType -ne 'Junction' -or $item.LinkTarget -ne $storage.FullName) {
            throw '原连接发生变化，已停止清理'
        }
        Remove-Item -LiteralPath $path
    }
}
