# Boot task for the dedicated host.
# Starts web only when scm_dev already has business data. An empty data volume
# means the Docker disk was recreated; replaying migrations there would hide the loss.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scm-host-common.ps1')

$LogPath = Join-Path $script:ScmHostRoot 'logs\startup.log'
Set-Location -LiteralPath $script:ScmHostRoot

function Exit-Startup {
    param([int]$Code, [string]$Message)
    Write-ScmHostLog -Message $Message -LogPath $LogPath
    exit $Code
}

if (-not (Wait-ScmDocker -TimeoutSec 300)) {
    Exit-Startup -Code 1 -Message 'docker compose up failed (exit 1): Docker engine not ready'
}

$composeArgs = Get-ScmComposeArgs
Stop-ScmAppContainers -ComposeArgs $composeArgs | Out-Null

& docker @composeArgs up -d postgres
if ($LASTEXITCODE -ne 0) {
    Exit-Startup -Code 1 -Message 'docker compose up failed (exit 1): postgres did not start'
}
if (-not (Wait-ScmPostgres -ComposeArgs $composeArgs -TimeoutSec 180)) {
    Exit-Startup -Code 1 -Message 'docker compose up failed (exit 1): postgres not ready'
}

$state = Get-ScmDatabaseState -ComposeArgs $composeArgs
if ($state -ne 'ok') {
    Stop-ScmAppContainers -ComposeArgs $composeArgs | Out-Null
    Exit-Startup -Code 1 -Message "refusing to start web: scm_dev has no business tables (state=$state). Restore D:\backup\scm_dev_*.dump before compose up."
}

& docker @composeArgs up -d
if ($LASTEXITCODE -ne 0) {
    Exit-Startup -Code 1 -Message 'docker compose up failed (exit 1)'
}

$healthy = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    & curl.exe -sf --max-time 5 http://127.0.0.1:8081/api/health *> $null
    if ($LASTEXITCODE -eq 0) {
        $healthy = $true
        break
    }
    Start-Sleep -Seconds 5
}

if (-not $healthy) {
    Exit-Startup -Code 1 -Message 'docker compose up failed (exit 1): /api/health not ok'
}

Exit-Startup -Code 0 -Message 'health ok'
