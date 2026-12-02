# Guard before docker compose rebuild/up: refuse when task_runs has status=running.
# Bypass: -Force  or  $env:DOCKER_UP_FORCE=1
param(
  [switch]$Force
)

$ErrorActionPreference = "Stop"

if ($Force -or $env:DOCKER_UP_FORCE -eq "1") {
  Write-Host "[docker-up-guard] Force enabled; skipping running-task check."
  exit 0
}

$project = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } else { "scm-agent" }

$running = @(
  docker compose -p $project exec -T postgres `
    psql -U scm -d scm_dev -t -A -c `
    "SELECT task_name || ' @ ' || started_at::text FROM task_runs WHERE status = 'running' ORDER BY started_at;"
  2>$null
)

if ($LASTEXITCODE -ne 0) {
  Write-Host "[docker-up-guard] WARN: could not query task_runs (postgres down?). Continuing."
  exit 0
}

$tasks = @($running | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
if ($tasks.Count -gt 0) {
  Write-Host "[docker-up-guard] BLOCKED: running task_runs detected:"
  foreach ($t in $tasks) { Write-Host "  - $t" }
  Write-Host "Wait for tasks to finish, or re-run with -Force / DOCKER_UP_FORCE=1."
  Write-Host "Avoid rebuild during Asia/Shanghai 08:50-10:00 daily pipeline window."
  exit 1
}

Write-Host "[docker-up-guard] OK: no running task_runs."
exit 0
