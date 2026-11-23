# Restore a pg_dump -Fc backup into the running scm-agent Postgres.
# Stops web and cron first. Does not start them again; run scm-agent-startup.ps1 after checking row counts.
# Example:
#   .\Restore-ScmDump.ps1 -DumpPath D:\backup\scm_dev_20261117_1129.dump -ListOnly
#   .\Restore-ScmDump.ps1 -DumpPath D:\backup\scm_dev_20261117_1129.dump -ConfirmRestore

param(
    [Parameter(Mandatory = $true)][string]$DumpPath,
    [switch]$ListOnly,
    [switch]$ConfirmRestore
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scm-host-common.ps1')

$LogPath = Join-Path $script:ScmHostRoot 'logs\restore.log'
Set-Location -LiteralPath $script:ScmHostRoot

function Exit-Restore {
    param([int]$Code, [string]$Message)
    Write-ScmHostLog -Message $Message -LogPath $LogPath
    if ($Code -ne 0) { Write-Error $Message }
    exit $Code
}

if (-not (Test-Path -LiteralPath $DumpPath)) {
    Exit-Restore -Code 1 -Message "dump not found: $DumpPath"
}
$dumpItem = Get-Item -LiteralPath $DumpPath
if ($dumpItem.Length -lt 100MB) {
    Exit-Restore -Code 1 -Message "dump is only $($dumpItem.Length) bytes: $($dumpItem.FullName)"
}

$backupDir = $dumpItem.DirectoryName
$toc = & docker run --rm -v "${backupDir}:/backup:ro" postgres:16-alpine pg_restore -l "/backup/$($dumpItem.Name)"
if ($LASTEXITCODE -ne 0) {
    Exit-Restore -Code 1 -Message "pg_restore -l failed for $($dumpItem.FullName)"
}
$tocText = $toc | Out-String
Write-ScmHostLog -Message "pg_restore -l entries=$((($tocText -split "`n") | Where-Object { $_ -match '^\d' }).Count) size=$($dumpItem.Length) file=$($dumpItem.FullName)" -LogPath $LogPath
if ($tocText -notmatch 'TABLE DATA public skus') {
    Exit-Restore -Code 1 -Message 'TOC has no TABLE DATA public skus; refusing restore'
}
$toc | Select-Object -First 40 | ForEach-Object { Write-Host $_ }

if ($ListOnly) {
    Exit-Restore -Code 0 -Message 'list only; database was not changed'
}
if (-not $ConfirmRestore) {
    Exit-Restore -Code 1 -Message 'TOC ok. Re-run with -ConfirmRestore to replace objects in scm_dev. web was not started.'
}

if (-not (Wait-ScmDocker -TimeoutSec 120)) {
    Exit-Restore -Code 1 -Message 'Docker engine not ready'
}
$composeArgs = Get-ScmComposeArgs
Stop-ScmAppContainers -ComposeArgs $composeArgs | Out-Null
& docker @composeArgs up -d postgres
if ($LASTEXITCODE -ne 0 -or -not (Wait-ScmPostgres -ComposeArgs $composeArgs -TimeoutSec 180)) {
    Exit-Restore -Code 1 -Message 'postgres not ready; database was not restored'
}

$containerId = ((& docker @composeArgs ps -q postgres) | Out-String).Trim()
if (-not $containerId) {
    Exit-Restore -Code 1 -Message 'postgres container id not found'
}
& docker cp -- $dumpItem.FullName "${containerId}:/tmp/scm_restore.dump"
if ($LASTEXITCODE -ne 0) {
    Exit-Restore -Code 1 -Message 'docker cp of dump failed'
}

Write-ScmHostLog -Message "pg_restore start $($dumpItem.FullName)" -LogPath $LogPath
& docker @composeArgs exec -T postgres pg_restore -U scm -d scm_dev --clean --if-exists --no-owner --no-acl /tmp/scm_restore.dump
$restoreExit = $LASTEXITCODE
& docker @composeArgs exec -T postgres rm -f /tmp/scm_restore.dump

$countSql = "SELECT 'skus' AS table_name, count(*) FROM skus UNION ALL SELECT 'menus', count(*) FROM menus UNION ALL SELECT 'drizzle_migrations', count(*) FROM drizzle.__drizzle_migrations;"
$counts = & docker @composeArgs exec -T postgres psql -U scm -d scm_dev -v ON_ERROR_STOP=1 -c $countSql
Write-Host $counts
if ($LASTEXITCODE -ne 0) {
    Exit-Restore -Code 1 -Message "restore finished with exit $restoreExit but row-count query failed"
}
if (($counts | Out-String) -notmatch 'skus\s+\|\s+[1-9]') {
    Exit-Restore -Code 1 -Message "restore finished with exit $restoreExit but skus is empty"
}

Write-ScmHostLog -Message "pg_restore exit=$restoreExit; skus present. web is still stopped. Next: .\scm-agent-startup.ps1" -LogPath $LogPath
exit 0
