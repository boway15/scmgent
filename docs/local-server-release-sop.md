# 本地服务器版发布 SOP

> **适用**：scm-agent 运行在 Win11 专用服务器，公网经 Cloudflare Tunnel 访问。  
> **部署基线（默认）**：日常只维护本 SOP；**不要** `pnpm zip:miaoda` / 妙搭导入。  
> **首次安装**：见 [dedicated-host-server-checklist.md](./dedicated-host-server-checklist.md)  
> **去妙搭决策**：见 [superpowers/specs/2026-07-24-de-miaoda-docs-baseline-design.md](./superpowers/specs/2026-07-24-de-miaoda-docs-baseline-design.md)

---

## 环境常量（请按实际填写并内网保存）

| 项 | 当前值 |
|----|--------|
| 服务器路径 | `D:\projects\scm-agent` |
| Git 仓库 | https://github.com/boway15/scmgent.git |
| 公网地址 | https://scm.al6s.cn |
| 本机地址 | http://localhost:8081 |
| Docker 项目名 | `scm-agent`（`-p scm-agent`） |
| 公网配置 | `docker-compose.public.yml`（不进 Git） |
| Tunnel 配置 | `C:\Users\5N7D2B3\.cloudflared\config.yml` |

---

## 架构一览

```text
开发机改代码 → git push
       ↓
专用服务器 git pull → docker compose build/up
       ↓
localhost:8081 ← cloudflared ← https://scm.al6s.cn
```

---

## 一、日常发布（标准流程）

### 1. 开发机：合并并推送

```powershell
# 开发机
cd d:\Docker\project\scm-agent
git status
git pull
# 自测通过后
git push origin main
```

### 2. 服务器：拉代码并重建

```powershell
cd D:\projects\scm-agent
# 日常发版请跟踪 main，不要长期停在 tag 的 detached HEAD
git fetch origin
git checkout main
git pull origin main
# 重建前检查 running 任务（见 scripts/docker-up-guard.ps1）；本地可用 pnpm docker:up
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\docker-up-guard.ps1
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d --build --remove-orphans
```

> **发版窗口**：Asia/Shanghai **08:50～10:00** 为每日库存流水线高峰，避免重建 `web`/`postgres`（会中断 `daily_inventory_pipeline`）。若必须重建，重建后在系统任务页手动重跑流水线。  
> **强制跳过守卫**：`powershell -File .\scripts\docker-up-guard.ps1 -Force` 或 `$env:DOCKER_UP_FORCE=1`。  
> **发版 tag 验收**（可选）：`git fetch --tags && git checkout v1.0.1` 仅用于一次性核对；验收完成后务必 `git checkout main && git pull`，避免工作区长期 detached HEAD。  
> **孤儿容器**：旧版 Compose 曾含 `rsshub`，v1.0.1 已移除；首次升级请加 `--remove-orphans` 清理。  
> 仅改 `docker-compose.public.yml` 环境变量、未改代码时，用 `--force-recreate web worker cron` 代替 `--build`（见第三节）。  
> **v1.3.5+**：若服务器已有 `docker-compose.public.yml`，请确认 `CRON_BASE_URL` 为 `http://worker:8081`（示例文件已改；旧值 `http://web:8081` 会盖掉 compose 默认值）。  
> **定时任务**：服务 `cron`（`deploy/cron`，Asia/Shanghai → `http://worker:8081/api/tasks/*`）。日志：`docker compose -p scm-agent logs -f cron`；停调度：`docker compose -p scm-agent stop cron`。在线流量走 `web`，批处理走 `worker`（同镜像、`SERVICE_ROLE` 区分）。

### 3. 冒烟验收（发布必做）

在**服务器**执行：

```powershell
docker compose -p scm-agent ps
curl.exe -s http://localhost:8081/api/health
curl.exe -s https://scm.al6s.cn/api/health
```

浏览器：

- [ ] https://scm.al6s.cn 首页正常
- [ ] 登录 / 菜单可加载
- [ ] 本次改动涉及的核心页面可操作

**通过标准**：两条 `/api/health` 均返回 JSON，且 `db` 正常；公网与 localhost 行为一致。

### 4. 迁移完整性核对（v1.0.1 升级必做）

v1.0.1 之前若 `_journal.json` 不完整，可能导致部分 SQL 未自动执行。升级后请在服务器核对：

```powershell
docker compose -p scm-agent exec postgres psql -U scm -d scm_dev -c "SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 15;"
docker compose -p scm-agent exec postgres psql -U scm -d scm_dev -c "\dt inventory_daily_snapshots"
docker compose -p scm-agent exec postgres psql -U scm -d scm_dev -c "\dt inventory_query_snapshots"
```

若上表不存在，在 **v1.0.2+** 拉取完整 journal 后补跑：

```powershell
docker compose -p scm-agent exec web sh -c "cd /app/packages/db && pnpm exec drizzle-kit migrate"
docker compose -p scm-agent exec web sh -c "cd /app/packages/db && pnpm exec tsx src/seed.ts"
docker compose -p scm-agent restart web
```

> **勿再手工改** `packages/db/drizzle/meta/_journal.json`。漏登记的 21 个编号 SQL 已按文件名插回，`when` 落在相邻已有迁移的时间空隙里，且最后一条 `0146` 的时间戳不变。已执行过 `0111` 的库不会重放这 21 个文件；空库会先跑 `0095_inventory_data_issues` 再跑 `0111`。核对：`pnpm --filter @scm/db journal:check`。`patch_furniture_names.sql` 是一次性数据补丁，不进 journal。

### 5. 飞书同步按钮置灰

按钮依赖容器内环境变量（不是本机 `.env` 文件内容本身）。在服务器执行：

```powershell
# 看容器实际读到的值（为空则说明未注入）
docker compose -p scm-agent exec web sh -c "echo APP=\${FEISHU_BITABLE_PROCUREMENT_APP_TOKEN:-\$FEISHU_BITABLE_APP_TOKEN} TABLE=\$FEISHU_BITABLE_TABLE_INVENTORY"

# 看 health 诊断（无需登录）
curl.exe -s http://localhost:8081/api/health
```

期望 `runtime.bitableInventoryTurnoverConfigured: true`。若为 `false`：

1. 确认 `docker-compose.yml` 的 `env_file: .env` 存在且路径正确  
2. **不要在** `docker-compose.public.yml` 里写空的 `FEISHU_BITABLE_*:`（会覆盖 `.env`）  
3. 修完后 `--force-recreate web`，看日志应有 `Feishu inventory turnover bitable configured`

### 6. 菜单残留「SAP」项

v1.0.1 曾短暂写入 `data.sap_mirror` 菜单；若迁移 `0066`/`0068` 未跑完会残留。升级 v1.0.3+ 后：

```powershell
docker compose -p scm-agent exec web sh -c "cd /app/packages/db && pnpm exec drizzle-kit migrate"
docker compose -p scm-agent restart web
```

或手工：`DELETE FROM menus WHERE code = 'data.sap_mirror';`

---

## 二、仅改配置（无代码变更）

编辑 `docker-compose.public.yml` 后：

```powershell
cd D:\projects\scm-agent
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d --force-recreate web
curl.exe -s http://localhost:8081/api/health
```

常见变量：

| 变量 | 说明 |
|------|------|
| `APP_BASE_URL` | 必须与公网域名一致，如 `https://scm.al6s.cn` |
| `AUTH_REQUIRE_LOGIN` | `"true"` 必须登录 |
| `EMAIL_AUTH_ENABLED` | `"true"` 邮箱注册/登录 |
| `FEISHU_AUTH_ENABLED` | `"true"` + `FEISHU_APP_ID/SECRET` 启用飞书登录 |
| `BOOTSTRAP_ADMIN_PASSWORD` | 首次 seed 为 `admin@scm.local` 设密码 |
| `JWT_SECRET` / `CRON_SECRET` | 生产强随机，勿用默认值 |

---

## 三、数据库迁移

容器 **entrypoint 会自动 migrate**（`docker compose up` / rebuild web 时触发）。

若菜单缺失或需补 seed（老库）：

```powershell
cd D:\projects\scm-agent
docker compose -p scm-agent exec web sh -c "cd /app/packages/db && pnpm exec drizzle-kit migrate"
docker compose -p scm-agent exec web sh -c "cd /app/packages/db && pnpm exec tsx src/seed.ts"
docker compose -p scm-agent restart web
```

---

## 四、回滚

### 4.1 代码回滚（推荐）

```powershell
cd D:\projects\scm-agent
git log --oneline -5
git checkout <上一个稳定 commit>
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d --build
curl.exe -s https://scm.al6s.cn/api/health
```

确认稳定后，开发机修复再发新版；必要时 `git checkout main` 继续开发。

### 4.2 仅重启（未改代码/镜像）

```powershell
docker compose -p scm-agent restart web
```

### 4.3 数据库回滚

发布前若有备份（见第五节），可恢复。自定义格式（`.dump`，`pg_dump -Fc`）用仓库脚本，它会先 `pg_restore -l` 核对目录里有没有 `public.skus`，再停掉 web / cron 后恢复。恢复不会自动拉起 web。

```powershell
cd D:\projects\scm-agent
.\deploy\dedicated-host\Restore-ScmDump.ps1 -DumpPath D:\backup\scm_dev_YYYYMMDD_HHMM.dump -ListOnly
.\deploy\dedicated-host\Restore-ScmDump.ps1 -DumpPath D:\backup\scm_dev_YYYYMMDD_HHMM.dump -ConfirmRestore
.\deploy\dedicated-host\scm-agent-startup.ps1
```

旧的纯文本 `.sql` 仍用：

```powershell
docker compose -p scm-agent stop web cron
cmd /c "docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml exec -T postgres psql -U scm -d scm_dev -v ON_ERROR_STOP=1 < D:\backup\scm_dev_YYYYMMDD.sql"
.\deploy\dedicated-host\scm-agent-startup.ps1
```

> 恢复会覆盖当前库。11 月 17 日那份 `D:\backup\scm_dev_20261117_1129.dump` 不含 11 月 18 日到 22 日的写入。PowerShell 的 `>` 会把自定义格式备份写成文本，不要用它接收 `pg_dump -Fc`。

---

## 五、备份与每周重启

### 5.1 发布前备份（建议每次大版本前）

在服务器上执行。每周重启脚本用 `cmd` 把 `pg_dump -Fc` 写成二进制 `.dump`，再用 `pg_restore -l` 确认目录里有 `public.skus`。库里没有业务表时直接失败，不会重启。

每周日 23:10 的计划任务是 `scm-agent-weekly-reboot`（见 5.2）：备份成功后 `docker compose stop`、`DockerCli.exe -Shutdown`、`wsl --shutdown`，最后 `shutdown /r /t 120`，**不带 `/f`**。Docker 认不出 VHDX 文件系统时会格式化数据盘，`/f` 硬杀正在写盘的引擎就会走到这一步。不要手动执行该脚本，除非确实要重启这台机器。

手动备份（不重启）输出必须是 `.dump`：

```powershell
cd D:\projects\scm-agent
New-Item -ItemType Directory -Force -Path D:\backup | Out-Null
$out = "D:\backup\scm_dev_$(Get-Date -Format yyyyMMdd_HHmm).dump"
cmd /c "docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml exec -T postgres pg_dump -U scm -Fc -d scm_dev > `"$out`""
docker run --rm -v D:\backup:/backup:ro postgres:16-alpine pg_restore -l "/backup/$(Split-Path -Leaf $out)"
```

### 5.2 开机与每周重启任务

在**自动登录的同一账户**下，用管理员 PowerShell 注册一次。之后改代码只要 `git pull`，任务仍指向仓库里的脚本。

```powershell
cd D:\projects\scm-agent
.\deploy\dedicated-host\Register-ScmHostTasks.ps1
```

| 任务 | 脚本 | 行为 |
|------|------|------|
| `scm-agent-startup` | `deploy/dedicated-host/scm-agent-startup.ps1` | 先只起 postgres。`public.skus` 或迁移历史不存在就写 `logs\startup.log` 并失败，不启动 web |
| `scm-agent-weekly-reboot` | `deploy/dedicated-host/scm-agent-weekly-reboot.ps1` | 周日 23:10：`pg_dump -Fc` 成功后才正常退出 Docker / WSL 并重启 |

注册脚本会停用动作里带 `shutdown` 且带 `/f` 的其他计划任务。首次安装仍手动 `docker compose up`，空库检查只约束开机任务。

### 5.3 需备份的非 Git 文件

| 路径 | 内容 |
|------|------|
| `docker-compose.public.yml` | 域名、密钥 |
| `%USERPROFILE%\.cloudflared\config.yml` | Tunnel |
| `%USERPROFILE%\.cloudflared\*.json` | Tunnel 凭证 |
| `D:\backup\scm_dev_*.dump` | 数据库（`pg_dump -Fc`）。旧的 `.sql` 只用于更早的备份 |

---

## 六、Cloudflare / Tunnel 运维

### 6.1 查看 Tunnel 服务

```powershell
Get-Service cloudflared
Restart-Service cloudflared
```

### 6.2 改 Tunnel 后

编辑 `config.yml` 后：

```powershell
Restart-Service cloudflared
curl.exe -s https://scm.al6s.cn/api/health
```

### 6.3 公网 502

1. `docker compose -p scm-agent ps` — web 是否 Up  
2. `curl.exe -s http://localhost:8081/api/health` — 本机是否正常  
3. `Get-Service cloudflared` — Tunnel 是否 Running  
4. 确认 `config.yml` 指向 `http://localhost:8081`

---

## 七、常用运维命令

```powershell
cd D:\projects\scm-agent

# 状态
docker compose -p scm-agent ps
# 期望：web 为 0.0.0.0:8081->8081/tcp；cron Up 且无 ports 映射
docker compose -p scm-agent logs -f web
docker compose -p scm-agent logs -f cron
docker compose -p scm-agent logs --tail 100 web

# 手动触发一条定时任务（与 cron 相同 Header）
docker compose -p scm-agent exec cron /usr/local/bin/run-task.sh /api/tasks/stock-alert

# 停止（保留数据）
docker compose -p scm-agent down

# 完全重建镜像（依赖/Dockerfile 变更）
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml build --no-cache web cron
docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d

# 看资源（读数含义见下方「资源预算」）
docker stats --no-stream
```

### 资源预算（16GB 专用机）

`mem_limit` 和 WSL `memory=` 都是上限，不是预先划走的内存。空闲时 web / worker 远低于上限。

2026-12-02 实测（Cursor 开着，四个容器健康）：

| 对象 | 空闲占用 | 上限 | 保持稳定、不要再降 |
|------|----------|------|-------------------|
| postgres | 约 1.0 GB | 2 GB | 库约 12 GB，`shared_buffers=512MB`，缓存命中约 72%。再降共享缓冲会增加读盘，重查询更容易拖慢或写临时文件 |
| web | 约 170 MB | 2.5 GB | 堆 `--max-old-space-size=1792`。上限留给在线导入，空闲不占用这 2.5 GB |
| worker | 约 130 MB | 3.75 GB | 每日流水线堆 2560 MB，上限再留原生内存。空闲不占用这 3.75 GB |
| cron | 约 4 MB | 128 MB | 已经很小 |
| `vmmemWSL` | 约 3.2 GB | 12 GB | `%USERPROFILE%\.wslconfig`：`memory=12GB`、`processors=6`、`swap=4GB`，`[experimental] autoMemoryReclaim=dropCache`。空闲约 5 分钟后把页缓存还给 Windows |

当时 Windows 空闲约 6 GB。不要卸载 WSL，也不要注销 `docker-desktop`，否则这四个容器一起停。

另外保持不动：

- `shm_size: 256mb`。准确率诊断一类 UNION 在默认 64 MB 共享内存下会 OOM。
- `max_connections=40`（web 连接池 8 + worker 连接池 6，其余留给迁移和管理）。
- 发版避开 Asia/Shanghai **08:50～10:00**。此窗口不要 `wsl --shutdown`，也不要重建 `web` / `postgres`。

日志在 Compose 里限制为单文件 10 MB、保留 3 个，**下次** `docker compose up` 重建容器后生效。这次没有为了改日志去重启正在服务的容器。

磁盘上不占当前内存、但占空间：构建缓存约 7.6 GB（其中约 6 GB 可回收）。清掉后下次构建会变慢，且不要加 `--volumes`。`scm-agent_pgdata` 约 14 GB 是数据库。`scm-agent_costingdata` 已无容器引用、大小为 0。

---

## 八、发布检查清单（Copy 使用）

**发布前**

- [ ] 开发机自测通过  
- [ ] 已 `git push` 到远程  
- [ ] （大版本）已备份 `D:\backup\scm_dev_*.sql`  
- [ ] 服务器 Docker Desktop / cloudflared 服务正常  

**发布中**

- [ ] 服务器 `git pull` 无冲突  
- [ ] `docker compose ... up -d --build` 成功  
- [ ] 容器 entrypoint migrate 无报错（见 logs）  

**发布后**

- [ ] http://localhost:8081/api/health OK  
- [ ] https://scm.al6s.cn/api/health OK  
- [ ] 核心页面冒烟通过  
- [ ] （若对外）Cloudflare Access / 飞书登录正常  

---

## 九、故障速查

| 现象 | 处理 |
|------|------|
| 页面旧 | `--build` + 浏览器 Ctrl+F5 |
| 502 公网 | 本机 8081 → Docker；Tunnel 服务 |
| API 混用 localhost | 检查 `APP_BASE_URL`，`--force-recreate web` |
| 菜单空 / 403 | migrate/seed（第三节） |
| Docker 引擎挂 | 打开 Docker Desktop；`wsl -l -v` |
| 重启后不可用 | 看 `logs\startup.log`。若是 `no business tables`，用第五节的 `.dump` 恢复，不要在空库上 `compose up` web。同时确认周日任务已换成 `scm-agent-weekly-reboot`，没有带 `/f` 的 `shutdown /r` |
| 磁盘满 | `docker system prune`（慎用 `-a`）；清理旧 backup |

---

## 十、安全提醒

- 公网勿使用 `AUTH_BYPASS_LOGIN=true` 或 `BOOTSTRAP_ADMIN_PASSWORD_FORCE=true`  
- 启用 **Cloudflare Access** 或飞书 OAuth  
- 勿将 `docker-compose.public.yml`、Tunnel 凭证提交 Git  
- Postgres **5432 不要**映射到公网路由器  
- 定期 Windows 更新后检查 Docker + cloudflared 自启  

---

## 十一、与妙搭的关系

| 项 | 本地服务器 | 妙搭（已停用） |
|----|------------|----------------|
| 发布 | git pull + docker compose | zip:miaoda + 导入 |
| API 入口 | Hono 直连 8081 | NestJS + hono-app |
| 文档 | 本文 + z-docker-ops.md | miaoda-import-checklist.md（归档） |

---

## 十二、周需求计划（菜单 `data.demand_plan`）冒烟

涉及矩阵筛选 / 校准导入导出时，对照 [superpowers/specs/2026-11-04-weekly-demand-matrix-parity.md](./superpowers/specs/2026-11-04-weekly-demand-matrix-parity.md) §5：

- [ ] 草稿：合计/分平台、T99 待校准、导出宽表/明细/校准表  
- [ ] 导入校准预览→提交；撤销全部校准  
- [ ] 导出准确度（有实销周）  
- [ ] 发布并采用 / 改吃月预测  

### 12.1 周预测算法环境变量（V4.1-W）

| 变量 | 默认 | 说明 |
|------|------|------|
| `FORECAST_ALGO_MODE` | `allcat_v50` | 月销量预测。可回切 `allcat_v42`。周计划在 allcat 模式下仍走 `v41_inline`，与月预测算法分开 |
| `DEMAND_PLAN_WEEKLY_ALGO` | `v41_inline` | `v41_inline` = 月 V4.1 拆周，前 4 周再向近 14/30/90 日均衰减混合；`v41_w` = 周走步 w4/w8/w12/w16 |

**启用 V4.1-W（生产/本地 Docker）**

1. 在 `.env` 或 `docker-compose.public.yml` 的 `web.environment` 增加：`DEMAND_PLAN_WEEKLY_ALGO=v41_w`  
2. 重建 web：`docker compose -p scm-agent -f docker-compose.yml -f docker-compose.public.yml up -d --force-recreate web`  
3. 数据中心 → **周度销量预测** → **重新生成草稿**（旧草稿仍是旧算法）  
4. 矩阵 / 抽屉应出现 `blend_meta.algo=v41_w`、走步摘要 **w8/w4**

**回滚**：删除该变量或设为 `v41_inline`，重建 web 后重新生成草稿。

**离线对比两算法（不改线上数据）** — 在仓库根目录、已配置 `DATABASE_URL`：

```powershell
pnpm demand-plan:compare-algo
pnpm demand-plan:compare-algo -- --start-week 2026-W30 --max-skus 200
pnpm demand-plan:compare-algo -- --sku-code YOUR_SKU --csv docs/samples/demand-plan-algo-compare.csv
```

输出近 4 周与全可比周的 WMAPE（inline vs near_blend vs v41_w）。设计说明见 [superpowers/specs/2026-11-06-allcat-v41-w-weekly-design.md](./superpowers/specs/2026-11-06-allcat-v41-w-weekly-design.md)。

---

## 相关文档

- [dedicated-host-server-checklist.md](./dedicated-host-server-checklist.md) — 首次安装  
- [win11-cloudflare-tunnel-deploy.md](./win11-cloudflare-tunnel-deploy.md) — Tunnel 详解  
- [../z-docker-ops.md](../z-docker-ops.md) — 改代码 / 重建速查  
- [superpowers/specs/2026-11-04-weekly-demand-matrix-parity.md](./superpowers/specs/2026-11-04-weekly-demand-matrix-parity.md) — 周计划矩阵对齐月预测  

