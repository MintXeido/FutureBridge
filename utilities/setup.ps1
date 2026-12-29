<#
.SYNOPSIS
    FutureBridge Interactive Setup & Operations Wizard (Windows PowerShell 5.1+ & PowerShell 7+).

.DESCRIPTION
    Sets up, configures, manages, backs up, and updates the FutureBridge API stack on Windows.
    Provides full feature parity with utilities/setup.sh, including:
      1. Full First-Time Setup / Install (cryptographic .env generation + restrictive ACLs)
      2. Database Architecture Configuration (Communal vs Individual PEN/STEN)
      3. Stack Management (start/stop/restart/rebuild, --profile web, --profile db-console)
      4. Health & Status Check
      5. MariaDB Backup into backups/
      6. Safe Update FutureBridge API (GitHub releases, SHA-256 verification, backup, rollback)
      7. Admin & Maintenance Shortcuts (spi-cli.js, reset-admin-cli.js, panic-cli.js, logs)

.EXAMPLE
    .\utilities\setup.ps1
    .\utilities\setup.ps1 -Check
    .\utilities\setup.ps1 -DryRun -Action setup -DbMode individual -WithWeb
    .\utilities\setup.ps1 -DryRun -Action update -Tag v0.9.18
#>

[CmdletBinding()]
param(
    [switch]$Help,
    [switch]$Version,
    [switch]$Check,
    [switch]$DryRun,
    [ValidateSet('', 'menu', 'setup', 'db-mode', 'start', 'stop', 'restart', 'rebuild', 'health', 'backup', 'update', 'admin', 'logs')]
    [string]$Action = '',
    [ValidateSet('', 'communal', 'individual')]
    [string]$DbMode = '',
    [string]$Tag = '',
    [switch]$WithWeb,
    [switch]$WithDbConsole,
    [string]$AppDir = '',
    [string]$Repo = 'MintXeido/FutureBridge',
    [string]$HealthUrl = 'http://127.0.0.1:3000/health',
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptVersion = '1.0.0'

# Ensure TLS 1.2 for Windows PowerShell 5.1 when calling GitHub API
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Ignore on runtimes where SecurityProtocol is managed automatically
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($AppDir)) {
    if (-not [string]::IsNullOrWhiteSpace($env:FB_APP_DIR)) {
        $AppDir = $env:FB_APP_DIR
    } else {
        $AppDir = (Resolve-Path (Join-Path $ScriptDir '..')).Path
    }
}
if (-not [string]::IsNullOrWhiteSpace($env:FB_GITHUB_REPO) -and -not $PSBoundParameters.ContainsKey('Repo')) {
    $Repo = $env:FB_GITHUB_REPO
}
if (-not [string]::IsNullOrWhiteSpace($env:FB_HEALTH_URL) -and -not $PSBoundParameters.ContainsKey('HealthUrl')) {
    $HealthUrl = $env:FB_HEALTH_URL
}

$script:ProfileWeb = [bool]$WithWeb
$script:ProfileDbConsole = [bool]$WithDbConsole

# ---------------------------------------------------------------------------
# Output Helpers
# ---------------------------------------------------------------------------
function Write-Info {
    param([string]$Message)
    Write-Host "[fb-setup] $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "[fb-setup] $Message" -ForegroundColor Green
}

function Write-WarnMsg {
    param([string]$Message)
    Write-Host "[fb-setup] WARNING: $Message" -ForegroundColor Yellow
}

function Write-ErrMsg {
    param([string]$Message)
    Write-Host "[fb-setup] ERROR: $Message" -ForegroundColor Red
}

function Show-Usage {
    @"
FutureBridge Setup & Operations Wizard v$ScriptVersion (Windows PowerShell)

Usage:
  .\utilities\setup.ps1 [options]

Options:
  -Help                            Show this help message and exit
  -Version                         Show wizard version and exit
  -Check                           Check prerequisites and workspace configuration
  -DryRun                          Preview changes without modifying files or containers
  -Action <action>                 Run a specific action non-interactively:
                                     setup | db-mode | start | stop | restart |
                                     rebuild | health | backup | update | logs
  -DbMode <communal|individual>    Database architecture mode (for setup / db-mode)
  -Tag <release-tag>               GitHub release tag for update (e.g. v0.9.18)
  -WithWeb                         Enable optional PHP Web Dashboard (--profile web)
  -WithDbConsole                   Enable optional Adminer console (--profile db-console)
  -AppDir <path>                   Override FutureBridge root directory (env: FB_APP_DIR)
  -Repo <owner/repo>               GitHub repository (default: MintXeido/FutureBridge)
  -HealthUrl <url>                 Health endpoint URL (default: http://127.0.0.1:3000/health)
  -Force                           Permit overwriting existing .env after backup

Examples:
  .\utilities\setup.ps1
  .\utilities\setup.ps1 -Check
  .\utilities\setup.ps1 -DryRun -Action setup -DbMode individual -WithWeb
  .\utilities\setup.ps1 -DryRun -Action update -Tag v0.9.18
"@ | Write-Host
}

# ---------------------------------------------------------------------------
# Security, Filesystem & Utility Helpers
# ---------------------------------------------------------------------------
function Get-Timestamp {
    return (Get-Date).ToString('yyyyMMdd-HHmmss')
}

function New-CryptoSecretHex {
    param([int]$NumBytes = 32)
    $bytes = New-Object byte[] $NumBytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
}

function Set-RestrictiveFileAcl {
    param([string]$FilePath)
    if ($DryRun) {
        Write-Info "[dry-run] Would apply restrictive permissions on $FilePath"
        return
    }
    $onWindows = ($env:OS -eq 'Windows_NT')
    if ($onWindows -and (Get-Command icacls.exe -ErrorAction SilentlyContinue)) {
        $owner = $env:USERNAME
        if (-not [string]::IsNullOrWhiteSpace($env:USERDOMAIN)) {
            $owner = "$($env:USERDOMAIN)\$($env:USERNAME)"
        }
        & icacls.exe $FilePath /inheritance:r /grant:r "${owner}:(R,W)" | Out-Null
    }
}

function Test-ReleaseTag {
    param([string]$Candidate)
    return ($Candidate -match '^v?[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9._-]+)?$')
}

function Test-DbIdentifier {
    param([string]$Candidate)
    return ($Candidate -match '^[a-zA-Z0-9_]+$')
}

function Test-DockerCompose {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        return $false
    }
    try {
        $null = & docker compose version 2>$null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Read-PromptDefault {
    param(
        [string]$Prompt,
        [string]$DefaultValue = ''
    )
    if ([string]::IsNullOrEmpty($DefaultValue)) {
        $inputVal = Read-Host -Prompt $Prompt
    } else {
        $inputVal = Read-Host -Prompt "$Prompt [$DefaultValue]"
    }
    if ([string]::IsNullOrWhiteSpace($inputVal)) {
        return $DefaultValue
    }
    return $inputVal.Trim()
}

function Read-Confirm {
    param(
        [string]$Prompt,
        [bool]$DefaultYes = $false
    )
    $hint = if ($DefaultYes) { '[Y/n]' } else { '[y/N]' }
    $reply = Read-Host -Prompt "$Prompt $hint"
    if ([string]::IsNullOrWhiteSpace($reply)) {
        return $DefaultYes
    }
    return ($reply.Trim().ToLowerInvariant() -in @('y', 'yes'))
}

function Get-EnvValue {
    param(
        [string]$EnvFile,
        [string]$Key
    )
    if (-not (Test-Path -LiteralPath $EnvFile)) {
        return ''
    }
    $result = ''
    $lines = Get-Content -LiteralPath $EnvFile -ErrorAction SilentlyContinue
    foreach ($line in $lines) {
        if ($line -match "^\s*$([regex]::Escape($Key))=(.*)$") {
            $val = $Matches[1].Trim()
            if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
                $val = $val.Substring(1, $val.Length - 2)
            }
            $result = $val
        }
    }
    return $result
}

function Set-EnvKey {
    param(
        [string]$EnvFile,
        [string]$Key,
        [string]$Value
    )
    if ($DryRun) {
        Write-Info "[dry-run] Would set $Key in $EnvFile"
        return
    }
    $lines = @()
    if (Test-Path -LiteralPath $EnvFile) {
        $lines = @(Get-Content -LiteralPath $EnvFile)
    }
    $updated = $false
    $newLines = New-Object System.Collections.Generic.List[string]
    foreach ($line in $lines) {
        if ($line -match "^\s*$([regex]::Escape($Key))=") {
            $newLines.Add("$Key=$Value")
            $updated = $true
        } else {
            $newLines.Add($line)
        }
    }
    if (-not $updated) {
        $newLines.Add("$Key=$Value")
    }
    $tmpFile = "$EnvFile.tmp.$([guid]::NewGuid().ToString('N'))"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($tmpFile, $newLines, $utf8NoBom)
    Set-RestrictiveFileAcl -FilePath $tmpFile
    Move-Item -LiteralPath $tmpFile -Destination $EnvFile -Force
    Set-RestrictiveFileAcl -FilePath $EnvFile
}

function Backup-EnvFile {
    $envFile = Join-Path $AppDir '.env'
    if (-not (Test-Path -LiteralPath $envFile)) {
        return
    }
    $backupDir = Join-Path $AppDir 'backups'
    $backupPath = Join-Path $backupDir (".env.backup-$(Get-Timestamp)")
    if ($DryRun) {
        Write-Info "[dry-run] Would back up $envFile to $backupPath"
        return
    }
    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    Copy-Item -LiteralPath $envFile -Destination $backupPath -Force
    Set-RestrictiveFileAcl -FilePath $backupPath
    Write-Ok "Backed up existing .env to $backupPath"
}

function Get-ComposeProfileArgs {
    $argsList = New-Object System.Collections.Generic.List[string]
    $envFile = Join-Path $AppDir '.env'
    if ($script:ProfileWeb) {
        $argsList.Add('--profile')
        $argsList.Add('web')
    }
    $adminerEnabled = Get-EnvValue -EnvFile $envFile -Key 'FB_DB_ADMINER_ENABLED'
    if ($script:ProfileDbConsole -or $adminerEnabled -eq 'true') {
        $argsList.Add('--profile')
        $argsList.Add('db-console')
    }
    return @($argsList)
}

function Get-ComposeServices {
    $services = New-Object System.Collections.Generic.List[string]
    $services.Add('futurebridge-mariadb')
    $services.Add('futurebridge-api')
    if ($script:ProfileWeb) {
        $services.Add('futurebridge-web')
    }
    $envFile = Join-Path $AppDir '.env'
    $adminerEnabled = Get-EnvValue -EnvFile $envFile -Key 'FB_DB_ADMINER_ENABLED'
    if ($script:ProfileDbConsole -or $adminerEnabled -eq 'true') {
        $services.Add('futurebridge-adminer')
    }
    return @($services)
}

function Invoke-DockerCompose {
    param([string[]]$ComposeArgs)
    $profileArgs = Get-ComposeProfileArgs
    $allArgs = @('compose') + $profileArgs + $ComposeArgs
    if ($DryRun) {
        Write-Info "[dry-run] Would run in ${AppDir}: docker $($allArgs -join ' ')"
        return $true
    }
    Push-Location -LiteralPath $AppDir
    try {
        & docker @allArgs
        return ($LASTEXITCODE -eq 0)
    } finally {
        Pop-Location
    }
}

# ---------------------------------------------------------------------------
# 0. Prerequisite & Environment Check
# ---------------------------------------------------------------------------
function Invoke-PrerequisiteCheck {
    param([switch]$Strict)
    $missing = $false
    Write-Info "Checking prerequisites in $AppDir..."
    Write-Ok "PowerShell version: $($PSVersionTable.PSVersion)"

    $composePath = Join-Path $AppDir 'compose.yml'
    if (Test-Path -LiteralPath $composePath) {
        Write-Ok 'Found compose.yml'
    } else {
        Write-WarnMsg "compose.yml not found in $AppDir"
        $missing = $true
    }

    $apiPath = Join-Path $AppDir 'api'
    if (Test-Path -LiteralPath $apiPath) {
        Write-Ok 'Found api/ directory'
    } else {
        Write-WarnMsg "api/ directory not found in $AppDir"
        $missing = $true
    }

    if (Get-Command docker -ErrorAction SilentlyContinue) {
        $dockerVer = (& docker --version 2>$null | Select-Object -First 1)
        Write-Ok "docker: $dockerVer"
    } else {
        Write-WarnMsg 'docker not found in PATH (install Docker Desktop for Windows)'
        $missing = $true
    }

    if (Test-DockerCompose) {
        $composeVer = (& docker compose version 2>$null | Select-Object -First 1)
        Write-Ok "docker compose: $composeVer"
    } else {
        Write-WarnMsg 'docker compose v2 plugin not available'
        $missing = $true
    }

    $envFile = Join-Path $AppDir '.env'
    if (Test-Path -LiteralPath $envFile) {
        $mode = Get-EnvValue -EnvFile $envFile -Key 'FB_DB_MODE'
        if ([string]::IsNullOrWhiteSpace($mode)) { $mode = 'communal' }
        Write-Ok ".env present (FB_DB_MODE=$mode)"
    } else {
        Write-Info '.env not created yet (run Full First-Time Setup to generate one)'
    }

    if ($Strict -and $missing) {
        throw 'One or more required prerequisites are missing.'
    }
}

# ---------------------------------------------------------------------------
# 1. Full First-Time Setup / Install
# ---------------------------------------------------------------------------
function Invoke-FirstTimeSetup {
    Write-Info 'Starting FutureBridge First-Time Setup...'
    Invoke-PrerequisiteCheck

    $envFile = Join-Path $AppDir '.env'
    if (Test-Path -LiteralPath $envFile) {
        if ($DryRun) {
            Write-Info "[dry-run] Existing .env detected at $envFile; would prompt for confirmation and back up before overwriting."
        } elseif ($Force) {
            Backup-EnvFile
        } else {
            Write-WarnMsg "An existing .env file was found at $envFile."
            if (-not (Read-Confirm -Prompt 'Back up and overwrite existing .env with newly generated secrets?' -DefaultYes $false)) {
                Write-Info 'Keeping existing .env untouched.'
                return
            }
            Backup-EnvFile
        }
    }

    $selectedMode = if ([string]::IsNullOrWhiteSpace($DbMode)) { 'communal' } else { $DbMode }
    $dbName = 'futurebridge'
    $dbUser = 'futurebridge'
    $penName = ''
    $stenName = ''
    $mcApiKey = ''
    $xuidLookup = ''
    $wakeUrl = ''
    $wakeToken = ''
    $adminerEnabled = 'false'

    if ([string]::IsNullOrWhiteSpace($Action)) {
        Write-Host ''
        Write-Host 'Database Architecture:'
        Write-Host '  1) Communal   (default single MariaDB database)'
        Write-Host '  2) Individual (dual-DB isolation: PEN + STEN)'
        $archChoice = Read-PromptDefault -Prompt 'Select database architecture (1 or 2)' -DefaultValue '1'
        if ($archChoice -eq '2') {
            $selectedMode = 'individual'
            $penName = Read-PromptDefault -Prompt 'PEN database name' -DefaultValue 'futurebridge_pen'
            $stenName = Read-PromptDefault -Prompt 'STEN database name' -DefaultValue 'futurebridge_sten'
        } else {
            $selectedMode = 'communal'
            $dbName = Read-PromptDefault -Prompt 'MariaDB database name' -DefaultValue 'futurebridge'
        }

        $dbUser = Read-PromptDefault -Prompt 'MariaDB user' -DefaultValue 'futurebridge'

        if (Read-Confirm -Prompt 'Configure optional Minecraft XUID lookup API (FB_MC_API_KEY)?' -DefaultYes $false) {
            $mcApiKey = Read-PromptDefault -Prompt 'FB_MC_API_KEY (leave blank to skip)' -DefaultValue ''
            if (-not [string]::IsNullOrWhiteSpace($mcApiKey)) {
                $xuidLookup = 'true'
            }
        }

        if (Read-Confirm -Prompt 'Configure optional Server Wake Webhook (FB_SERVER_WAKE_WEBHOOK_URL)?' -DefaultYes $false) {
            $wakeUrl = Read-PromptDefault -Prompt 'FB_SERVER_WAKE_WEBHOOK_URL' -DefaultValue ''
            if (-not [string]::IsNullOrWhiteSpace($wakeUrl)) {
                $wakeToken = Read-PromptDefault -Prompt 'FB_SERVER_WAKE_WEBHOOK_TOKEN (optional)' -DefaultValue ''
            }
        }

        if (Read-Confirm -Prompt 'Enable optional PHP Web Dashboard (--profile web)?' -DefaultYes $false) {
            $script:ProfileWeb = $true
        }
        if (Read-Confirm -Prompt 'Enable optional Adminer DB Console (--profile db-console)?' -DefaultYes $false) {
            $script:ProfileDbConsole = $true
            $adminerEnabled = 'true'
        }
    } else {
        if ($selectedMode -eq 'individual') {
            $penName = 'futurebridge_pen'
            $stenName = 'futurebridge_sten'
        }
        if ($script:ProfileDbConsole) {
            $adminerEnabled = 'true'
        }
    }

    if (-not (Test-DbIdentifier $dbName) -or -not (Test-DbIdentifier $dbUser)) {
        throw 'Database name and user must be alphanumeric/underscore only.'
    }
    if ($selectedMode -eq 'individual') {
        if (-not (Test-DbIdentifier $penName) -or -not (Test-DbIdentifier $stenName)) {
            throw 'PEN and STEN database names must be alphanumeric/underscore only.'
        }
    }

    if ($DryRun) {
        Write-Info "[dry-run] Would generate cryptographically random secrets and write $envFile with restrictive ACLs:"
        Write-Info "[dry-run]   FB_DB_MODE=$selectedMode, MARIADB_DATABASE=$dbName, DB_PEN_NAME=$penName, DB_STEN_NAME=$stenName"
        Write-Info '[dry-run]   Secrets: MARIADB_PASSWORD, MARIADB_ROOT_PASSWORD, IDENTITY_BRIDGE_TOKEN, FB_USERNAME_HASH_KEY, FB_XUID_HASH_KEY, STEN_ADMIN_TOKEN, SPI_ENROLLMENT_TOKEN'
        Write-Info "[dry-run]   FB_DB_ADMINER_ENABLED=$adminerEnabled, ProfileWeb=$($script:ProfileWeb), ProfileDbConsole=$($script:ProfileDbConsole)"
        return
    }

    Write-Info 'Generating cryptographically random secrets...'
    $mariadbPw = New-CryptoSecretHex -NumBytes 24
    $mariadbRootPw = New-CryptoSecretHex -NumBytes 24
    $identityToken = New-CryptoSecretHex -NumBytes 32
    $usernameHashKey = New-CryptoSecretHex -NumBytes 32
    $xuidHashKey = New-CryptoSecretHex -NumBytes 32
    $stenAdminToken = New-CryptoSecretHex -NumBytes 32
    $spiToken = New-CryptoSecretHex -NumBytes 24

    $generatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $envLines = @(
        '# FutureBridge Environment Configuration',
        "# Generated by utilities/setup.ps1 on $generatedAt",
        '# NEVER commit this file to version control.',
        '',
        '# MariaDB Core',
        "MARIADB_DATABASE=$dbName",
        "MARIADB_USER=$dbUser",
        "MARIADB_PASSWORD=$mariadbPw",
        "MARIADB_ROOT_PASSWORD=$mariadbRootPw",
        '',
        '# Database Architecture (communal | individual)',
        "FB_DB_MODE=$selectedMode",
        "DB_PEN_NAME=$penName",
        "DB_STEN_NAME=$stenName",
        '',
        '# Identity & Security Tokens (cryptographically generated)',
        "IDENTITY_BRIDGE_TOKEN=$identityToken",
        "FB_USERNAME_HASH_KEY=$usernameHashKey",
        'FB_USERNAME_HASH_KEY_VERSION=v1',
        "FB_XUID_HASH_KEY=$xuidHashKey",
        'FB_XUID_HASH_KEY_VERSION=v1',
        "STEN_ADMIN_TOKEN=$stenAdminToken",
        "SPI_ENROLLMENT_TOKEN=$spiToken",
        '',
        '# Optional XUID Lookup',
        "FB_MC_API_KEY=$mcApiKey",
        "FB_XUID_LOOKUP_ENABLED=$xuidLookup",
        'FB_MC_API_TIMEOUT_MS=3000',
        '',
        '# Admin & Optional Services',
        'FB_API_ADMIN_USER=admin',
        'FB_API_ADMIN_PASSWORD=',
        "FB_DB_ADMINER_ENABLED=$adminerEnabled",
        '',
        '# Optional Server Wake Webhook',
        "FB_SERVER_WAKE_WEBHOOK_URL=$wakeUrl",
        "FB_SERVER_WAKE_WEBHOOK_TOKEN=$wakeToken"
    )

    $tmpEnv = "$envFile.tmp.$([guid]::NewGuid().ToString('N'))"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($tmpEnv, $envLines, $utf8NoBom)
    Set-RestrictiveFileAcl -FilePath $tmpEnv
    Move-Item -LiteralPath $tmpEnv -Destination $envFile -Force
    Set-RestrictiveFileAcl -FilePath $envFile
    Write-Ok "Created $envFile with restrictive permissions. Secrets were not echoed to terminal logs."

    if ([string]::IsNullOrWhiteSpace($Action)) {
        if (Read-Confirm -Prompt 'Build and start FutureBridge containers now?' -DefaultYes $true) {
            Invoke-StackManagement -SubAction 'rebuild'
            Invoke-HealthCheck
        }
    }
}

# ---------------------------------------------------------------------------
# 2. Database Architecture Configuration (Communal vs Individual)
# ---------------------------------------------------------------------------
function Invoke-DbArchitectureConfig {
    $envFile = Join-Path $AppDir '.env'
    if (-not (Test-Path -LiteralPath $envFile) -and -not $DryRun) {
        throw ".env not found at $envFile. Run First-Time Setup first."
    }

    $currentMode = Get-EnvValue -EnvFile $envFile -Key 'FB_DB_MODE'
    if ([string]::IsNullOrWhiteSpace($currentMode)) { $currentMode = 'communal' }
    Write-Info "Current FB_DB_MODE: $currentMode"

    $newMode = $DbMode
    $penName = 'futurebridge_pen'
    $stenName = 'futurebridge_sten'

    if ([string]::IsNullOrWhiteSpace($newMode)) {
        Write-Host 'Choose FutureBridge Database Architecture:'
        Write-Host '  1) Communal   (single database containing PEN + STEN tables)'
        Write-Host '  2) Individual (dual-DB isolation: futurebridge_pen + futurebridge_sten)'
        $choice = Read-PromptDefault -Prompt 'Selection (1 or 2)' -DefaultValue '1'
        if ($choice -eq '2') {
            $newMode = 'individual'
            $penName = Read-PromptDefault -Prompt 'DB_PEN_NAME' -DefaultValue 'futurebridge_pen'
            $stenName = Read-PromptDefault -Prompt 'DB_STEN_NAME' -DefaultValue 'futurebridge_sten'
        } else {
            $newMode = 'communal'
            $penName = ''
            $stenName = ''
        }
    } elseif ($newMode -eq 'communal') {
        $penName = ''
        $stenName = ''
    }

    if ($newMode -eq 'individual') {
        if (-not (Test-DbIdentifier $penName) -or -not (Test-DbIdentifier $stenName)) {
            throw 'PEN and STEN database names must be alphanumeric/underscore only.'
        }
    }

    Backup-EnvFile
    Set-EnvKey -EnvFile $envFile -Key 'FB_DB_MODE' -Value $newMode
    Set-EnvKey -EnvFile $envFile -Key 'DB_PEN_NAME' -Value $penName
    Set-EnvKey -EnvFile $envFile -Key 'DB_STEN_NAME' -Value $stenName

    Write-Ok "Database architecture updated to '$newMode'."
    Write-WarnMsg 'If /setup was already completed, unlock architecture via reset-admin-cli.js --unlock-architecture before switching modes.'
}

# ---------------------------------------------------------------------------
# 3. Stack Management (Start / Stop / Restart / Rebuild + Profiles)
# ---------------------------------------------------------------------------
function Invoke-StackManagement {
    param([string]$SubAction = '')

    $envFile = Join-Path $AppDir '.env'
    if ([string]::IsNullOrWhiteSpace($SubAction)) {
        $webState = if ($script:ProfileWeb) { 'ON' } else { 'OFF' }
        $dbState = if ($script:ProfileDbConsole) { 'ON' } else { 'OFF' }
        Write-Host ''
        Write-Host 'Stack Management:'
        Write-Host '  1) Start stack'
        Write-Host '  2) Stop stack'
        Write-Host '  3) Restart stack'
        Write-Host '  4) Rebuild & start stack (--build)'
        Write-Host "  5) Toggle --profile web (current: $webState)"
        Write-Host "  6) Toggle --profile db-console / Adminer (current: $dbState)"
        Write-Host '  0) Back'
        $choice = Read-PromptDefault -Prompt 'Select action' -DefaultValue '1'
        switch ($choice) {
            '1' { $SubAction = 'start' }
            '2' { $SubAction = 'stop' }
            '3' { $SubAction = 'restart' }
            '4' { $SubAction = 'rebuild' }
            '5' {
                $script:ProfileWeb = -not $script:ProfileWeb
                $state = if ($script:ProfileWeb) { 'ENABLED' } else { 'DISABLED' }
                Write-Ok "PHP Web Dashboard profile is now $state."
                return
            }
            '6' {
                $script:ProfileDbConsole = -not $script:ProfileDbConsole
                if ($script:ProfileDbConsole) {
                    Set-EnvKey -EnvFile $envFile -Key 'FB_DB_ADMINER_ENABLED' -Value 'true'
                    Write-Ok 'Adminer DB Console profile ENABLED (FB_DB_ADMINER_ENABLED=true).'
                } else {
                    Set-EnvKey -EnvFile $envFile -Key 'FB_DB_ADMINER_ENABLED' -Value 'false'
                    Write-Ok 'Adminer DB Console profile DISABLED (FB_DB_ADMINER_ENABLED=false).'
                }
                return
            }
            '0' { return }
            default { throw "Unknown choice: $choice" }
        }
    }

    if ($script:ProfileDbConsole -and (Test-Path -LiteralPath $envFile)) {
        Set-EnvKey -EnvFile $envFile -Key 'FB_DB_ADMINER_ENABLED' -Value 'true'
    }

    $services = Get-ComposeServices
    $ok = $false
    switch ($SubAction) {
        'start' {
            Write-Info "Starting FutureBridge services: $($services -join ', ')..."
            $ok = Invoke-DockerCompose -ComposeArgs (@('up', '-d') + $services)
        }
        'stop' {
            Write-Info 'Stopping FutureBridge services...'
            $ok = Invoke-DockerCompose -ComposeArgs (@('stop') + $services)
        }
        'restart' {
            Write-Info "Restarting FutureBridge services: $($services -join ', ')..."
            $ok = Invoke-DockerCompose -ComposeArgs (@('restart') + $services)
        }
        'rebuild' {
            Write-Info "Rebuilding and starting FutureBridge services: $($services -join ', ')..."
            $ok = Invoke-DockerCompose -ComposeArgs (@('up', '-d', '--build') + $services)
        }
        default {
            throw "Unknown stack action: $SubAction"
        }
    }

    if (-not $ok) {
        throw "Docker Compose failed during '$SubAction'."
    }
    Write-Ok "Stack action '$SubAction' completed."
}

# ---------------------------------------------------------------------------
# 4. Health & Status Check
# ---------------------------------------------------------------------------
function Invoke-HealthCheck {
    Write-Info 'Checking container status...'
    if ($DryRun) {
        Write-Info "[dry-run] Would run 'docker compose ps' and poll $HealthUrl."
        return
    }

    if ((Test-DockerCompose) -and (Test-Path -LiteralPath (Join-Path $AppDir 'compose.yml'))) {
        $null = Invoke-DockerCompose -ComposeArgs @('ps')
    } else {
        Write-WarnMsg 'Docker Compose not available or compose.yml missing.'
    }

    Write-Info "Polling $HealthUrl..."
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try {
            $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 5
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                Write-Ok "API healthy at ${HealthUrl}: $($resp.Content)"
                return
            }
        } catch {
            # Retry until attempts exhausted
        }
        Start-Sleep -Seconds 2
    }

    throw "Health check failed for $HealthUrl."
}

# ---------------------------------------------------------------------------
# 5. Backup MariaDB
# ---------------------------------------------------------------------------
function Invoke-DatabaseBackup {
    param([string]$Label = 'manual')

    $backupDir = Join-Path $AppDir 'backups'
    $stamp = Get-Timestamp
    $envFile = Join-Path $AppDir '.env'
    $dbModeVal = Get-EnvValue -EnvFile $envFile -Key 'FB_DB_MODE'
    if ([string]::IsNullOrWhiteSpace($dbModeVal)) { $dbModeVal = 'communal' }
    $penDb = Get-EnvValue -EnvFile $envFile -Key 'DB_PEN_NAME'
    $stenDb = Get-EnvValue -EnvFile $envFile -Key 'DB_STEN_NAME'
    $backupFile = Join-Path $backupDir "$Label-$stamp.sql"

    if ($DryRun) {
        Write-Info "[dry-run] Would dump MariaDB (mode=$dbModeVal) to $backupFile."
        return $backupFile
    }

    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    Write-Info "Backing up MariaDB to $backupFile..."

    if ($dbModeVal -eq 'individual' -and -not [string]::IsNullOrWhiteSpace($penDb) -and -not [string]::IsNullOrWhiteSpace($stenDb)) {
        $dumpOutput = & docker exec -e "FB_PEN_DB=$penDb" -e "FB_STEN_DB=$stenDb" futurebridge-mariadb sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --databases "$FB_PEN_DB" "$FB_STEN_DB"'
    } else {
        $dumpOutput = & docker exec futurebridge-mariadb sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"'
    }
    if ($LASTEXITCODE -ne 0) {
        throw 'mariadb-dump failed inside futurebridge-mariadb container.'
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($backupFile, @($dumpOutput), $utf8NoBom)
    Set-RestrictiveFileAcl -FilePath $backupFile
    $sizeKb = [math]::Round(((Get-Item -LiteralPath $backupFile).Length / 1KB), 1)
    Write-Ok "MariaDB backup saved to $backupFile (${sizeKb} KB)."
    return $backupFile
}

# ---------------------------------------------------------------------------
# 6. Safe Update FutureBridge API (GitHub Releases + SHA-256 + Auto-Rollback)
# ---------------------------------------------------------------------------
function Invoke-ApiUpdate {
    $targetTag = $Tag
    if ([string]::IsNullOrWhiteSpace($targetTag) -and [string]::IsNullOrWhiteSpace($Action)) {
        $targetTag = Read-PromptDefault -Prompt 'Release tag to install (leave blank for latest)' -DefaultValue ''
    }

    if (-not [string]::IsNullOrWhiteSpace($targetTag) -and -not (Test-ReleaseTag $targetTag)) {
        throw "Invalid release tag format: $targetTag"
    }

    if ($DryRun) {
        $desc = if ([string]::IsNullOrWhiteSpace($targetTag)) { 'latest' } else { $targetTag }
        Write-Info "[dry-run] Would query GitHub release '$desc' for $Repo, validate tag, download FutureBridge-API-*.zip, verify SHA-256 (checksums.txt/SHA256SUMS via Get-FileHash), back up MariaDB + previous api/, preserve .env and api/api.properties, extract via Expand-Archive, rebuild containers, poll $HealthUrl, and auto-rollback on failure."
        return
    }

    if (-not (Test-DockerCompose)) {
        throw 'Docker Compose v2 is required to perform an API update.'
    }

    $metaUrl = if (-not [string]::IsNullOrWhiteSpace($targetTag)) {
        "https://api.github.com/repos/$Repo/releases/tags/$targetTag"
    } else {
        "https://api.github.com/repos/$Repo/releases/latest"
    }

    Write-Info "Fetching GitHub release metadata from $metaUrl..."
    $headers = @{
        'Accept'     = 'application/vnd.github+json'
        'User-Agent' = "FutureBridge-Setup/$ScriptVersion"
    }
    $release = Invoke-RestMethod -Uri $metaUrl -Headers $headers -TimeoutSec 30

    if ([string]::IsNullOrWhiteSpace($targetTag)) {
        $targetTag = [string]$release.tag_name
    }
    if (-not (Test-ReleaseTag $targetTag)) {
        throw "Resolved release tag has invalid format: $targetTag"
    }

    $assets = @($release.assets)
    $apiAsset = $assets | Where-Object { $_.name -match 'FutureBridge-API-.*\.zip$' } | Select-Object -First 1
    $chkAsset = $assets | Where-Object { $_.name -match '^(checksums\.txt|SHA256SUMS(\.txt)?)$' } | Select-Object -First 1

    if ($null -eq $apiAsset) {
        throw "Release $targetTag does not include a FutureBridge-API-*.zip asset."
    }

    $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("fb-update-$([guid]::NewGuid().ToString('N'))")
    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

    try {
        $zipPath = Join-Path $tmpDir $apiAsset.name
        Write-Info "Downloading $($apiAsset.name) ($targetTag)..."
        Invoke-WebRequest -Uri $apiAsset.browser_download_url -OutFile $zipPath -UseBasicParsing -Headers $headers

        if ($null -ne $chkAsset) {
            Write-Info "Verifying SHA-256 checksum from $($chkAsset.name)..."
            $chkPath = Join-Path $tmpDir $chkAsset.name
            Invoke-WebRequest -Uri $chkAsset.browser_download_url -OutFile $chkPath -UseBasicParsing -Headers $headers
            $expected = ''
            foreach ($line in (Get-Content -LiteralPath $chkPath)) {
                if ($line -match "^\s*([a-fA-F0-9]{64})\s+\*?$([regex]::Escape($apiAsset.name))\s*$") {
                    $expected = $Matches[1].ToLowerInvariant()
                    break
                }
            }
            if ([string]::IsNullOrWhiteSpace($expected)) {
                throw "$($chkAsset.name) was published, but no entry matched $($apiAsset.name). Aborting."
            }
            $actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                throw "SHA-256 mismatch! expected=$expected actual=$actual. Aborting."
            }
            Write-Ok 'SHA-256 verified OK.'
        } else {
            Write-WarnMsg "No checksums.txt or SHA256SUMS attached to release $targetTag; proceeding without checksum check."
        }

        # Back up MariaDB before touching containers
        $null = Invoke-DatabaseBackup -Label "pre-update-$targetTag"

        $stamp = Get-Timestamp
        $backupDir = Join-Path $AppDir 'backups'
        New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

        $stageDir = Join-Path $tmpDir 'stage'
        New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
        Expand-Archive -LiteralPath $zipPath -DestinationPath $stageDir -Force

        $apiDir = Join-Path $AppDir 'api'
        $prevApiDir = Join-Path $backupDir "api-prev-$stamp"
        Write-Info "Backing up previous api/ to $prevApiDir..."
        Copy-Item -LiteralPath $apiDir -Destination $prevApiDir -Recurse -Force

        $apiPropsSrc = Join-Path $apiDir 'api.properties'
        $apiPropsKeep = Join-Path $tmpDir 'api.properties.keep'
        if (Test-Path -LiteralPath $apiPropsSrc) {
            Copy-Item -LiteralPath $apiPropsSrc -Destination $apiPropsKeep -Force
        }

        $rollback = {
            Write-ErrMsg "ROLLBACK: Restoring previous api/ directory from $prevApiDir..."
            if (Test-Path -LiteralPath $apiDir) {
                Remove-Item -LiteralPath $apiDir -Recurse -Force
            }
            Move-Item -LiteralPath $prevApiDir -Destination $apiDir -Force
            $null = Invoke-DockerCompose -ComposeArgs @('up', '-d', '--build', 'futurebridge-api')
            Write-ErrMsg 'ROLLBACK complete. Inspect logs with: docker logs futurebridge-api --tail 50'
        }

        try {
            Write-Info 'Installing new API files (preserving .env and api/api.properties)...'
            $sourceRoot = $stageDir
            if (-not (Test-Path -LiteralPath (Join-Path $stageDir 'package.json'))) {
                $firstDir = Get-ChildItem -LiteralPath $stageDir -Directory | Select-Object -First 1
                if ($null -eq $firstDir) {
                    throw 'Extracted release archive did not contain package.json or a top-level folder.'
                }
                $sourceRoot = $firstDir.FullName
            }

            Copy-Item -Path (Join-Path $sourceRoot '*') -Destination $apiDir -Recurse -Force

            if (Test-Path -LiteralPath $apiPropsKeep) {
                Copy-Item -LiteralPath $apiPropsKeep -Destination $apiPropsSrc -Force
            }

            Write-Info 'Rebuilding futurebridge-api container...'
            $targets = @('futurebridge-api')
            if ($script:ProfileWeb) {
                $targets += 'futurebridge-web'
            }
            $rebuilt = Invoke-DockerCompose -ComposeArgs (@('up', '-d', '--build') + $targets)
            if (-not $rebuilt) {
                throw 'Docker Compose rebuild failed.'
            }

            Write-Info "Waiting for $HealthUrl (up to 30s)..."
            $healthy = $false
            for ($i = 1; $i -le 15; $i++) {
                try {
                    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 3
                    if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                        $healthy = $true
                        break
                    }
                } catch {
                    # Continue polling
                }
                Start-Sleep -Seconds 2
            }

            if (-not $healthy) {
                throw 'Health check did not pass within 30 seconds.'
            }

            Write-Ok "SUCCESS: FutureBridge API updated to $targetTag and healthy!"
            if (Test-Path -LiteralPath $prevApiDir) {
                Remove-Item -LiteralPath $prevApiDir -Recurse -Force
            }
        } catch {
            & $rollback
            throw
        }
    } finally {
        if (Test-Path -LiteralPath $tmpDir) {
            Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

# ---------------------------------------------------------------------------
# 7. Admin / Maintenance Shortcuts & Logs
# ---------------------------------------------------------------------------
function Invoke-Logs {
    param([string]$Service = 'futurebridge-api')
    if ($DryRun) {
        Write-Info "[dry-run] Would stream logs for $Service via docker compose logs --tail 100 -f $Service"
        return
    }
    $null = Invoke-DockerCompose -ComposeArgs @('logs', '--tail', '100', '-f', $Service)
}

function Invoke-AdminShortcuts {
    Write-Host ''
    Write-Host 'Admin & Maintenance Shortcuts:'
    Write-Host '  1) SPI CLI: list pending S-to-A requests (spi-cli.js list)'
    Write-Host '  2) SPI CLI: approve request (spi-cli.js approve <id>)'
    Write-Host '  3) SPI CLI: decline request (spi-cli.js decline <id>)'
    Write-Host '  4) Reset Admin CLI: clear admin credentials (reset-admin-cli.js --clear)'
    Write-Host '  5) Reset Admin CLI: unlock DB architecture (reset-admin-cli.js --unlock-architecture)'
    Write-Host '  6) Panic CLI: show status (panic-cli.js status)'
    Write-Host '  7) Panic CLI: toggle panic or lockdown mode'
    Write-Host '  8) View API container logs'
    Write-Host '  0) Back'

    $choice = Read-PromptDefault -Prompt 'Select shortcut' -DefaultValue '0'
    switch ($choice) {
        '1' {
            if ($DryRun) {
                Write-Info '[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js list'
            } else {
                & docker exec -it futurebridge-api node api/src/spi-cli.js list
            }
        }
        '2' {
            $reqId = Read-PromptDefault -Prompt 'SPI Request ID to approve' -DefaultValue ''
            if ([string]::IsNullOrWhiteSpace($reqId)) { throw 'Request ID is required.' }
            if ($DryRun) {
                Write-Info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js approve $reqId"
            } else {
                & docker exec -it futurebridge-api node api/src/spi-cli.js approve $reqId
            }
        }
        '3' {
            $reqId = Read-PromptDefault -Prompt 'SPI Request ID to decline' -DefaultValue ''
            if ([string]::IsNullOrWhiteSpace($reqId)) { throw 'Request ID is required.' }
            if ($DryRun) {
                Write-Info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js decline $reqId"
            } else {
                & docker exec -it futurebridge-api node api/src/spi-cli.js decline $reqId
            }
        }
        '4' {
            if (Read-Confirm -Prompt 'Clear API admin credentials and active sessions?' -DefaultYes $false) {
                if ($DryRun) {
                    Write-Info '[dry-run] Would run: docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear'
                } else {
                    & docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear
                }
            }
        }
        '5' {
            if (Read-Confirm -Prompt 'Clear admin credentials AND unlock DB architecture?' -DefaultYes $false) {
                if ($DryRun) {
                    Write-Info '[dry-run] Would run: docker exec -it futurebridge-api node api/src/reset-admin-cli.js --unlock-architecture'
                } else {
                    & docker exec -it futurebridge-api node api/src/reset-admin-cli.js --unlock-architecture
                }
            }
        }
        '6' {
            if ($DryRun) {
                Write-Info '[dry-run] Would run: docker exec -it futurebridge-api node api/src/panic-cli.js status'
            } else {
                & docker exec -it futurebridge-api node api/src/panic-cli.js status
            }
        }
        '7' {
            $pMode = Read-PromptDefault -Prompt 'Mode (panic or lockdown)' -DefaultValue 'panic'
            $pState = Read-PromptDefault -Prompt 'State (on or off)' -DefaultValue 'off'
            if (($pMode -notin @('panic', 'lockdown')) -or ($pState -notin @('on', 'off'))) {
                throw 'Invalid panic-cli arguments. Expected (panic|lockdown) (on|off).'
            }
            if ($DryRun) {
                Write-Info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/panic-cli.js $pMode $pState"
            } else {
                & docker exec -it futurebridge-api node api/src/panic-cli.js $pMode $pState
            }
        }
        '8' {
            Invoke-Logs -Service 'futurebridge-api'
        }
        '0' { return }
        default { throw "Unknown option: $choice" }
    }
}

# ---------------------------------------------------------------------------
# Interactive Main Menu
# ---------------------------------------------------------------------------
function Show-MainMenu {
    while ($true) {
        $webState = if ($script:ProfileWeb) { 'ON' } else { 'OFF' }
        $dbState = if ($script:ProfileDbConsole) { 'ON' } else { 'OFF' }
        Write-Host ''
        Write-Host '======================================================' -ForegroundColor White
        Write-Host "  FutureBridge Setup & Operations Wizard (v$ScriptVersion)" -ForegroundColor White
        Write-Host '======================================================' -ForegroundColor White
        Write-Host "  Project Dir: $AppDir"
        Write-Host "  Profiles:    web=$webState, db-console=$dbState"
        if ($DryRun) {
            Write-Host '  Mode:        DRY-RUN (no changes will be applied)' -ForegroundColor Yellow
        }
        Write-Host ''
        Write-Host '  1) Full First-Time Setup / Install'
        Write-Host '  2) Database Architecture Configuration (Communal / Individual)'
        Write-Host '  3) Stack Management (Start / Stop / Restart / Rebuild / Profiles)'
        Write-Host '  4) Health & Status Check'
        Write-Host '  5) Backup MariaDB'
        Write-Host '  6) Update FutureBridge API (GitHub Release)'
        Write-Host '  7) Admin & Maintenance Shortcuts (SPI / Reset Admin / Panic / Logs)'
        Write-Host '  8) Check Prerequisites'
        Write-Host '  0) Exit'
        Write-Host ''

        $selection = Read-PromptDefault -Prompt 'Choose an option' -DefaultValue '0'
        try {
            switch ($selection) {
                '1' { Invoke-FirstTimeSetup }
                '2' { Invoke-DbArchitectureConfig }
                '3' { Invoke-StackManagement }
                '4' { Invoke-HealthCheck }
                '5' { $null = Invoke-DatabaseBackup -Label 'manual' }
                '6' { Invoke-ApiUpdate }
                '7' { Invoke-AdminShortcuts }
                '8' { Invoke-PrerequisiteCheck }
                { $_ -in @('0', 'q', 'Q', 'exit') } {
                    Write-Info 'Goodbye.'
                    return
                }
                default {
                    Write-WarnMsg "Invalid selection: $selection"
                }
            }
        } catch {
            Write-ErrMsg $_.Exception.Message
        }
    }
}

# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------
if ($Help) {
    Show-Usage
    exit 0
}

if ($Version) {
    Write-Host "FutureBridge setup.ps1 v$ScriptVersion"
    exit 0
}

if ($Check) {
    Invoke-PrerequisiteCheck
    exit 0
}

if (-not [string]::IsNullOrWhiteSpace($Action) -and $Action -ne 'menu') {
    switch ($Action) {
        'setup'   { Invoke-FirstTimeSetup }
        'db-mode' { Invoke-DbArchitectureConfig }
        'start'   { Invoke-StackManagement -SubAction 'start' }
        'stop'    { Invoke-StackManagement -SubAction 'stop' }
        'restart' { Invoke-StackManagement -SubAction 'restart' }
        'rebuild' { Invoke-StackManagement -SubAction 'rebuild' }
        'health'  { Invoke-HealthCheck }
        'backup'  { $null = Invoke-DatabaseBackup -Label 'manual' }
        'update'  { Invoke-ApiUpdate }
        'admin'   { Invoke-AdminShortcuts }
        'logs'    { Invoke-Logs -Service 'futurebridge-api' }
        default   { throw "Unsupported -Action '$Action'. Use -Help for valid actions." }
    }
    exit 0
}

Show-MainMenu
