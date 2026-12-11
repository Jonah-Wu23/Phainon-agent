#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dsh = Join-Path $root 'runtimes/dsh'
$manifest = [IO.File]::ReadAllText((Join-Path $dsh 'manifest.json')) | ConvertFrom-Json -AsHashtable
$packages = @(
    '@deepseek-ai/dsh', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app',
    '@deepseek-ai/dsh-sdk-jsonrpc-server', '@deepseek-ai/dsh-sdk-protocol',
    '@deepseek-ai/dsh-experimental-auto-review'
)
$version = '^\d+\.\d+\.\d+(-(?:alpha|beta|rc)\.\d+)?$'
$catalog = $manifest.pluginCatalog
$expectedProviders = 29
if ($manifest.schema_version -ne 1 -or $manifest.target_distribution -ne 'dsh-desktop' -or
    $manifest.source_profile -ne 'desktop' -or [string]::IsNullOrWhiteSpace($manifest.packageRange) -or
    $manifest.packages.Count -ne $packages.Count -or
    ($manifest.packages.Values | Select-Object -Unique).Count -ne 1 -or
    $manifest.minimumPackages.Count -ne 1 -or
    $manifest.minimumPackages['@eddyskywalker/dsh-chatgpt-subscription'] -notmatch $version -or
    $catalog.package -ne '@eddyskywalker/dsh-chatgpt-subscription' -or
    $catalog.version -notmatch $version -or [string]::IsNullOrWhiteSpace($catalog.source) -or
    $catalog.providers.Count -ne $expectedProviders -or
    ($catalog.providers | Select-Object -Unique).Count -ne $expectedProviders -or
    ($catalog.providers | Where-Object { $_ -notmatch '^[a-z0-9][a-z0-9-]*$' }).Count -ne 0 -or
    $manifest.serverInfo.name -ne 'deepseek-harness-sdk-runtime' -or $manifest.serverInfo.version -notmatch $version) {
    throw 'DSH 清单与桌面版包锁定契约不符。'
}
foreach ($package in $packages) {
    if ($manifest.packages[$package] -notmatch $version) { throw "DSH 软件包缺少确切版本：$package" }
}
$baseline = @($manifest.packages.Values | Select-Object -Unique)[0]
$range = [regex]::Match([string]$manifest.packageRange, '^>=([0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)\.[0-9]+)?) <0\.3\.0-0$')
if (-not $range.Success -or $range.Groups[1].Value -ne $baseline) {
    throw "DSH 核心包支持范围必须从已验证基线 $baseline 起并止于 0.3.0-0：$($manifest.packageRange)"
}

# 仅把桥接源文件和清单作为构建输入，不复制整个运行时目录。
$files = @(
    'desktop-sdk.mjs', 'desktop-sdk-catalog.mjs', 'desktop-sdk-version.mjs', 'dialogue-bridge.mjs',
    'profiles/phainon-sdk/cordis.patch.yml',
    'plugins/phainon-sdk-control/index.mjs', 'plugins/phainon-sdk-control/tool-replay.mjs'
)
if ($manifest.bundledBridgeSha256.Count -ne $files.Count) { throw 'DSH 桥接文件签名清单数量不符。' }
foreach ($relative in $files) {
    $file = Get-Item -LiteralPath (Join-Path $dsh $relative)
    for ($item = $file; $item; $item = if ($item.PSIsContainer) { $item.Parent } else { $item.Directory }) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "DSH 桥接文件经过链接：$relative" }
        if ($item.FullName -eq $dsh) { break }
    }
    if ($file.PSIsContainer) { throw "DSH 桥接入口不是普通文件：$relative" }
    $text = [IO.File]::ReadAllText($file.FullName).Replace("`r`n", "`n")
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text)))
    if ($hash -ine $manifest.bundledBridgeSha256[$relative]) { throw "DSH 桥接文件与清单校验值不符：$relative" }
}
foreach ($relative in @($files) + 'manifest.json') { "runtimes/dsh/$relative" }
