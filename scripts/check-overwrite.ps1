#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw '仅允许在 GitHub 临时 Windows 运行器执行安装验收'
}
$target = Join-Path $env:RUNNER_TEMP 'Phainon'
$project = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP "workspace-$([guid]::NewGuid())")).FullName
$avatar = (Get-Item "$PSScriptRoot/../site/public/art/avatars/gentle.webp").FullName
$data = Join-Path $env:LOCALAPPDATA 'PhainonAgent'
$env:PHAINON_APP_DATA = $data

function Invoke-PhainonRequest([Diagnostics.Process]$Child, [string]$Method, [hashtable]$Params = @{}) {
    $id = [guid]::NewGuid().ToString()
    $Child.StandardInput.WriteLine((@{id=$id; method=$Method; params=$Params} | ConvertTo-Json -Compress))
    $Child.StandardInput.Flush()
    do {
        $line = $Child.StandardOutput.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(45)).GetAwaiter().GetResult()
        if ($null -eq $line) { throw "Sidecar 提前退出 $Method" }
        $reply = $line | ConvertFrom-Json
    } while ($reply.kind -eq 'event')
    if ($reply.id -ne $id) { throw "Sidecar 响应不匹配 $Method" }
    if ($reply.error) { throw "$Method $($reply.error.code) $($reply.error.message)" }
    return $reply.result
}

function Test-InstalledData([string]$ConversationId) {
    $info = [Diagnostics.ProcessStartInfo]::new("$target/sidecar/phainon-agent-sidecar.exe")
    $info.WorkingDirectory = $target
    $info.Environment['PHAINON_BUNDLED_ASSETS'] = Join-Path $target 'assets'
    $info.Environment['PHAINON_MOBILE_DIST'] = Join-Path $target 'mobile'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $child = [Diagnostics.Process]::Start($info)
    try {
        if (!$ConversationId) {
            $created = Invoke-PhainonRequest $child 'conversation.open' @{project_path=$project; timeline_id='v36_khaslana'}
            $ConversationId = $created.conversation_id
            if (!$ConversationId) { throw '创建会话失败' }
            $null = Invoke-PhainonRequest $child 'settings.desktop.save' @{motion='reduce'; power_saver=$true}
            $null = Invoke-PhainonRequest $child 'library.avatar.bind' @{character_id='phainon'; emotion='gentle'; path=$avatar}
        }
        $session = Invoke-PhainonRequest $child 'conversation.open' @{conversation_id=$ConversationId}
        if ($session.conversation_id -cne $ConversationId -or $session.project_path -ne $project -or
            $session.timeline_id -ne 'v36_khaslana' -or $session.character_id -ne 'phainon') { throw '会话恢复失败' }
        $prefs = Invoke-PhainonRequest $child 'settings.desktop.get'
        if ($prefs.motion -ne 'reduce' -or !$prefs.power_saver) { throw '桌面偏好丢失' }
        $stage = Invoke-PhainonRequest $child 'library.stage.assets' @{character_id='phainon'; timeline_id='v36_khaslana'}
        $source = Join-Path $data 'characters/phainon/avatar/emotions/gentle/source.webp'
        if ($stage.avatar.emotions.gentle.url -notlike '*gentle/source.webp' -or
            (Get-FileHash $source).Hash -ne (Get-FileHash $avatar).Hash) { throw '用户角色头像未恢复' }
        $null = Invoke-PhainonRequest $child 'app.shutdown'
        if (!$child.WaitForExit(30000) -or $child.ExitCode) { throw 'Sidecar 未正常退出' }
        return $ConversationId
    } finally {
        if (!$child.HasExited) { $child.Kill($true) }
        $child.Dispose()
    }
}

function Test-InstalledWindow([string]$Path) {
    $info = [Diagnostics.ProcessStartInfo]::new($Path)
    $info.WorkingDirectory = $target
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $app = [Diagnostics.Process]::Start($info)
    try {
        # WebView2 启动时会短暂出现无标题窗口，等正式主窗就绪再记录句柄。
        $title = '白厄 · Phainon'
        $deadline = [datetime]::UtcNow.AddSeconds(60)
        do {
            Start-Sleep -Milliseconds 500
            $app.Refresh()
            if ($app.HasExited) { throw "桌面进程提前退出 $($app.ExitCode)" }
            $sidecar = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id) AND Name='phainon-agent-sidecar.exe'"
            if ([datetime]::UtcNow -gt $deadline) { throw '桌面窗口或内置 Sidecar 启动超时' }
        } until ($app.MainWindowHandle -ne 0 -and $app.MainWindowTitle -ceq $title -and
            $app.Responding -and $sidecar)
        $handle = $app.MainWindowHandle
        Start-Sleep -Seconds 22
        $app.Refresh()
        $active = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id) AND Name='phainon-agent-sidecar.exe'"
        if ($app.HasExited -or !$app.Responding) { throw '桌面已退出或停止响应' }
        if ($app.MainWindowHandle -ne $handle -or $app.MainWindowTitle -cne $title) { throw '桌面主窗已被替换' }
        if (!$active -or $active.ProcessId -ne $sidecar.ProcessId) { throw 'Sidecar 已退出或重启' }
        if (!$app.CloseMainWindow() -or !$app.WaitForExit(30000) -or $app.ExitCode) { throw '桌面未正常关闭' }
    } finally {
        if (!$app.HasExited) { $app.Kill($true) }
        $app.Dispose()
    }
}

$saved = $null
# 跳过本次候选版，依次覆盖安装前两次发布的正式版本。
$changelog = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../CHANGELOG.md'))
$versions = [regex]::Matches($changelog, '(?m)^##\s+\[(\d+\.\d+\.\d+)\]') |
    Select-Object -First 3 | ForEach-Object { $_.Groups[1].Value }
$candidate = ([IO.File]::ReadAllText((Join-Path $PSScriptRoot '../desktop/package.json')) | ConvertFrom-Json).version
if ($versions.Count -ne 3 -or $versions[0] -ne $candidate -or
    [version]$versions[2] -ge [version]$versions[1] -or [version]$versions[1] -ge [version]$candidate) {
    throw '无法从变更记录确定覆盖安装的两个前序版本'
}
foreach ($version in $versions[2], $versions[1]) {
    $name = "Phainon_${version}_x64-setup.exe"
    $release = Invoke-RestMethod "https://api.github.com/repos/Jonah-Wu23/Phainon-agent/releases/tags/v$version"
    $asset = $release.assets | Where-Object name -eq $name
    if ($release.draft -or $release.prerelease -or $release.tag_name -cne "v$version" -or
        @($asset).Count -ne 1 -or $asset.digest -notmatch '^sha256:[0-9a-f]{64}$') { throw "正式包信息无效 $version" }
    $path = Join-Path $env:RUNNER_TEMP $name
    Invoke-WebRequest $asset.browser_download_url -OutFile $path
    if ("sha256:$((Get-FileHash $path).Hash)" -ine $asset.digest) { throw "安装包摘要错误 $version" }
    $process = Start-Process -FilePath $path -ArgumentList "/S /D=$target" -PassThru -Wait -WindowStyle Hidden
    if ($process.ExitCode) { throw "安装失败 $version $($process.ExitCode)" }
    $exe = Get-Item -LiteralPath "$target/phainon-desktop.exe"
    if ([version]$exe.VersionInfo.FileVersionRaw -ne [version]"$version.0") { throw "安装版本不符 $version" }
    $saved = Test-InstalledData $saved
    Test-InstalledWindow $exe.FullName
    $null = Test-InstalledData $saved
    Write-Host "$version 桌面重新启动通过，原会话、偏好与角色头像一致。"
}
