#Requires -Version 7.4
param([switch]$Inspect, [string]$Root = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'Jonah-Wu23/Phainon-agent'
function Send-ReleaseNotice([string]$Message) {
    Add-Type -AssemblyName System.Windows.Forms
    $notice = [Windows.Forms.NotifyIcon]::new()
    try {
        $notice.Icon = [Drawing.SystemIcons]::Information
        $notice.Visible = $true
        $notice.ShowBalloonTip(10000, 'Phainon Agent', $Message, 'Info')
        Start-Sleep -Seconds 12
    } finally { $notice.Dispose() }
}
Set-Location -LiteralPath $root
$state = Join-Path $root '.tmp/release-watch'
$lock = [Threading.Mutex]::new($false, 'Local\PhainonReleaseWatch')
if (!$lock.WaitOne(0)) { return }
try {
    if ((git remote get-url origin) -notmatch '^(https://github\.com/|git@github\.com:)Jonah-Wu23/Phainon-agent(\.git)?$') {
        throw '发布仓库地址不符'
    }
    $published = gh api "repos/$repo/releases/latest" | ConvertFrom-Json
    if ($published.tag_name -notmatch '^v(\d+\.\d+\.\d+)$') { throw '正式版本标签异常' }
    $current = [version]$Matches[1]
    $next = "$($current.Major).$($current.Minor).$($current.Build + 1)"
    $pending = Join-Path $state 'pending.json'
    if (Test-Path -LiteralPath $pending) {
        $job = [IO.File]::ReadAllText($pending) | ConvertFrom-Json
        if ($job.version -notin @("$current", $next)) { throw '待完成任务与正式版冲突' }
    } else {
        $manifest = gh api "repos/$repo/contents/runtimes/dsh/manifest.json?ref=$($published.tag_name)" -H 'Accept: application/vnd.github.raw+json' | ConvertFrom-Json
        $oldDsh = @($manifest.runtimes.baseline | ForEach-Object { [semver]$_ } | Sort-Object -Descending)[0]
        $oldPlugin = [semver]$manifest.pluginCatalog.version
        $now = [datetimeoffset]::UtcNow
        $releases = gh api --paginate 'repos/deepseek-ai/deepseek-harness/releases?per_page=100' --jq '.[] | select(.draft == false and .published_at != null) | .tag_name'
        $rc = $releases | ForEach-Object {
            if ($_ -match '^(?:dsh-)?v?(\d+\.\d+\.\d+-rc\.\d+)$') { [semver]$Matches[1] }
        } | Sort-Object -Descending | Select-Object -First 1
        $npm = Invoke-RestMethod 'https://registry.npmjs.org/@eddyskywalker%2fdsh-chatgpt-subscription' -TimeoutSec 60
        $latest = [semver]$npm.'dist-tags'.latest
        $plugin = $npm.versions.PSObject.Properties | Where-Object {
            $_.Name -match '^\d+\.\d+\.\d+$' -and [semver]$_.Name -le $latest -and !$_.Value.deprecated -and
            $npm.time.($_.Name) -and ([datetimeoffset]$npm.time.($_.Name)).AddMinutes(1440) -le $now
        } | ForEach-Object { [semver]$_.Name } | Sort-Object -Descending | Select-Object -First 1
        if (!$rc -or !$plugin -or !$oldDsh -or !$oldPlugin -or $rc -lt $oldDsh -or $plugin -lt $oldPlugin) {
            throw '上游版本缺失或倒退，停止发布'
        }
        if ($rc -eq $oldDsh -and $plugin -eq $oldPlugin) { return }
        $job = [ordered]@{
            version=$next; base=$published.tag_name; dsh="$rc"; plugin="$plugin"
            previousDsh="$oldDsh"; previousPlugin="$oldPlugin"; checked=$now.ToString('o')
        }
    }
    $json = $job | ConvertTo-Json -Compress
    if ($Inspect) { return $json }
    [void][IO.Directory]::CreateDirectory($state)
    if (!(Test-Path -LiteralPath $pending)) {
        [IO.File]::WriteAllText("$pending.new", $json)
        [IO.File]::Move("$pending.new", $pending)
    }
    $codex = Join-Path (Get-AppxPackage OpenAI.Codex).InstallLocation 'app/resources/codex.exe'
    $prompt = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'release-task.md'))
    $result = Join-Path $state "v$($job.version).md"
    $run = [guid]::NewGuid().ToString()
    $report = "$state/$run.md"
    "$prompt`n本次固定目标 $json" | & $codex exec --approve-for-me -C $root -o $report -
    [IO.File]::Move($report, $result, $true)
    $live = gh api "repos/$repo/releases/latest" | ConvertFrom-Json
    $branch = "codex/release-v$($job.version)"
    $refs = git ls-remote --heads origin "refs/heads/$branch"
    if ($live.tag_name -ne "v$($job.version)" -or $refs -or
        ([IO.File]::ReadAllLines($result)[-1] -cne "VERIFIED v$($job.version)")) {
        throw "版本任务尚未完成，见 $result"
    }
    [IO.File]::Move($pending, "$state/v$($job.version).json")
    Send-ReleaseNotice "已发布 v$($job.version)，验收结果见 $result"
} catch {
    if (!$Inspect) {
        [void][IO.Directory]::CreateDirectory($state)
        [IO.File]::AppendAllText("$state/failures.log", "$(Get-Date -Format o) $($_.FullyQualifiedErrorId) line $($_.InvocationInfo.ScriptLineNumber)`n")
        Send-ReleaseNotice "自动更新未完成，请查看 $state"
    }
    throw
} finally {
    $lock.ReleaseMutex()
    $lock.Dispose()
}
