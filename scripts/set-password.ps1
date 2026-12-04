<#
.SYNOPSIS
Sets (or changes) the password the browser version signs in with.

.DESCRIPTION
Run on the Windows PC, with Argonaut running. The password goes straight to the API on this PC
(localhost), which keeps only a scrypt hash of it. Setting a new one signs out every browser.
At least 12 characters; a few unrelated words make a good one.
#>
$ErrorActionPreference = 'Stop'

function Read-Secret([string]$prompt) {
    $secure = Read-Host $prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

$password = Read-Secret 'New password for the browser version'
if ($password.Length -lt 12) { throw 'Use at least 12 characters.' }
if ((Read-Secret 'The same again') -ne $password) { throw 'The two didn''t match; nothing was changed.' }

$body = @{ password = $password } | ConvertTo-Json -Compress
try {
    Invoke-RestMethod -Method Post -Uri 'http://localhost:8787/api/auth/password' -ContentType 'application/json' `
        -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
}
catch {
    throw "Argonaut didn't take it. Is it running? ($($_.Exception.Message))"
}
Write-Host 'Password set. Every browser that was signed in has been signed out.'
