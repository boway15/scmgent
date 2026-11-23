# Sunday reboot for the dedicated host.
# Dumps scm_dev with pg_dump -Fc, stops Docker, then shuts WSL down before Windows restarts.
# shutdown /f is intentionally not used: a forced reboot can leave the VHDX filesystem unrecognizable,
# and Docker Desktop will format that disk on the next start.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scm-host-common.ps1')

$LogPath = Join-Path $script:ScmHostRoot 'logs\weekly-reboot.log'
$BackupDir = 'D:\backup'
Set-Location -LiteralPath $script:ScmHostRoot

function Exit-Reboot {
    param([int]$Code, [string]$Message)
    Write-ScmHostLog -Message $Message -LogPath $LogPath
    exit $Code
}

if (-not (Wait-ScmDocker -TimeoutSec 120)) {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: Docker engine not ready, database was not dumped'
}

$composeArgs = Get-ScmComposeArgs
Stop-ScmAppContainers -ComposeArgs $composeArgs | Out-Null
& docker @composeArgs up -d postgres
if ($LASTEXITCODE -ne 0 -or -not (Wait-ScmPostgres -ComposeArgs $composeArgs -TimeoutSec 180)) {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: postgres not ready, database was not dumped'
}

$state = Get-ScmDatabaseState -ComposeArgs $composeArgs
if ($state -ne 'ok') {
    Exit-Reboot -Code 1 -Message "ABORT reboot: scm_dev has no business tables (state=$state); refusing to reboot over an empty database"
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd_HHmm'
$dumpPath = Join-Path $BackupDir "scm_dev_$stamp.dump"
if (Test-Path -LiteralPath $dumpPath) {
    Exit-Reboot -Code 1 -Message "ABORT reboot: dump already exists at $dumpPath"
}

$quotedCompose = @(
    'docker'
    foreach ($arg in $composeArgs) {
        if ($arg -match '[\s&|<>^"]') { '"' + ($arg -replace '"', '""') + '"' } else { $arg }
    }
) -join ' '
$cmdFile = Join-Path $env:TEMP "scm-agent-pgdump-$stamp.cmd"
@(
    "cd /d `"$script:ScmHostRoot`""
    "$quotedCompose exec -T postgres pg_dump -U scm -Fc -d scm_dev > `"$dumpPath`""
) | Set-Content -LiteralPath $cmdFile -Encoding ASCII
Write-ScmHostLog -Message "pg_dump start $dumpPath" -LogPath $LogPath
& cmd.exe /c $cmdFile
$dumpExit = $LASTEXITCODE
Remove-Item -LiteralPath $cmdFile -ErrorAction SilentlyContinue
if ($dumpExit -ne 0 -or -not (Test-Path -LiteralPath $dumpPath)) {
    Exit-Reboot -Code 1 -Message "ABORT reboot: pg_dump failed (exit $dumpExit)"
}

$dumpSize = (Get-Item -LiteralPath $dumpPath).Length
if ($dumpSize -lt 100MB) {
    Exit-Reboot -Code 1 -Message "ABORT reboot: dump is only $dumpSize bytes"
}

$toc = & docker run --rm -v "${BackupDir}:/backup:ro" postgres:16-alpine pg_restore -l "/backup/$(Split-Path -Leaf $dumpPath)" 2>&1
if ($LASTEXITCODE -ne 0 -or (($toc | Out-String) -notmatch 'TABLE DATA public skus')) {
    Exit-Reboot -Code 1 -Message "ABORT reboot: pg_restore -l did not list public.skus in $dumpPath"
}
Write-ScmHostLog -Message "pg_dump ok size=$dumpSize" -LogPath $LogPath

& docker @composeArgs stop
if ($LASTEXITCODE -ne 0) {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: docker compose stop failed'
}

$dockerCli = Join-Path $env:ProgramFiles 'Docker\Docker\DockerCli.exe'
if (-not (Test-Path -LiteralPath $dockerCli)) {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: DockerCli.exe not found; refusing forced reboot'
}
& $dockerCli -Shutdown
$dockerStopped = $false
$deadline = (Get-Date).AddMinutes(4)
do {
    Start-Sleep -Seconds 3
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) {
        $dockerStopped = $true
        break
    }
} while ((Get-Date) -lt $deadline)
if (-not $dockerStopped) {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: Docker engine still running after DockerCli -Shutdown'
}

& wsl.exe --shutdown
Start-Sleep -Seconds 5
# wsl.exe writes UTF-16. Strip NULs and spaces so "R u n n i n g" still matches.
$wslList = ((cmd.exe /c 'wsl.exe -l -v' | Out-String) -replace '[^\x20-\x7E]', '') -replace ' ', ''
if ($wslList -match 'Running') {
    Exit-Reboot -Code 1 -Message 'ABORT reboot: a WSL distro is still Running after wsl --shutdown'
}

Write-ScmHostLog -Message 'shutdown /r /t 120 (no /f) after dump and WSL shutdown' -LogPath $LogPath
& shutdown.exe /r /t 120 /c 'scm-agent weekly reboot after pg_dump and WSL shutdown'
if ($LASTEXITCODE -ne 0) {
    Exit-Reboot -Code 1 -Message "ABORT reboot: shutdown.exe failed (exit $LASTEXITCODE)"
}
exit 0
