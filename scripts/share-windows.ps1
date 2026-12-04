<#
.SYNOPSIS
Shares this PC's Argonaut with your other machine (Ubuntu), privately, through Tailscale.

.DESCRIPTION
This PC stays the main one: its database is the one you write to. The other machine:
- opens Argonaut from here, at https://<this PC's Tailscale name>/, with live updates;
- keeps a live copy of the database (a read-only standby), current within about a second,
  which can take over if this PC is lost (linux/promote.sh).

What this script does, and running it again only fills in what's missing:
1. Checks Tailscale is installed and signed in (offers to install it with winget).
2. Adds REPLICATION_PASSWORD and SHARE_HOST to .env, and asks for the browser version's
   password if none is set yet (set-password.ps1).
3. Restarts the containers so the API knows them.
4. Prepares the database for the live copy (share-database.ps1).
5. Publishes two things to your tailnet only, with Tailscale Serve: the app over HTTPS (443),
   and the database's port 5433 for the copy.
6. Writes share\ubuntu.env: everything the other machine needs. Copy it there.

.PARAMETER Status
Shows how the sharing stands: Tailscale, Serve, and the live copy's lag.

.PARAMETER Stop
Stops publishing to the tailnet (Tailscale Serve off). The settings in .env stay.
#>
param([switch]$Status, [switch]$Stop)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $root '.env'
$shareDir = Join-Path $root 'share'

function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Ask([string]$question) { (Read-Host "$question [y/N]") -match '^(y|yes|s|sim)$' }

function Find-Tailscale {
    $command = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $default = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
    if (Test-Path $default) { return $default }
    return $null
}

function Read-EnvFile {
    $values = [ordered]@{}
    if (Test-Path $envFile) {
        foreach ($line in Get-Content $envFile) {
            if ($line -match '^\s*([A-Z_][A-Z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2] }
        }
    }
    return $values
}

# Sets one setting in .env, keeping every other line and comment as it was.
function Set-EnvValue([string]$name, [string]$value) {
    $lines = @(if (Test-Path $envFile) { Get-Content $envFile })
    $found = $false
    $lines = @($lines | ForEach-Object {
        if ($_ -match "^\s*$name=") { $found = $true; "$name=$value" } else { $_ }
    })
    if (-not $found) { $lines += "$name=$value" }
    [System.IO.File]::WriteAllLines($envFile, [string[]]$lines, (New-Object System.Text.UTF8Encoding $false))
}

function New-Secret {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    return ([Convert]::ToBase64String($bytes)) -replace '[+/=]', ''
}

$tailscale = Find-Tailscale

if ($Status) {
    Step 'Tailscale'
    if ($tailscale) { & $tailscale status; Write-Host ''; & $tailscale serve status } else { Write-Host '  not installed' }
    Step 'Live copy on the other machine'
    & docker exec argonaut-db psql -U argonaut -d argonaut -c "SELECT application_name, client_addr, state, sync_state, replay_lag FROM pg_stat_replication" -c "SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS kept_for_it FROM pg_replication_slots"
    exit 0
}

if ($Stop) {
    if (-not $tailscale) { throw 'Tailscale isn''t installed, so nothing is being shared.' }
    & $tailscale serve reset
    Write-Host 'Argonaut is no longer published to your tailnet. Run this script again to share it again.'
    exit 0
}

# --- 1. Tailscale -----------------------------------------------------------------------------
Step 'Tailscale'
if (-not $tailscale) {
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Ask '  Tailscale isn''t installed. Install it with winget now?')) {
        winget install --exact --id tailscale.tailscale --accept-package-agreements
        $tailscale = Find-Tailscale
    }
    if (-not $tailscale) { throw 'Install Tailscale from https://tailscale.com/download/windows, sign in, then run this again.' }
}
$state = & $tailscale status --json | ConvertFrom-Json
if ($state.BackendState -ne 'Running') {
    Write-Host '  Tailscale isn''t signed in: a browser window opens to sign in.'
    & $tailscale up
    $state = & $tailscale status --json | ConvertFrom-Json
    if ($state.BackendState -ne 'Running') { throw 'Tailscale still isn''t connected. Sign in from its tray icon, then run this again.' }
}
$hostName = ([string]$state.Self.DNSName).TrimEnd('.').ToLower()
$address = @($state.Self.TailscaleIPs | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' })[0]
if (-not $hostName -or -not $address) { throw 'Tailscale didn''t report this PC''s name and address. Is MagicDNS on in the admin console?' }
Write-Host "  This PC on your tailnet: $hostName ($address)"

# --- 2. Settings ------------------------------------------------------------------------------
Step 'Settings (.env)'
$settings = Read-EnvFile
if (-not $settings['REPLICATION_PASSWORD']) { Set-EnvValue 'REPLICATION_PASSWORD' (New-Secret); Write-Host '  Added REPLICATION_PASSWORD' }
Set-EnvValue 'SHARE_HOST' $hostName
$settings = Read-EnvFile

# --- 3. Containers ----------------------------------------------------------------------------
Step 'Restarting the containers with the new settings'
& docker compose --project-directory $root up -d --build
if ($LASTEXITCODE -ne 0) { throw 'docker compose couldn''t start the containers.' }

# --- 4. Database ------------------------------------------------------------------------------
Step 'Preparing the database for the live copy'
& (Join-Path $PSScriptRoot 'share-database.ps1') -ReplicationPassword $settings['REPLICATION_PASSWORD']

# --- The browser version's password -------------------------------------------------------------
Step 'The password the browser version signs in with'
$deadline = (Get-Date).AddMinutes(2)
$session = $null
while (-not $session -and (Get-Date) -lt $deadline) {
    try { $session = Invoke-RestMethod -UseBasicParsing 'http://localhost:8787/api/auth/session' -TimeoutSec 5 }
    catch { Start-Sleep -Seconds 2 }
}
if (-not $session) { throw 'Argonaut didn''t answer on http://localhost:8787 after restarting.' }
if ($session.passwordSet) {
    Write-Host '  A password is set. scripts\set-password.ps1 changes it.'
}
else {
    & (Join-Path $PSScriptRoot 'set-password.ps1')
}

# --- 5. Tailscale Serve -----------------------------------------------------------------------
Step 'Publishing to your tailnet (Tailscale Serve)'
& $tailscale serve --bg http://127.0.0.1:8787
if ($LASTEXITCODE -ne 0) {
    throw 'Tailscale Serve refused. In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS certificates, then run this again.'
}
& $tailscale serve --bg --tcp 5433 tcp://127.0.0.1:5433
if ($LASTEXITCODE -ne 0) { throw 'Tailscale Serve couldn''t publish the database port.' }
Write-Host "  https://$hostName/ and the database on ${address}:5433, for your tailnet only"

# --- 6. What the other machine needs ------------------------------------------------------------
Step 'For the other machine'
New-Item -ItemType Directory -Force $shareDir | Out-Null
$ubuntuEnv = Join-Path $shareDir 'ubuntu.env'
$lines = @(
    '# Argonaut on the second machine. Made by scripts\share-windows.ps1 on the main PC.',
    '# It holds keys and passwords: copy it privately, and keep it out of git (share\ is ignored).',
    "PRIMARY_HOST=$hostName",
    "PRIMARY_IP=$address",
    "REPLICATION_PASSWORD=$($settings['REPLICATION_PASSWORD'])",
    "POSTGRES_PASSWORD=$(if ($settings['POSTGRES_PASSWORD']) { $settings['POSTGRES_PASSWORD'] } else { 'argonaut' })",
    "LLM_BASE_URL=$($settings['LLM_BASE_URL'])",
    "LLM_API_KEY=$($settings['LLM_API_KEY'])",
    "LLM_MODEL=$($settings['LLM_MODEL'])"
)
[System.IO.File]::WriteAllLines($ubuntuEnv, [string[]]$lines, (New-Object System.Text.UTF8Encoding $false))
Write-Host "  Wrote $ubuntuEnv"
Write-Host ''
Write-Host 'On the Ubuntu machine: clone the repository, copy that file to linux/ubuntu.env in it, and run'
Write-Host '  ./linux/install.sh'
Write-Host "Or just open Argonaut there in a browser, and sign in: https://${hostName}/"
