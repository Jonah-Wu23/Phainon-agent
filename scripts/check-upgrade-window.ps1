#Requires -Version 7.4
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][version]$OldVersion,
    [Parameter(Mandatory)][version]$NewVersion,
    [switch]$Isolated
)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw '仅在 GitHub 临时 Windows 环境允许安装'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$work = Join-Path $env:RUNNER_TEMP 'phainon-upgrade'
$cache = Join-Path $env:LOCALAPPDATA 'PhainonAgent/updates'
if ($Exe -ne (Join-Path $work 'Phainon/phainon-desktop.exe')) { throw '安装目录不符' }

function Wait-UpgradeWindow([version]$Version, [int]$Previous) {
    $deadline = [datetime]::UtcNow.AddMinutes(3)
    do {
        Start-Sleep -Milliseconds 500
        $process = Get-Process -Name phainon-desktop -ErrorAction SilentlyContinue | Where-Object {
            $_.Id -ne $Previous -and $_.Path -eq $Exe -and $_.MainWindowTitle -ceq '白厄 · Phainon'
        }
        if ([datetime]::UtcNow -gt $deadline) { throw "未等到 $Version 自动打开主窗口" }
    } until ($process -and $process.Responding)
    if ((Get-Item -LiteralPath $Exe).VersionInfo.FileVersionRaw -ne [version]"$Version.0") {
        throw '主程序的文件版本不符'
    }
    Write-Host "主窗口已启动 $Version"
    return [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
}

function Get-UpgradeElement([string]$Name, [string]$Type = 'Button', [int]$Seconds = 60) {
    $deadline = [datetime]::UtcNow.AddSeconds($Seconds)
    do {
        $items = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($item in $items) {
            $current = $item.Current
            if ($current.ControlType.ProgrammaticName -eq "ControlType.$Type" -and
                $current.Name -cmatch $Name -and $current.IsEnabled) { return $item }
        }
        Start-Sleep -Milliseconds 200
    } while ([datetime]::UtcNow -lt $deadline)
    $errors = $items | Where-Object { $_.Current.Name -match 'UPDATE_[A-Z_]+' }
    foreach ($entry in $errors) { Write-Host $entry.Current.Name }
    throw "未找到 $Type $Name"
}

function Invoke-UpgradeButton([string]$Name, [int]$Seconds = 60) {
    $control = Get-UpgradeElement $Name 'Button' $Seconds
    $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Open-UpgradePage([version]$Version) {
    $settings = Get-UpgradeElement '^设置$'
    $settings.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    Invoke-UpgradeButton '^软件更新(?: · 新版)?$'
    $null = Get-UpgradeElement ('^' + [regex]::Escape($Version.ToString()) + '(?: · .+)?$') 'Text'
}

function Open-UpgradeConversation {
    Invoke-UpgradeButton '^phainon-upgrade'
    $editor = Get-UpgradeElement '^输入消息$' 'Edit'
    return $editor.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
}

$draft = "今天沿着海边走了一段。$([guid]::NewGuid())"
$info = [Diagnostics.ProcessStartInfo]::new($Exe)
$info.WorkingDirectory = Split-Path $Exe -Parent
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$app = [Diagnostics.Process]::Start($info)
$window = Wait-UpgradeWindow $OldVersion 0
$editor = Open-UpgradeConversation
$editor.SetValue($draft)
$null = Get-UpgradeElement '^发送$'
if ($editor.Current.Value -cne $draft) { throw '旧版未录入草稿' }
Open-UpgradePage $OldVersion
Invoke-UpgradeButton '^下载更新'
Write-Host "旧版已发现更新并开始下载 $NewVersion"
if ($Isolated) {
    $part = Join-Path $cache 'installer.part'
    $deadline = [datetime]::UtcNow.AddSeconds(45)
    while (!(Test-Path -LiteralPath $part) -or (Get-Item -LiteralPath $part).Length -lt 512KB) {
        if ([datetime]::UtcNow -gt $deadline) { throw '未收到部分安装包' }
        Start-Sleep -Milliseconds 100
    }
    Invoke-UpgradeButton '^暂停下载$'
    $null = Get-UpgradeElement '已暂停，下载进度已保存' 'Text'
    $size = (Get-Item -LiteralPath $part).Length
    $full = Get-Item -LiteralPath (Join-Path $work "Phainon_$($NewVersion)_x64-setup.exe")
    if ($size -le 0 -or $size -ge $full.Length) { throw '未保留可续传的部分文件' }
    [IO.File]::WriteAllText((Join-Path $work 'resume-offset'), $size.ToString())
    # 仅改变已暂停的临时副本，服务器仍提供原始签名包。
    $file = [IO.File]::Open($part, 'Open', 'ReadWrite', 'None')
    try {
        $first = $file.ReadByte()
        $file.Position = 0
        $file.WriteByte($first -bxor 1)
    } finally { $file.Dispose() }
    Invoke-UpgradeButton '^继续下载'
    $null = Get-UpgradeElement 'UPDATE_SIGNATURE' 'Text' 150
    if (Test-Path -LiteralPath $part) { throw '篡改的安装包未被清除' }
    Write-Host "暂停、续传、篡改拒绝及清除通过 $size"
    Invoke-UpgradeButton '^(继续|重新)下载'
}
Invoke-UpgradeButton '^重启并安装$' 240
if (!$app.WaitForExit(90000) -or $app.ExitCode) { throw '旧版未正常退出' }
$window = Wait-UpgradeWindow $NewVersion $app.Id
$editor = Open-UpgradeConversation
$deadline = [datetime]::UtcNow.AddSeconds(30)
while ($editor.Current.Value -cne $draft) {
    if ([datetime]::UtcNow -gt $deadline) { throw '新版未恢复原会话的完整草稿' }
    Start-Sleep -Milliseconds 200
}
Open-UpgradePage $NewVersion
if (Test-Path -LiteralPath (Join-Path $cache 'drafts.json')) { throw '草稿文件未被消耗' }
Write-Host "验签安装、自动重启和原会话草稿恢复通过 $NewVersion"
