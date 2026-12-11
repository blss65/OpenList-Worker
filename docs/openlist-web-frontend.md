# 可选前端：openlist-web

## 1. 概览

[openlist-web](https://github.com/FlintyLemming/openlist-web) 是一个社区维护的 **纯前端替换方案**：它只替换浏览器端界面，调用的是 OpenList 现有的后端 HTTP API。因此：

- 不需要修改任何后端代码（本仓库的 `src/`、路由、`edgeone.json`、`middleware.js` 都不动）；
- 后端可以是本仓库的 TS/Serverless 版，也可以是官方 Go 版 OpenList；
- 前端必须与后端 **同源部署**（`VITE_API_URL` 为 `"/"`），否则会触发跨域与 Cookie 问题。

本仓库支持两种用法：

| 用法 | 场景 |
| --- | --- |
| A. 构建期切换 | 用本仓库构建部署（EdgeOne / Workers / Vercel / ESA 等），构建时改用 openlist-web 的 dist |
| B. 一键脚本 | 已经在服务器上跑官方 Go 版 OpenList，只想换前端 |

默认仍然使用官方 [OpenList-Frontend](https://github.com/OpenListTeam/OpenList-Frontend)，openlist-web 需要显式开启。

---

## 2. 用法 A：本仓库构建期切换

```bash
# 只拉取 openlist-web 的 dist 到 dist/
pnpm run fetch:frontend:web

# 拉取 openlist-web 的 dist 并完成后续构建（等价于官方 build 的替换版）
pnpm run build:web
```

可用环境变量：

| 变量 | 说明 |
| --- | --- |
| `FRONTEND_VERSION` | 指定 Release tag，例如 `v0.1.0`；不设置时取 `releases/latest` |
| `FRONTEND_MIRROR` | GitHub 下载加速前缀，拼在 `https://github.com` 之前，形如 `https://mirror.example/` |

示例：

```bash
FRONTEND_VERSION=v0.1.0 pnpm run build:web
FRONTEND_MIRROR=https://mirror.example/ pnpm run build:web
```

构建脚本会下载 `openlist-web-dist.tar.gz` 与 `SHA256SUMS.txt`，校验 SHA256 一致后才解压、替换 `dist/`；**校验失败或校验文件下载失败会直接报错终止**，不会静默回退到官方前端。

**回滚**：重新执行官方构建即可，没有任何持久状态需要清理。

```bash
pnpm run build
```

---

## 3. 用法 B：已部署 Go 版 OpenList 的一键脚本

面向「服务器上已经在运行 OpenList」的场景，在服务器上执行：

```bash
curl -fsSL https://raw.githubusercontent.com/FlintyLemming/openlist-web/main/scripts/deploy.sh | sudo bash
```

脚本行为：

1. 询问 OpenList 的数据目录（自动探测 `/etc/openlist`、`/opt/openlist/data` 等常见位置，可手动输入）；
2. 下载 openlist-web 的 dist 压缩包，并做 SHA256 校验；
3. 解压到数据目录下的 `openlist-web/`（例如 `/etc/openlist/openlist-web/`）；
4. 备份原配置为 `config.json.bak.<时间戳>`；
5. 把 `config.json` 的 `dist_dir` 指向该目录；
6. 自动识别 Docker 容器或 systemd 服务并重启，然后检查服务是否正常。

### 部署目录对照表

| 部署方式 | 应填写的目录 | 说明 |
| --- | --- | --- |
| 官方脚本 / 二进制 | 程序目录，如 `/opt/openlist` | `dist_dir` 为相对该目录的路径 |
| Docker / Compose | 挂载到容器 `/opt/openlist/data` 的**宿主机**目录，如 `/etc/openlist` | 无需新增挂载，前端文件落在已有的数据卷里 |

### 交互示例

```text
==> 正在探测 OpenList 数据目录...
    发现 /etc/openlist/config.json
OpenList 数据目录 [/etc/openlist]:
==> 正在下载 openlist-web (latest)...
    校验 SHA256 通过
==> 已安装到 /etc/openlist/openlist-web
    已备份配置: /etc/openlist/config.json.bak.20250101120000
    已设置 dist_dir = /etc/openlist/openlist-web
==> 检测到 Docker 容器: openlist
    容器已重启，服务正常
完成。
```

若未检测到容器或 systemd 服务，脚本会提示你 **手动重启** OpenList 使配置生效。

---

## 4. 更新、切回原版与其他参数

- **更新**：重新执行同一条命令即可（拉取最新 Release、重新校验、覆盖 `openlist-web/`、重启）。
- **切回原版**：加 `--revert`，脚本会备份并清空 `config.json` 的 `dist_dir`，然后重启；`openlist-web/` 里的前端文件会保留（不删除），方便再次切换回来。
- `--dir <路径>`：直接指定数据目录，跳过交互询问。
- `--yes`：非交互模式，全部使用默认值/探测结果。
- `--mirror <前缀>`：下载加速。注意 `sudo` 默认不会传递 `GITHUB_PROXY` 等环境变量，所以建议直接使用 `--mirror`：

  ```bash
  curl -fsSL https://mirror.example/https://raw.githubusercontent.com/FlintyLemming/openlist-web/main/scripts/deploy.sh | sudo bash -s -- --mirror https://mirror.example/
  ```

- `--version <tag>`：指定版本，例如 `--version v0.1.0`。
- `--container <名称>`：指定 Docker 容器名（自动探测不准时使用）。
- `--service <名称>`：指定 systemd 服务名（自动探测不准时使用）。
- `--no-restart`：只下载安装并改配置，不重启服务。
- `--dry-run`：只打印将要执行的操作，不做任何修改。
- `--help`：查看全部参数。

---

## 5. OpenWrt

用 `opkg` / `apk` 安装的 OpenList：

- 数据目录通常在 `/etc/openlist`（`config.json` 与 `dist_dir` 都相对这里）；
- 重启服务用 `/etc/init.d/openlist restart`；
- 需要 **root 权限** 执行（`sudo` 或直接 root shell）；
- 注意只读根文件系统（overlay / squashfs）场景：确认 `/etc/openlist` 位于可写分区（overlay 上），否则安装会失败；必要时把数据目录指到可写路径（如 `/mnt/...`）后再执行脚本。

---

## 6. 已知限制

- openlist-web 产物若缺少 `/public/init_status` 与 `/@init`，**首次初始化向导不可用**：全新部署请先用官方前端完成管理员初始化，再切到 openlist-web。本仓库在 openlist-web 模式下会打印警告但不会中断构建。
- **不要为第三方前端配置 `ASSET_URLS`**：该变量指向官方 CDN 上的官方产物，哈希与 openlist-web 不一致，会导致静态资源 404。切换前请清空。
- 前端必须与后端 **同源部署**，`VITE_API_URL` 应为 `"/"`。

---

## 7. 与本仓库的关系

本仓库只增加了一个可选的 **前端来源**：

- 不修改任何后端 API、路由；
- 不修改 `edgeone.json`、`middleware.js`；
- 默认构建流程（`pnpm run build`）与产物完全不变。
