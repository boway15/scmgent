# 专用 Win11 宿主机部署文件

将 scm-agent 安装到**全新专用电脑**并对外提供 `https://scm.al6s.cn` 时，使用本目录模板 + 主文档。

## 主文档（按顺序操作）

**[docs/dedicated-host-setup-migration.md](../../docs/dedicated-host-setup-migration.md)** — 从零安装、代码/数据库迁移、Docker、cloudflared、Access、验收

补充：[docs/win11-cloudflare-tunnel-deploy.md](../../docs/win11-cloudflare-tunnel-deploy.md)

## 本目录文件

| 文件 | 用途 |
|------|------|
| `cloudflared.config.example.yml` | 复制为 `%USERPROFILE%\.cloudflared\config.yml`（改用户名与 Tunnel ID） |
| `scm-agent-startup.ps1` | 开机：没有业务表就失败，不启动 web |
| `scm-agent-weekly-reboot.ps1` | 周日 23:10：`pg_dump -Fc` 成功后才退出 Docker / WSL 并重启，不用 `/f` |
| `Restore-ScmDump.ps1` | 先 `pg_restore -l`，确认后才恢复 `.dump` |
| `Register-ScmHostTasks.ps1` | 在服务器上注册上述两个计划任务，并停用带 `/f` 的 `shutdown /r` |

服务器路径以 `docs/local-server-release-sop.md` 为准（`D:\projects\scm-agent`）。注册：

```powershell
cd D:\projects\scm-agent
.\deploy\dedicated-host\Register-ScmHostTasks.ps1
```

项目根目录还有：

| 文件 | 复制到 |
|------|--------|
| `docker-compose.public.example.yml` | `docker-compose.public.yml`（改域名与密钥） |

## 最小路径

```powershell
cd D:\scm-agent
copy docker-compose.public.example.yml docker-compose.public.yml
# 编辑 docker-compose.public.yml

docker compose -f docker-compose.yml -f docker-compose.public.yml up -d --build

cloudflared tunnel login
cloudflared tunnel create scm-al6s
copy deploy\dedicated-host\cloudflared.config.example.yml $env:USERPROFILE\.cloudflared\config.yml
notepad $env:USERPROFILE\.cloudflared\config.yml
cloudflared tunnel route dns scm-al6s scm.al6s.cn
cloudflared service install
cloudflared service start
```
