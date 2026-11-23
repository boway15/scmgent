# Shared helpers for the dedicated-host startup, backup, and restore scripts.
# Dot-source only. Scheduled tasks call the entry scripts, not this file.

$ErrorActionPreference = 'Stop'

$script:ScmHostRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

function Write-ScmHostLog {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [Parameter(Mandatory = $true)][string]$LogPath
    )
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    $directory = Split-Path -Parent $LogPath
    if ($directory) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    Write-Host $line
}

function Get-ScmComposeArgs {
    $composeFile = Join-Path $script:ScmHostRoot 'docker-compose.yml'
    $composeArgs = @('compose', '-p', 'scm-agent', '-f', $composeFile)
    $publicFile = Join-Path $script:ScmHostRoot 'docker-compose.public.yml'
    if (Test-Path -LiteralPath $publicFile) {
        $composeArgs += @('-f', $publicFile)
    }
    return ,$composeArgs
}

function Wait-ScmDocker {
    param([int]$TimeoutSec = 300)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    do {
        & docker info *> $null
        if ($LASTEXITCODE -eq 0) { return $true }
        Start-Sleep -Seconds 5
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Wait-ScmPostgres {
    param(
        [Parameter(Mandatory = $true)][string[]]$ComposeArgs,
        [int]$TimeoutSec = 180
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    do {
        & docker @ComposeArgs exec -T postgres pg_isready -U scm -d scm_dev *> $null
        if ($LASTEXITCODE -eq 0) { return $true }
        Start-Sleep -Seconds 3
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Get-ScmDatabaseState {
    param([Parameter(Mandatory = $true)][string[]]$ComposeArgs)
    $sql = "SELECT CASE WHEN to_regclass('public.skus') IS NOT NULL AND to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AND (SELECT count(*) FROM drizzle.__drizzle_migrations) > 0 THEN 'ok' ELSE 'empty' END;"
    $output = & docker @ComposeArgs exec -T postgres psql -U scm -d scm_dev -v ON_ERROR_STOP=1 -tAc $sql 2>&1
    if ($LASTEXITCODE -ne 0) { return 'error' }
    $state = (($output | Out-String).Trim())
    if ($state -eq 'ok' -or $state -eq 'empty') { return $state }
    return 'error'
}

function Stop-ScmAppContainers {
    param([Parameter(Mandatory = $true)][string[]]$ComposeArgs)
    & docker @ComposeArgs stop web cron
    return $LASTEXITCODE
}
