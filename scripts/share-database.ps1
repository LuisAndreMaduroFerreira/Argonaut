<#
.SYNOPSIS
Prepares Argonaut's database to feed a live copy on the second machine.

.DESCRIPTION
Called by share-windows.ps1. Safe to run again: it only adds what's missing.
- A login that may only replicate ("replicator"), with the given password.
- A replication slot ("ubuntu_standby"), so changes are kept for the copy while it's offline,
  up to 4 GB; past that the copy has to be made again (linux/install.sh --reset-standby).
- A line in pg_hba.conf letting that login replicate, with its password.
Nothing in your notes or settings is touched.
#>
param(
    [Parameter(Mandatory)][string]$ReplicationPassword,
    [string]$Container = 'argonaut-db',
    [string]$Slot = 'ubuntu_standby'
)

$ErrorActionPreference = 'Stop'
if ($Slot -notmatch '^[a-z_][a-z0-9_]*$') { throw 'The slot name may only hold lowercase letters, digits and underscores.' }

$sql = @"
SELECT format('CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD %L', :'pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replicator')
\gexec
SELECT format('ALTER ROLE replicator WITH REPLICATION LOGIN PASSWORD %L', :'pw')
\gexec
SELECT pg_create_physical_replication_slot('$Slot')
WHERE NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '$Slot');
ALTER SYSTEM SET max_slot_wal_keep_size = '4GB';
"@
$sql | & docker exec -i $Container psql -U argonaut -d argonaut -v ON_ERROR_STOP=1 -q -v "pw=$ReplicationPassword" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Couldn't set up replication in $Container" }

# pg_hba.conf lives with the data, so the line survives restarts and rebuilds. Connections
# arrive through Docker's port forwarding, so they can't be told apart by address; the
# password is what lets the copy in, and only for replication.
$hba = @'
#!/bin/sh
set -e
file="$PGDATA/pg_hba.conf"
grep -q '^host replication replicator ' "$file" || printf '%s\n' 'host replication replicator all scram-sha-256' >> "$file"
'@
$script = Join-Path ([System.IO.Path]::GetTempPath()) 'argonaut-hba.sh'
[System.IO.File]::WriteAllText($script, $hba.Replace("`r`n", "`n"), (New-Object System.Text.UTF8Encoding $false))
& docker cp $script "${Container}:/tmp/argonaut-hba.sh"
Remove-Item $script
& docker exec $Container sh /tmp/argonaut-hba.sh
if ($LASTEXITCODE -ne 0) { throw "Couldn't update pg_hba.conf in $Container" }
& docker exec $Container rm -f /tmp/argonaut-hba.sh
& docker exec $Container psql -U argonaut -d argonaut -q -c 'SELECT pg_reload_conf()' | Out-Null
Write-Host "  Replication ready in $Container (login replicator, slot $Slot)"
