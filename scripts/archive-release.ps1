#Requires -Version 7.4
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^\d+\.\d+\.\d+\z')]
    [string]$Version,
    [switch]$Cleanup
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$tag = "v$Version"
# 从任一关联工作树执行时，交付目录始终位于主工作区。
$common = git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir
$root = Split-Path $common -Parent
$archive = Join-Path $root 'deliverables'
$destination = Join-Path $archive $tag
$scratch = Join-Path $root '.tmp/release-watch'
$public = Join-Path $scratch "public-$tag"
$bundle = Join-Path $scratch "release-$tag"

function Assert-Directory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "需要普通目录：$Path"
    }
}

$release = gh api "repos/Jonah-Wu23/Phainon-agent/releases/tags/$tag" | ConvertFrom-Json
if ($release.tag_name -cne $tag -or $release.draft -or $release.prerelease -or $release.assets.Count -ne 6) {
    throw "$tag 正式发布信息或附件数量异常"
}
$installer = "Phainon_${Version}_x64-setup.exe"
$apk = @($release.assets.name -cmatch '^Phainon_\d+\.\d+\.\d+_android\.apk\z')
if ($apk.Count -ne 1) { throw "$tag 必须包含一个 Android 安装包" }
$names = @($installer, "$installer.sig", "Phainon_${Version}_source.zip", $apk[0], 'latest.json', 'release-manifest.json')
$expected = @{}
foreach ($asset in $release.assets) {
    if ($asset.name -cnotin $names -or $asset.state -ne 'uploaded' -or $asset.size -le 0 -or
        $asset.digest -notmatch '^sha256:[0-9a-f]{64}\z') { throw "发布附件无效：$($asset.name)" }
    $expected.Add($asset.name, $asset)
}

function Assert-ReleaseFiles([string]$Path) {
    Assert-Directory $Path
    $items = @(Get-ChildItem -LiteralPath $Path -Force)
    if ($items.Count -ne 6) { throw "交付目录应恰好包含六份文件：$Path" }
    foreach ($file in $items) {
        $asset = $expected[$file.Name]
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $file.Name -cne $asset.name -or $file.Length -ne $asset.size) { throw "附件不符：$($file.FullName)" }
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
        if ("sha256:$hash" -ne $asset.digest) { throw "SHA-256 不符：$($file.FullName)" }
    }
}

foreach ($path in @((Join-Path $root '.tmp'), $scratch, $archive)) {
    if (Test-Path -LiteralPath $path) { Assert-Directory $path }
}
$sources = @($public, $bundle) | Where-Object { Test-Path -LiteralPath $_ }
foreach ($source in $sources) { Assert-ReleaseFiles $source }
if (!(Test-Path -LiteralPath $destination)) {
    if (!$sources) { throw "找不到 $tag 的公开下载或出包目录" }
    [void][IO.Directory]::CreateDirectory($archive)
    $stage = Join-Path $archive (".archive-$tag-" + [guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $stage)
    $source = @($sources)[0]
    foreach ($name in $names) {
        [IO.File]::Copy((Join-Path $source $name), (Join-Path $stage $name))
    }
    # 避免 Windows 安装包继承临时目录的低完整性标签。
    if ($IsWindows) { icacls.exe (Join-Path $stage $installer) /setintegritylevel M | Out-Null }
    Assert-ReleaseFiles $stage
    [IO.Directory]::Move($stage, $destination)
}
Assert-ReleaseFiles $destination
Write-Host "$tag 六份交付物均与 GitHub SHA-256 一致：$destination"
if ($Cleanup) {
    foreach ($source in $sources) {
        foreach ($name in $names) { [IO.File]::Delete((Join-Path $source $name)) }
        [IO.Directory]::Delete($source)
    }
}
