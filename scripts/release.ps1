#Requires -Version 7.0
param(
    [switch]$CheckOnly,
    [string]$Python = 'python',
    [string]$SidecarPython = $Python,
    [string]$BackdropsDir = 'E:/Photo/白厄/官图',
    [string]$PhainonAssetsDir = (Join-Path $env:LOCALAPPDATA 'PhainonAgent/characters/phainon'),
    [switch]$AllBackdrops,
    [string]$PhainonVoiceSample = 'E:/AI/HSR Partner Harness/assets/reference_voices/白厄/phainon_concat.wav'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path $PSScriptRoot -Parent
$scratch = Join-Path $root 'desktop/src-tauri/target/release-work'
$secretPattern = 'sk-(proj-|ant-[a-z]+-)?[a-zA-Z0-9_-]{28,}|gh[pousr]_[[:alnum:]]{36}|AIza[[:alnum:]_-]{35}|(AKIA|ASIA)[A-Z0-9]{16}|^-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----|-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----\\n[A-Za-z0-9+/]{28,}'
$unsafePath = '(?i)(^|/)(\.env(?:\.(?!(?:example|sample|template)(?:/|$))[^/]+)?|\.credentials\.yaml|\.netrc|\.npmrc|官图|official[-_ ]?art)(?:/|$)|\.(exe|dll|msi|pmx|pmd|vmd|wav|pem|key|pfx|p12)$'

function Assert-CleanMain {
    if ((git branch --show-current) -ne 'main' -or (git status --porcelain --untracked-files=all)) {
        throw '正式出包要求本地 main 已提交且工作区干净。可用 -CheckOnly 先跑提交前检查。'
    }
}

function Get-ReleaseVersion {
    $toml = & $Python -c 'from pathlib import Path; import tomllib; print(tomllib.loads(Path("pyproject.toml").read_text("utf-8"))["project"]["version"]); print(tomllib.loads(Path("desktop/src-tauri/Cargo.toml").read_text("utf-8"))["package"]["version"])'
    $npm = [IO.File]::ReadAllText((Join-Path $root 'desktop/package.json')) | ConvertFrom-Json
    $tauri = [IO.File]::ReadAllText((Join-Path $root 'desktop/src-tauri/tauri.conf.json')) | ConvertFrom-Json
    $log = [regex]::Match([IO.File]::ReadAllText((Join-Path $root 'CHANGELOG.md')), '(?m)^##\s+\[([0-9]+\.[0-9]+\.[0-9]+)\]').Groups[1].Value
    $versions = [ordered]@{
        'pyproject.toml' = $toml[0]; 'package.json' = $npm.version; 'Cargo.toml' = $toml[1]
        'tauri.conf.json' = $tauri.version; 'CHANGELOG.md' = $log
    }
    if (@($versions.Values | Select-Object -Unique).Count -ne 1 -or $log -notmatch '^\d+\.\d+\.\d+$') {
        $detail = ($versions.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ', '
        throw "发版版本不一致：$detail"
    }
    if ([string]::IsNullOrWhiteSpace($tauri.plugins.updater.pubkey) -or !$tauri.plugins.updater.requireSignedVersion) {
        throw '发版配置缺少桌面更新公钥或签名版本验证。'
    }
    return $log
}

function Invoke-SignedDesktopBuild {
    $previousKey = [Environment]::GetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY')
    $previousPassword = [Environment]::GetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY_PASSWORD')
    try {
        if ([string]::IsNullOrWhiteSpace($previousKey)) {
            $keyPath = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'PhainonSigning/desktop.key'
            if (![IO.File]::Exists($keyPath)) { throw '缺少 Tauri 更新签名私钥。' }
            $env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
            if ([string]::IsNullOrEmpty($previousPassword)) {
                if (![IO.File]::Exists("$keyPath.dpapi")) { throw '缺少 Tauri 更新签名的 DPAPI 密码。' }
                $encryptedPassword = [IO.File]::ReadAllText("$keyPath.dpapi")
                $securePassword = ConvertTo-SecureString $encryptedPassword
                $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Net.NetworkCredential]::new('', $securePassword).Password
            }
        }
        Push-Location desktop
        try { npx --no-install tauri build --config src-tauri/tauri.bundle.conf.json --target x86_64-pc-windows-msvc --bundles nsis --ci }
        finally { Pop-Location }
    } finally {
        $env:TAURI_SIGNING_PRIVATE_KEY = $previousKey
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $previousPassword
    }
}

function Export-UpdateManifest([string]$OutputPath, [string]$Version, [IO.FileInfo]$Installer, [IO.FileInfo]$Signature) {
    $changelog = [IO.File]::ReadAllText((Join-Path $root 'CHANGELOG.md'))
    $sections = $changelog -split '(?m)^##\s+', 3
    $notes = ($sections[1] -replace '^[^\r\n]+', '').Trim()
    $feed = [ordered]@{
        version = $Version
        notes = $notes
        bytes = $Installer.Length
        pub_date = [DateTimeOffset]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = [ordered]@{
            'windows-x86_64' = [ordered]@{
                signature = [IO.File]::ReadAllText($Signature.FullName).Trim()
                url = "https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v$Version/$($Installer.Name)"
            }
        }
    }
    $feed | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $OutputPath -Encoding utf8
}

function Assert-Tree([string[]]$files) {
    foreach ($path in $files) {
        if ($path -match $unsafePath) { throw "不允许进入 Git 的文件：$path" }
        $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
        if ($item -and ($item.Length -gt 20MB -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw "不允许进入 Git 的大文件或链接：$path"
        }
    }
    $PSNativeCommandUseErrorActionPreference = $false
    $hits = @(git -c core.quotePath=false grep -Il -E --untracked --exclude-standard -e $secretPattern -- .)
    if ($LASTEXITCODE -notin 0, 1) { throw "密钥检查失败，退出码 $LASTEXITCODE。" }
    if ($hits.Count) { throw "疑似硬编码密钥，只显示路径：$($hits -join ', ')" }
}

function Get-BundleFiles([string]$folder) {
    $dir = Get-Item -LiteralPath $folder
    foreach ($item in @($dir) + @(Get-ChildItem -LiteralPath $folder -Force -Recurse)) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "打包资源包含链接：$($item.Name)" }
        if (!$item.PSIsContainer) { $item }
    }
}

function Assert-Assets([string[]]$files) {
    foreach ($folder in 'assets/characters/phainon/workshop', 'assets/characters/phainon/pixel',
        'assets/characters/jingyuan/workshop', 'assets/characters/jingyuan/pixel',
        'assets/characters/firefly/workshop', 'assets/characters/firefly/pixel', 'assets/vendor') {
        foreach ($item in (Get-BundleFiles $folder)) {
            $path = [IO.Path]::GetRelativePath($root, $item.FullName).Replace('\', '/')
            if ($path -notin $files -or $path -match $unsafePath -or $item.Length -gt 2MB -or
                $item.Extension -notin '.gif', '.png', '.json', '.wasm', '.license', '.gitkeep') {
                throw "静态资源清单不允许：$path"
            }
        }
    }
    foreach ($file in 'desktop/src-tauri/icons/icon.ico', 'desktop/src-tauri/icons/icon.png',
        'desktop/dist/index.html', 'desktop/dist/mobile/index.html', 'LICENSE', 'THIRD_PARTY_NOTICES.md') {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少安装资源：$file" }
    }
    # 角色立绘由 Vite 原样复制，逐一比对来源，避免任意图片进入安装包。
    $portraits = @{}
    foreach ($source in 'assets/characters/jingyuan/easel/gallery/portrait.webp', 'assets/characters/jingyuan/easel/collection/portrait.png',
        'assets/characters/firefly/easel/gallery/portrait.webp', 'assets/characters/firefly/easel/collection/portrait.webp') {
        if (Test-Path -LiteralPath $source -PathType Leaf) {
            $image = Get-Item -LiteralPath $source
            if ($image.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "立绘来源不能是链接：$source" }
            $portraits[$image.Extension] += @((Get-FileHash -LiteralPath $source).Hash)
        }
    }
    foreach ($item in (Get-BundleFiles 'desktop/dist')) {
        $ext = $item.Extension
        $portrait = $item.Name -cmatch '^portrait-[\w-]+\.(png|webp)$' -and
            $portraits.ContainsKey($ext) -and (Get-FileHash -LiteralPath $item.FullName).Hash -in $portraits[$ext]
        $font = $item.Name -match '^(LXGWWenKaiGB-Regular|SarasaMonoSC-Regular|SourceHanSansSC-VF\.otf|SourceHanSerifSC-VF\.otf)-[\w-]+\.(ttf|woff2)$'
        if (($ext -notin '.css', '.gif', '.html', '.js', '.md', '.svg', '.txt' -and !$font -and !$portrait) -or
            (!$font -and $item.Length -gt 2MB) -or $item.Name -match $unsafePath) {
            throw "前端构建产物不允许：$($item.Name)"
        }
        if ($ext -in '.css', '.html', '.js', '.svg', '.txt' -and
            (Select-String -LiteralPath $item.FullName -Pattern ($secretPattern.Replace('[:alnum:]', 'A-Za-z0-9')) -Quiet)) {
            throw "前端构建产物含疑似密钥，只显示文件名：$($item.Name)"
        }
    }
}

function Assert-FrozenResources {
    $frozen = Join-Path $root 'desktop/src-tauri/resources/sidecar/phainon-agent-sidecar'
    $dshRoot = Join-Path $frozen '_internal/runtimes/dsh'
    $expected = & (Join-Path $PSScriptRoot 'prepare-dsh-bundle.ps1') | ForEach-Object { $_.Substring('runtimes/dsh/'.Length) }
    $actual = @(Get-BundleFiles $dshRoot | ForEach-Object { [IO.Path]::GetRelativePath($dshRoot, $_.FullName).Replace('\', '/') })
    if (Compare-Object -ReferenceObject $expected -DifferenceObject $actual) { throw '冻结包中 DSH 文件不符合桥接清单。' }
    $sourceCA = & $SidecarPython -c 'from certifi import where; print(where())'
    foreach ($item in (Get-BundleFiles $frozen)) {
        if ($item.FullName -eq (Join-Path $frozen '_internal/certifi/cacert.pem')) {
            if ((Get-FileHash -LiteralPath $item.FullName).Hash -ne (Get-FileHash -LiteralPath $sourceCA).Hash) {
                throw '冻结包的公开 CA 证书与 Certifi 原件不符。'
            }
            continue
        }
        if ($item.Extension -notin '.dll', '.pyd', '.exe') {
            if ($item.Name -match $unsafePath -or $item.Extension -in '.vmd', '.pmx', '.pmd', '.wav') {
                throw "冻结资源不允许：$($item.Name)"
            }
        } elseif ($item.Extension -eq '.exe' -and $item.FullName -ne (Join-Path (Get-Item $frozen).FullName 'phainon-agent-sidecar.exe')) {
            throw "冻结包有未授权程序：$($item.Name)"
        }
    }
}

if (!$CheckOnly) {
    $BackdropsDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackdropsDir)
    $PhainonAssetsDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PhainonAssetsDir)
    $PhainonVoiceSample = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PhainonVoiceSample)
}
Push-Location -LiteralPath $root
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $version = Get-ReleaseVersion
    if (!$CheckOnly) { Assert-CleanMain }
    $files = @(git -c core.quotePath=false ls-files --cached --others --exclude-standard | Sort-Object -Unique)
    Assert-Tree $files
    & (Join-Path $PSScriptRoot 'prepare-dsh-bundle.ps1') | Out-Null
    $env:TEMP = (New-Item -ItemType Directory -Path $scratch -Force).FullName
    $env:TMP = $env:TEMP
    & $Python -m pytest tests/unit -q
    ruff check src tests
    npm --prefix desktop run build
    cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked
    Assert-Assets $files
    if ($CheckOnly) { Write-Host "版本 $version、全量门禁与资源检查通过。"; return }

    Assert-CleanMain
    $commit = git rev-parse HEAD
    $stageArgs = @{
        BackdropsDir = $BackdropsDir; PhainonAssetsDir = $PhainonAssetsDir
        PhainonVoiceSample = $PhainonVoiceSample; AllBackdrops = $AllBackdrops
    }
    & (Join-Path $PSScriptRoot 'stage-bundled-assets.ps1') @stageArgs
    $voiceResource = 'assets/characters/phainon/voice/phainon_concat.wav'
    $voiceDir = Join-Path $root 'desktop/src-tauri/resources/bundled-assets/characters/phainon/voice'
    $voiceFiles = @(Get-BundleFiles $voiceDir)
    if ($voiceFiles.Count -ne 1 -or $voiceFiles[0].Name -cne 'phainon_concat.wav' -or
        $voiceFiles[0].Directory.FullName -ne (Get-Item -LiteralPath $voiceDir).FullName -or $voiceFiles[0].Length -eq 0) {
        throw "安装资源须包含且只包含白厄参考语音：$voiceResource"
    }
    $output = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis'
    $record = Join-Path $output 'release-manifest.json'
    if (Test-Path -LiteralPath $record) { Copy-Item -LiteralPath $record -Destination (Join-Path $output 'release-manifest.prev.json') -Force }
    & (Join-Path $PSScriptRoot 'build-sidecar.ps1') -Python $SidecarPython
    Assert-FrozenResources
    $started = [DateTime]::UtcNow
    Invoke-SignedDesktopBuild
    $installer = Get-Item -LiteralPath (Join-Path $output "Phainon_${version}_x64-setup.exe")
    if ($installer.LastWriteTimeUtc -lt $started.AddSeconds(-2) -or $installer.Length -lt 1MB) { throw '未找到这次构建生成的真实 NSIS 安装包。' }
    $signature = Get-Item -LiteralPath "$($installer.FullName).sig"
    if ($signature.LastWriteTimeUtc -lt $started.AddSeconds(-2) -or $signature.Length -eq 0) { throw '未找到本次构建生成的安装包签名。' }
    Assert-CleanMain
    if ((git rev-parse HEAD) -ne $commit) { throw '出包期间本地提交变化，须重新出包。' }
    $release = [ordered]@{
        version = $version; commit = $commit; path = [IO.Path]::GetRelativePath($root, $installer.FullName).Replace('\', '/')
        bytes = $installer.Length; sha256 = (Get-FileHash -LiteralPath $installer.FullName).Hash.ToLowerInvariant()
        voiceSample = $voiceResource
        updateManifest = "$output/latest.json"
        updateSignature = "$output/$($signature.Name)"
    }
    Export-UpdateManifest -OutputPath (Join-Path $output 'latest.json') -Version $version -Installer $installer -Signature $signature
    & (Join-Path $PSScriptRoot 'export-installer.ps1') -ManifestPath $record -Release $release
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Pop-Location
}
