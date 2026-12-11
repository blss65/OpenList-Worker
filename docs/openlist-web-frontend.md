# 可选前端：openlist-web

## 0. 页面内热切换（同域双前端）

**默认页面是官方前端。** 构建时如果 openlist-web 产物也下载成功，`dist/` 会同时包含两套前端：

```text
dist/
├── index.html            # 官方前端壳（默认）
├── assets/ static/ images/ streamer/                  # 官方前端资源
├── web/index.html        # openlist-web 壳
└── web-assets/ web-static/ web-images/ web-streamer/  # 新前端资源（加 web- 前缀隔离）
```

> 为什么新前端的资源目录在 `dist/` 根而不是 `dist/web/` 下：产物里的引用是**根绝对路径**
> `/web-assets/xxx.js`，浏览器从站点根解析，因此目录必须位于 `dist/web-assets/`；`dist/web/`
> 只放壳文件 `index.html`。

- 页面右上角（或设置页里主题按钮旁边）会出现一个 **「切换到新前端」** 按钮。构建期注入到
  `index.html` 的脚本会优先把它插在「主题 / 暗夜切换」按钮旁边；探测不到时降级为右上角悬浮按钮。
- 点击后脚本写入 cookie `oe_frontend=web`（`path=/; max-age=31536000; SameSite=Lax`）并刷新页面，
  边缘中间件 `middleware.js` 按该 cookie 把导航请求改写到 `/web/index.html`，于是 **URL 不变、内容变成新前端**。
  在 `/web/` 页面里同一个位置会出现 **「切换到官方前端」**，点击把 cookie 写回 `official` 并刷新。
- 新前端在 `/web/` 下，资源前缀是 `/web-assets/`、`/web-static/`、`/web-images/`、`/web-streamer/`
  （构建时把产物里的 `/assets/` 等根绝对路径替换掉，并同步重命名顶层目录），因此与官方前端的
  `/assets/` 不冲突。
- **清除 cookie 即回到默认**：在浏览器开发者工具里删掉 `oe_frontend`，刷新后就是官方前端。
- 如果构建时 **openlist-web 下载失败**，构建只打印警告并继续（退出码 0），`dist/web` 不存在，
  **按钮不会出现**，站点只有官方前端 —— 这是预期行为。此时如果浏览器还留着上次的
  `oe_frontend=web` cookie，访问会 404，删除该 cookie 即恢复。

## 0.1 完整的部署与更新方案

### 首次部署（EdgeOne Pages）

1. EdgeOne 控制台 → Pages → 导入 Git 仓库（本仓库）。
2. 构建设置：

   | 项 | 值 |
   | --- | --- |
   | 安装命令 | `pnpm install --no-frozen-lockfile` |
   | 构建命令 | `pnpm run build` |
   | 输出目录 | `dist` |
   | Node 版本 | `22` |

   （这些值仓库里已有：`edgeone.json` 的 `installCommand` / `buildCommand` / `outputDirectory` / `nodeVersion`，
   控制台一般会自动读取。）
3. 环境变量：

   | 变量 | 必填 | 说明 |
   | --- | --- | --- |
   | `JWT_SECRET` | **是** | 令牌签名与敏感字段加密密钥，`openssl rand -hex 32` 生成 |
   | `ASSET_URLS` | 否 | **双前端下建议留空**。它指向官方 CDN 上的官方前端产物，哈希与新前端不一致，会让第三方前端静态资源 404 |
   | `DEFAULT_FRONTEND` | 否 | `official`（默认）或 `openlist-web`，只影响构建日志提示与默认 cookie 说明，不改变目录布局 |
   | `FRONTEND_VERSION` | 否 | 固定前端版本，见下文「版本固定与回滚」 |
   | `FRONTEND_MIRROR` | 否 | GitHub 下载加速前缀，见下文 |

### 仅更新后端（本体程序）

不动前端，只把上游后端代码更新到最新：

```bash
git pull                     # 或拉取上游 release 分支
pnpm install --no-frozen-lockfile
pnpm run build               # 双前端 + 云函数产物
# 然后触发部署（控制台「重新部署」，或推送到已连接的仓库）
```

> 注意 `pnpm run build` 会重新下载最新前端，若只想更新后端、锁定现有前端版本，
> 请显式带上 `FRONTEND_VERSION=<当前版本> pnpm run build`。

### 仅更新前端（官方前端）

后端代码不动：

```bash
pnpm run fetch:frontend                      # 拉取官方前端最新 dist 到 dist/
# 或固定版本：
FRONTEND_VERSION=4.2.6 pnpm run fetch:frontend

pnpm run build:dual                          # 保留官方前端 + 重新拉取 openlist-web + 注入开关
# 触发部署
```

> `fetch:frontend` 只把官方前端落进 `dist/`，不会构建云函数；`build:dual` 会再拉一次官方前端
> （即覆盖上一步），所以更简单的写法是直接一条：
>
> ```bash
> pnpm run build:dual            # 最新
> FRONTEND_VERSION=4.2.6 pnpm run build:dual   # 固定官方前端版本
> ```
>
> 若本次还要更新云函数产物，用 `pnpm run build`。

### 仅更新新前端（openlist-web）

```bash
FRONTEND_VERSION=vX.Y.Z pnpm run build:dual   # 固定 openlist-web 的 Release tag
pnpm run build:dual                           # 不写 FRONTEND_VERSION 则取最新 Release
# 触发部署
```

`FRONTEND_VERSION` 在 openlist-web 里被解释为 **Release tag**（如 `v0.1.0`）。

### 同时更新两者

```bash
pnpm run build
```

一条命令完成：下载最新官方前端 → 下载最新 openlist-web（前缀隔离到 `dist/web/`）→ 注入页内开关 →
构建云函数产物。这是 EdgeOne 部署使用的命令（`edgeone.json` 的 `buildCommand`）。

### 版本固定与回滚

- **固定版本**：`FRONTEND_VERSION`。官方前端为 npm 版本号（如 `4.2.6`），openlist-web 为 Release tag
  （如 `v0.1.0`）。注意两者共用这个变量名 —— 若需要同时固定两者，请分别用
  `FRONTEND_VERSION=4.2.6 pnpm run fetch:frontend` 固定官方前端后，再用
  `FRONTEND_VERSION=v0.1.0 pnpm run build:dual` 固定新前端（后一步会重新拉官方前端为最新，
  因此更稳的做法是在平台上设置 `FRONTEND_VERSION` 并在升级时手动改回已知可用的值）。
- **回滚到上一版本**：把 `FRONTEND_VERSION` 改回上一个可用的 tag/版本号，重新执行 `pnpm run build` 并部署。
  仓库不含任何持久版本状态，重新构建即等于回滚。
- **彻底移除新前端**：不执行 `build:dual`（即不再生成 `dist/web/`），或在构建后删除 `dist/web`；
  同时删掉浏览器里的 `oe_frontend` cookie。此时页面只有官方前端，`middleware.js` 遇到
  `oe_frontend=web` 会自然回落 `/index.html`（官方壳），不会 404。

### GitHub 下载加速（`FRONTEND_MIRROR`）

国内网络或 CI 访问 GitHub Release 慢时，设置镜像前缀（会拼在 `https://github.com` 之前）：

```bash
FRONTEND_MIRROR=https://mirror.example/ FRONTEND_VERSION=v0.1.0 pnpm run build:dual
```

- 值必须以 `/` 结尾（脚本会自动补齐）。
- 在 **CI / 平台构建** 里，把它加到「环境变量」中（EdgeOne：项目设置 → 环境变量；GitHub Actions：
  workflow 的 `env:` 或仓库 Variables），不要写进代码。
- 镜像只影响 openlist-web 的 Release 下载；官方前端走 npm registry，可用 `FRONTEND_REGISTRY` 换源。

### 常见问题排查

| 现象 | 排查方向 |
| --- | --- |
| 页面没有「切换」按钮 | 构建日志里是否出现「openlist-web 获取失败，本次部署仅包含官方前端」；确认 `dist/web/index.html` 是否存在；确认页面没被 CDN 缓存旧 `index.html` |
| 点击后页面没变 | 浏览器是否拦截了 cookie（隐私模式 / 第三方 cookie 策略）；确认 `dist/web/index.html` 真实存在；检查 `middleware.js` 是否已随本次部署生效 |
| 新前端白屏 | `/web-assets/` 前缀替换失败。看构建日志里 `/assets/` 的命中次数，若为 0 说明产物结构变了（会打印警告）；也可打开 `dist/web/index.html` 确认引用的是 `/web-assets/...` |
| 登录态丢失 / 需要重新登录 | 两套前端同域、cookie 同名，字段结构不同会互相覆盖。切换后重新登录一次即可 |
| 静态资源 404 | 检查是否配置了 `ASSET_URLS`（应为空）；检查 `edgeone.json` 是否包含 `/web-assets/*`、`/web-static/*` 的缓存头规则 |

### 部署后校验清单

1. 访问 `/` → 应出现官方前端；
2. 页面里应能看到「切换到新前端」按钮（右上角或主题按钮旁）；
3. 点击 → 页面刷新，**URL 保持 `/` 不变，内容变成新前端**，按钮文字变成「切换到官方前端」；
4. 再次点击 → 回到官方前端；
5. 直接访问 `/web/index.html` → 200，能正常加载；
6. 打开开发者工具 Network，确认 `/web-assets/` 下的资源全部 200（不是 404 或返回 HTML）；
7. 清除 cookie `oe_frontend` 后刷新 → 回到官方前端。

---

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

## 2. 如何切换前端

按「可发现性」从高到低排列，任选一种即可。

### 1）交互切换（推荐，不用记变量）

```bash
# 只交互选择并拉取前端产物
pnpm run frontend:pick

# 交互选择 + 完整构建
pnpm run build:pick
```

会提示两项，**直接回车即选官方前端**：

```text
选择前端来源：
  1) 官方 OpenList-Frontend（默认，回车即选）
  2) openlist-web（第三方前端）
请输入序号 [1]:
```

输入 `2`（或 `openlist-web`）切到第三方前端；输入无法识别时会再问一次，仍无法识别则取默认官方前端并打印说明。

### 2）命令切换

```bash
# 只拉取 openlist-web 的 dist 到 dist/
pnpm run fetch:frontend:web

# 拉取 openlist-web 的 dist 并完成后续构建（等价于官方 build 的替换版）
pnpm run build:web
```

### 3）变量切换

```bash
FRONTEND_SOURCE=openlist-web pnpm run build
```

配套变量：

| 变量 | 说明 |
| --- | --- |
| `FRONTEND_SOURCE` | `official`（默认）或 `openlist-web`（兼容别名 `web`，大小写与下划线不敏感） |
| `FRONTEND_VERSION` | 前端版本；openlist-web 下为 Release tag，例如 `v0.1.0`，不设置时取 `releases/latest` |
| `FRONTEND_MIRROR` | GitHub 下载加速前缀，拼在 `https://github.com` 之前，形如 `https://mirror.example/` |
| `FRONTEND_WEB_REPO` | openlist-web 仓库，默认 `FlintyLemming/openlist-web` |

优先级：**命令行参数 > `FRONTEND_SOURCE` > 交互提示 > 默认官方前端**。命令行参数包括 `--source=openlist-web`、`--source openlist-web`、`--official`、`--openlist-web`、`--ask`（强制交互）、`--no-ask`（禁止交互）。

### 4）自查当前来源

```bash
pnpm run frontend:current
```

输出当前生效来源、判定方式（参数 / 环境变量 / 交互 / 默认），以及全部可用开关与切换命令。

### 5）回滚到官方前端

```bash
pnpm run build
```

不设任何变量、非交互环境即官方前端；也可以显式执行 `node scripts/fetch-frontend.mjs --official`。

> **CI 与平台自动构建**（GitHub Actions、EdgeOne、Vercel、ESA 等）属于**非交互环境**，不会弹出选择提示，固定走官方前端，因此线上构建永远不会被交互阻塞。需要构建第三方前端时，请显式设置 `FRONTEND_SOURCE=openlist-web`（例如 `pnpm run build:web` 或 `buildCommand` 里带变量）。

> 非法取值（如 `FRONTEND_SOURCE=foo`）会**直接报错并列出可选值**，以非 0 退出码终止，不会静默回退到官方前端。

---

## 3. 用法 A：本仓库构建期切换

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

## 4. 用法 B：已部署 Go 版 OpenList 的一键脚本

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

## 5. 更新、切回原版与其他参数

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

## 6. OpenWrt

用 `opkg` / `apk` 安装的 OpenList：

- 数据目录通常在 `/etc/openlist`（`config.json` 与 `dist_dir` 都相对这里）；
- 重启服务用 `/etc/init.d/openlist restart`；
- 需要 **root 权限** 执行（`sudo` 或直接 root shell）；
- 注意只读根文件系统（overlay / squashfs）场景：确认 `/etc/openlist` 位于可写分区（overlay 上），否则安装会失败；必要时把数据目录指到可写路径（如 `/mnt/...`）后再执行脚本。

---

## 7. 已知限制

- **页内切换按钮的位置依赖 DOM 探测**：按钮会被插到「主题 / 暗夜切换」按钮的左侧，若某次前端改版改了该按钮的
  DOM 结构或 aria-label/class，探测会失败，按钮降级为**右上角悬浮按钮**（功能不受影响，只是位置不同）。
- **两套前端共享同域 cookie**：官方前端与 openlist-web 的登录 cookie 同名，切换后建议**重新登录**一次。
- openlist-web 产物若缺少 `/public/init_status` 与 `/@init`，**首次初始化向导不可用**：全新部署请先用官方前端完成管理员初始化，再切到 openlist-web。本仓库在 openlist-web 模式下会打印警告但不会中断构建。
- **不要为第三方前端配置 `ASSET_URLS`**：该变量指向官方 CDN 上的官方产物，哈希与 openlist-web 不一致，会导致静态资源 404。切换前请清空。
- 前端必须与后端 **同源部署**，`VITE_API_URL` 应为 `"/"`。

---

## 8. 与本仓库的关系

本仓库对前端只做「来源选择 + 双前端同域共存」，不改后端业务逻辑：

- 不修改任何后端 API、路由（`src/` 内代码保持原样）；
- `middleware.js` 仅在原有 SPA 兜底基础上增加「按 cookie `oe_frontend` 选择壳文件」的分流；
- `edgeone.json` 仅新增 `/web-assets/*`、`/web-static/*` 的缓存头，`rewrites` / `buildCommand` / `outputDirectory` 不变；
- 默认构建流程 `pnpm run build` 现在产出双前端（官方前端为默认页），openlist-web 获取失败时自动退化为
  只有官方前端，不会让构建失败。
