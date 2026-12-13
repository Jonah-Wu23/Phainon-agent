#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$ManifestPath,
    [System.Collections.IDictionary]$Release
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path $PSScriptRoot -Parent
if ($null -eq $Release) {
    $Release = [IO.File]::ReadAllText((Get-Item -LiteralPath $ManifestPath).FullName) | ConvertFrom-Json -AsHashtable
}
$source = Get-Item -LiteralPath (Join-Path $root $Release.path)
$dir = Join-Path $root 'desktop/src-tauri/target/phase6-medium'
if (![IO.Directory]::Exists($dir)) {
    [void][IO.Directory]::CreateDirectory($dir)
}
function Assert-DeliveryIntegrity([string]$Path) {
    $labels = icacls.exe $Path
    if ($labels -match 'S-1-16-(0|4096)\b|Low Mandatory Level|Untrusted Mandatory Level|低强制级别|不受信任的强制级别') {
        throw '导出目录或安装包的完整性过低，请从普通 Windows 用户的构建目录导出。'
    }
}
Assert-DeliveryIntegrity $dir
$destination = Join-Path $dir $source.Name
$staged = Join-Path $dir ([IO.Path]::GetRandomFileName())
try {
    # 同卷直接移动会保留构建产物的低完整性标签，导致 NSIS 写不了用户的临时目录。
    $inputFile = [IO.File]::OpenRead($source.FullName)
    try {
        $outputFile = [IO.File]::Open($staged, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try { $inputFile.CopyTo($outputFile) } finally { $outputFile.Dispose() }
    } finally { $inputFile.Dispose() }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $staged).Hash -ine $Release.sha256) { throw '交付副本与构建清单的 SHA-256 不一致。' }
    Assert-DeliveryIntegrity $staged
    [IO.File]::Move($staged, $destination, $true)
} finally {
    [IO.File]::Delete($staged)
}
$Release['deliveryPath'] = [IO.Path]::GetRelativePath($root, $destination).Replace([IO.Path]::DirectorySeparatorChar, [char]'/')
foreach ($field in 'updateSignature', 'updateManifest') {
    if (!$Release.Contains($field)) { continue }
    $artifact = Get-Item -LiteralPath (Join-Path $root $Release[$field])
    $exportedArtifact = Join-Path $dir $artifact.Name
    [IO.File]::Copy($artifact.FullName, $exportedArtifact, $true)
    $Release["${field}DeliveryPath"] = [IO.Path]::GetRelativePath($root, $exportedArtifact).Replace([IO.Path]::DirectorySeparatorChar, [char]'/')
}
$json = $Release | ConvertTo-Json
$json | Set-Content -LiteralPath $ManifestPath -Encoding utf8
$json | Set-Content -LiteralPath (Join-Path $dir 'release-manifest.json') -Encoding utf8
Write-Host "可直接双击的安装包：$destination"
$json
