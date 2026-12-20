#Requires -Version 7.0
param([Parameter(Mandatory)][string]$BackdropsDir,
      [Parameter(Mandatory)][string]$PhainonAssetsDir,
      [switch]$AllBackdrops,
      [string]$PhainonVoiceSample = 'E:/AI/HSR Partner Harness/assets/reference_voices/白厄/phainon_concat.wav')

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$destination = Join-Path $root 'desktop/src-tauri/resources/bundled-assets'
$signatures = 'sk-(proj-|ant-[a-z]+-)?[a-zA-Z0-9_-]{28,}|gh[pousr]_[a-zA-Z0-9]{36}|AIza[a-zA-Z0-9_-]{35}|(AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----'
$images = '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.apng'
$mmdExt = $images + @('.pmx', '.vmd', '.json', '.dds', '.tga', '.spa', '.sph')
$entries = [Collections.Generic.List[object]]::new()

function Assert-Plain($item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "素材包含链接或目录连接：$($item.Name)"
    }
}
function Get-PlainItem([string]$path) {
    $item = Get-Item -LiteralPath $path
    for ($parent = $item; $parent; $parent = if ($parent.PSIsContainer) { $parent.Parent } else { $parent.Directory }) {
        Assert-Plain $parent
    }
    return $item
}
function Asset-Files($folder) {
    foreach ($item in Get-ChildItem -LiteralPath $folder.FullName -Force) {
        Assert-Plain $item
        if ($item.PSIsContainer) { Asset-Files $item } else { $item }
    }
}
function Add-Asset($file, [string]$relative, [string[]]$extensions) {
    if ($file.PSIsContainer -or $file.Extension -notin $extensions -or $file.Length -eq 0 -or
        $relative -match '(^|[/\\])\.|(^|[/\\])(?:credentials|secrets|phainon\.sqlite3|logs)([/\\]|$)') {
        throw "有不允许入包的素材：$relative"
    }
    if ($file.Extension -eq '.json' -and (Select-String -LiteralPath $file.FullName -Pattern $signatures -Quiet)) {
        throw "素材 JSON 含疑似密钥，只显示路径：$relative"
    }
    $entries.Add(@{ Source = $file.FullName; Relative = $relative })
}
function Require-Relative($parent, [string]$relative, [string]$extension) {
    if ($relative -match '(^[/\\]|:|(^|[/\\])\.\.?([/\\]|$))') { throw "素材路径无效：$relative" }
    $file = Get-PlainItem (Join-Path $parent $relative)
    if ($file.PSIsContainer -or $file.Extension -ne $extension -or $file.Length -eq 0) { throw "缺少可用的 $extension 文件：$relative" }
    return $file
}
function Check-Motion($value, [string]$parent) {
    if ($value -is [Collections.IDictionary]) {
        foreach ($item in $value.Values) { Check-Motion $item $parent }
    } elseif ($value -is [array]) {
        foreach ($item in $value) { Check-Motion $item $parent }
    } elseif ($value -is [string] -and $value.EndsWith('.vmd', [StringComparison]::OrdinalIgnoreCase)) {
        $null = Require-Relative $parent $value '.vmd'
    }
}
function Read-Map($file) {
    $value = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json -AsHashtable
    if ($value -isnot [Collections.IDictionary]) { throw "素材清单须为 JSON 对象：$($file.Name)" }
    return $value
}

$gallery = Get-PlainItem $BackdropsDir
$role = Get-PlainItem $PhainonAssetsDir
if (!$gallery.PSIsContainer -or !$role.PSIsContainer) { throw '图库和角色素材源必须是目录。' }
foreach ($name in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'bundled-backdrops.txt') -Encoding utf8) {
    $file = Require-Relative $gallery.FullName $name ([IO.Path]::GetExtension($name))
    if (!$AllBackdrops) { Add-Asset $file "backdrops/$name" $images }
}
if ($AllBackdrops) {
    foreach ($file in Asset-Files $gallery) {
        if ($file.Extension -notin $images) { continue }
        $name = [IO.Path]::GetRelativePath($gallery.FullName, $file.FullName)
        Add-Asset $file "backdrops/$name" $images
    }
}
$mmd = Get-PlainItem (Join-Path $role.FullName 'mmd')
$motionFile = Require-Relative $mmd.FullName 'motion-manifest.json' '.json'
$motions = Read-Map $motionFile
if ($motions.schema_version -ne 1) { throw '动作清单需要 schema_version: 1。' }
foreach ($timeline in 'pre34', 'v36_khaslana') {
    $outfit = Get-PlainItem (Join-Path $mmd.FullName "outfits/$timeline")
    $model = 'model.pmx'
    $manifest = Join-Path $outfit.FullName 'outfit.json'
    if (Test-Path -LiteralPath $manifest) {
        $config = Read-Map (Get-PlainItem $manifest)
        if ($config.model) { $model = $config.model }
    }
    $pmx = Require-Relative $outfit.FullName $model '.pmx'
    $stream = [IO.File]::OpenRead($pmx.FullName)
    try { $header = [byte[]]::new(4); if ($stream.Read($header, 0, 4) -ne 4 -or [Text.Encoding]::ASCII.GetString($header) -cne 'PMX ') { throw "PMX 文件头无效：$timeline" } }
    finally { $stream.Dispose() }
    $null = Read-Map (Require-Relative $outfit.FullName 'rig.json' '.json')
    $idle = $motions.timelines[$timeline].pipeline.idle
    if (!$idle) { $idle = $motions.pipeline.idle }
    if (!$idle) { throw "动作清单缺少 $timeline 的 idle 动作。" }
    $null = Require-Relative $mmd.FullName $idle '.vmd'
}
Check-Motion $motions $mmd.FullName
foreach ($file in Asset-Files $mmd) {
    $name = [IO.Path]::GetRelativePath($role.FullName, $file.FullName)
    Add-Asset $file "characters/phainon/$name" $mmdExt
}
$avatar = Join-Path $role.FullName 'avatar'
if (Test-Path -LiteralPath $avatar) {
    foreach ($file in Asset-Files (Get-PlainItem $avatar)) {
        $name = [IO.Path]::GetRelativePath($role.FullName, $file.FullName)
        Add-Asset $file "characters/phainon/$name" ($images + '.json')
    }
}
$voice = Get-PlainItem $PhainonVoiceSample
Add-Asset $voice 'characters/phainon/voice/phainon_concat.wav' '.wav'
Add-Asset $voice 'characters/phainon/reference_voices/phainon.wav' '.wav'
$stream = [IO.File]::OpenRead($voice.FullName)
try {
    $header = [byte[]]::new(12)
    if ($stream.Read($header, 0, 12) -ne 12 -or [Text.Encoding]::ASCII.GetString($header, 0, 4) -cne 'RIFF' -or
        [Text.Encoding]::ASCII.GetString($header, 8, 4) -cne 'WAVE') {
        throw "白厄参考语音的 RIFF/WAVE 文件头无效：$($voice.Name)"
    }
} finally { $stream.Dispose() }
foreach ($id in 'jingyuan','firefly') {
    $character = Get-PlainItem (Join-Path $root "assets/characters/$id")
    foreach ($required in 'models/default/model.pmx','models/default/rig.json','motions/motion-manifest.json') {
        $item = Get-PlainItem (Join-Path $character.FullName $required)
        if (!$item.Length) { throw "$id 素材为空 $required" }
    }
    foreach ($group in 'avatar/emotions','models/default','motions','easel/gallery') {
        foreach ($file in Asset-Files (Get-PlainItem (Join-Path $character.FullName $group))) {
            if ($file.Extension -notin $mmdExt) { continue }
            $relative = [IO.Path]::GetRelativePath($character.FullName, $file.FullName)
            Add-Asset $file "characters/$id/$relative" $mmdExt
        }
    }
    $sample = "reference_voices/$id.wav"
    Add-Asset (Get-PlainItem (Join-Path $character.FullName $sample)) "characters/$id/$sample" '.wav'
}
$resources = Split-Path $destination -Parent
$null = Get-PlainItem (Split-Path $resources -Parent)
if (!(Test-Path -LiteralPath $resources)) { New-Item -ItemType Directory -Path $resources | Out-Null }
$null = Get-PlainItem $resources
if (Test-Path -LiteralPath $destination) {
    $old = Get-PlainItem $destination
    $null = @(Asset-Files $old)
    Remove-Item -LiteralPath $destination -Recurse -Force
}
# Tauri 独立映射头像目录；没有独立头像文件时，页面从官图原图裁切。
New-Item -ItemType Directory -Path (Join-Path $destination 'characters/phainon/avatar') -Force | Out-Null
foreach ($entry in $entries) {
    $target = Join-Path $destination $entry.Relative
    New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $entry.Source -Destination $target
}
Write-Host "已暂存 $($entries.Count) 个官图、3D、动作、头像和参考语音文件。"
