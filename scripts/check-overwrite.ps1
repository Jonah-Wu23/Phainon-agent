#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw '仅允许在 GitHub 临时 Windows 运行器执行安装验收'
}
$target = Join-Path $env:RUNNER_TEMP 'Phainon'
foreach ($version in '0.1.3','0.1.4') {
    $name = "Phainon_${version}_x64-setup.exe"
    $release = Invoke-RestMethod "https://api.github.com/repos/Jonah-Wu23/Phainon-agent/releases/tags/v$version"
    $asset = $release.assets | Where-Object name -eq $name
    $path = Join-Path $env:RUNNER_TEMP $name
    Invoke-WebRequest $asset.browser_download_url -OutFile $path
    if ("sha256:$((Get-FileHash $path).Hash)" -ine $asset.digest) { throw "安装包摘要错误 $version" }
    $process = Start-Process -FilePath $path -ArgumentList "/S /D=$target" -PassThru -Wait -WindowStyle Hidden
    if ($process.ExitCode) { throw "安装失败 $version $($process.ExitCode)" }
    $exe = Get-Item -LiteralPath "$target/phainon-desktop.exe"
    if ([version]$exe.VersionInfo.FileVersionRaw -ne [version]"$version.0") { throw "安装版本不符 $version" }
}
