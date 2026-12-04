<#
.SYNOPSIS
Runs scripts\backup.ps1 every night, as a Windows scheduled task named "Argonaut backup".

.DESCRIPTION
It runs as you, while you're signed in (Docker Desktop must be running). If the PC was off or
asleep at that time, it runs as soon as it can. Run this again to change the folder or time;
-Remove takes the task away.

.EXAMPLE
.\scripts\install-backup-task.ps1 -Destination 'E:\Argonaut backups' -At 03:00
#>
param(
    [string]$Destination,
    [string]$At = '03:00',
    [int]$Keep = 14,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$name = 'Argonaut backup'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed the scheduled task ""$name"" (the backups already made stay)."
    exit 0
}
if (-not $Destination) { throw 'Say where the backups go: -Destination <folder>.' }

$script = Join-Path $PSScriptRoot 'backup.ps1'
$arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$script"" -Destination ""$Destination"" -Keep $Keep"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $options `
    -Description 'Backs up the Argonaut database (scripts\backup.ps1).' -Force | Out-Null
Write-Host "Every day at $At, Argonaut's database is backed up to $Destination (newest $Keep kept)."
Write-Host "Try it now with: Start-ScheduledTask -TaskName '$name'"
