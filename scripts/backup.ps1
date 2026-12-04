<#
.SYNOPSIS
Backs up Argonaut's database to a folder of dated files, keeping the newest ones.

.DESCRIPTION
The live copy on the other machine follows every change within a second, mistakes included
(a deleted note is deleted there too). These backups are the way back in time. Point
-Destination at a folder that isn't on this PC's own disk: a cloud-synced folder, a USB disk
or a network share.

Each file is checked before it's kept: one PostgreSQL can't read back is thrown away and the
older ones stay. Restore one with the commands under "Backups" in the README.

.EXAMPLE
.\scripts\backup.ps1 -Destination 'E:\Argonaut backups' -Keep 30
#>
param(
    [Parameter(Mandatory)][string]$Destination,
    [int]$Keep = 14,
    [string]$Container = 'argonaut-db'
)

$ErrorActionPreference = 'Stop'
if ($Keep -lt 1) { throw '-Keep must be at least 1.' }
New-Item -ItemType Directory -Force $Destination | Out-Null

$running = & docker inspect -f '{{.State.Running}}' $Container 2>$null
if ($running -ne 'true') { throw "The $Container container isn't running, so there's nothing to back up. Start Argonaut first." }

$file = Join-Path $Destination ("argonaut-{0:yyyy-MM-dd-HHmm}.dump" -f (Get-Date))
& docker exec $Container pg_dump -U argonaut -Fc -f /tmp/argonaut-backup.dump argonaut
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed.' }
& docker exec $Container pg_restore --list /tmp/argonaut-backup.dump | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The backup came out unreadable; nothing was kept.' }
# Copied out with docker cp: PowerShell would corrupt binary output redirected with >.
& docker cp "${Container}:/tmp/argonaut-backup.dump" $file
if ($LASTEXITCODE -ne 0) { throw "Couldn't write $file." }
& docker exec $Container rm -f /tmp/argonaut-backup.dump

$size = [math]::Round((Get-Item $file).Length / 1MB, 1)
Write-Host "Backed up to $file ($size MB)"

# Only this script's own files are counted and removed.
Get-ChildItem $Destination -Filter 'argonaut-*.dump' |
    Where-Object { $_.Name -match '^argonaut-\d{4}-\d{2}-\d{2}-\d{4}\.dump$' } |
    Sort-Object Name -Descending |
    Select-Object -Skip $Keep |
    ForEach-Object { Remove-Item $_.FullName; Write-Host "Removed the older $($_.Name)" }
