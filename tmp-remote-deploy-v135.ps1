$ErrorActionPreference = 'Stop'
Set-Location D:\projects\scm-agent
Write-Host "=== cwd ===" (Get-Location)
Write-Host "=== git pull ==="
git fetch origin
git checkout main
git pull origin main
Write-Host "=== HEAD ===" (git rev-parse --short HEAD) (git log -1 --oneline)

$publicYml = 'D:\projects\scm-agent\docker-compose.public.yml'
if (Test-Path $publicYml) {
  $raw = Get-Content $publicYml -Raw
  if ($raw -match 'CRON_BASE_URL:\s*http://web:8081') {
    $raw = $raw -replace 'CRON_BASE_URL:\s*http://web:8081', 'CRON_BASE_URL: http://worker:8081'
    Set-Content -Path $publicYml -Value $raw -NoNewline
    Write-Host "=== patched docker-compose.public.yml CRON_BASE_URL -> worker ==="
  } else {
    Write-Host "=== public.yml CRON_BASE_URL already ok or missing ==="
    Select-String -Path $publicYml -Pattern 'CRON_BASE_URL' | ForEach-Object { $_.Line }
  }
} else {
  Write-Host "WARN: missing $publicYml"
}

Write-Host "=== docker-up-guard ==="
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\docker-up-guard.ps1
Write-Host "=== compose up --build ==="
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d --build --remove-orphans
Write-Host "=== compose ps ==="
docker compose -p scm-agent ps
Write-Host "=== health localhost ==="
curl.exe -s http://localhost:8081/api/health
Write-Host ""
Write-Host "=== health public ==="
curl.exe -s https://scm.al6s.cn/api/health
Write-Host ""
Write-Host "=== DONE ==="
Pause
