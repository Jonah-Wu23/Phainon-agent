#Requires -Version 7.4
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'Jonah-Wu23/Phainon-agent'
$published = gh api "repos/$repo/releases/latest" | ConvertFrom-Json
if ($published.tag_name -notmatch '^v(\d+\.\d+\.\d+)$') { throw '正式版本标签异常' }
$current = [version]$Matches[1]
$next = "$($current.Major).$($current.Minor).$($current.Build + 1)"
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
[ordered]@{
    update=($rc -gt $oldDsh -or $plugin -gt $oldPlugin)
    version=$next; base=$published.tag_name; dsh="$rc"; plugin="$plugin"
    previousDsh="$oldDsh"; previousPlugin="$oldPlugin"; checked=$now.ToString('o')
} | ConvertTo-Json -Compress
