# Register the dedicated-host boot and Sunday reboot tasks.
# Run once from an elevated PowerShell on the server, in the auto-logon account:
#   cd D:\projects\scm-agent
#   .\deploy\dedicated-host\Register-ScmHostTasks.ps1
# Re-run after the repository path changes. This does not start a reboot.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scm-host-common.ps1')

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error 'Run this script from an elevated PowerShell. The weekly task must be allowed to shut Windows down, and the old shutdown /f task must be disabled.'
    exit 1
}

$startupScript = Join-Path $PSScriptRoot 'scm-agent-startup.ps1'
$rebootScript = Join-Path $PSScriptRoot 'scm-agent-weekly-reboot.ps1'
foreach ($path in @($startupScript, $rebootScript)) {
    if (-not (Test-Path -LiteralPath $path)) {
        Write-Error "missing $path"
        exit 1
    }
}

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Hours 3)
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Highest

$startupAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$startupScript`""
$existingStartup = Get-ScheduledTask -TaskName 'scm-agent-startup' -ErrorAction SilentlyContinue
if ($existingStartup) {
    Set-ScheduledTask -TaskName 'scm-agent-startup' -Action $startupAction | Out-Null
    Write-Host 'updated scm-agent-startup action; existing trigger was kept'
} else {
    $startupTrigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
    $startupTrigger.Delay = 'PT2M'
    Register-ScheduledTask -TaskName 'scm-agent-startup' -Action $startupAction -Trigger $startupTrigger -Principal $taskPrincipal -Settings $settings -Description 'Start scm-agent only when scm_dev already has business tables.' | Out-Null
    Write-Host 'registered scm-agent-startup at logon + 2 minutes'
}

$rebootAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$rebootScript`""
$rebootTrigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '23:10'
Register-ScheduledTask -TaskName 'scm-agent-weekly-reboot' -Action $rebootAction -Trigger $rebootTrigger -Principal $taskPrincipal -Settings $settings -Force -Description 'Dump scm_dev, stop Docker and WSL, then reboot without /f.' | Out-Null
Write-Host 'registered scm-agent-weekly-reboot Sunday 23:10'

Get-ScheduledTask | ForEach-Object {
    if ($_.TaskName -eq 'scm-agent-weekly-reboot' -or $_.TaskName -eq 'scm-agent-startup') { return }
    $command = ($_.Actions | ForEach-Object { '{0} {1}' -f $_.Execute, $_.Arguments }) -join ' | '
    if ($command -match 'shutdown' -and $command -match '(?i)(^|\s)/f(\s|$)') {
        Disable-ScheduledTask -TaskName $_.TaskName -TaskPath $_.TaskPath | Out-Null
        Write-Host "disabled forced reboot task $($_.TaskPath)$($_.TaskName)"
    }
}

Write-Host "repo: $script:ScmHostRoot"
Write-Host 'Done. No reboot was started.'
