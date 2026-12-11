/**
 * 双前端构建：官方前端（默认页）+ openlist-web（/web/ 下，页内可切换）。
 *
 * 产物布局（dist/ 由两步拼装，顺序不可颠倒）：
 *
 *   dist/
 *   ├── index.html          # 官方前端壳（默认页）+ 切换按钮
 *   ├── assets/ static/ images/ streamer/            # 官方前端资源
 *   ├── web/index.html      # openlist-web 壳 + 切换按钮
 *   └── web-assets/ web-static/ web-images/ web-streamer/   # 新前端资源
 *
 * 为什么新前端资源目录在 dist/ 根而不是 dist/web/ 下：产物里的资源引用是
 * 「站点根绝对路径」语义（`b + '/' + assets/xxx.js`），浏览器一律从根解析，
 * 因此目录必须落在 dist/web-assets/；dist/web/ 只放壳文件，否则
 * /web-assets/... 会 404。同理，壳文件里的 `assets/` 前缀必须改写成
 * `web-assets/`，否则两套前端会抢同一批文件名（哈希不同 → 谁后构建谁生效）。
 *
 * 失败语义（两道明确不同的处置，不允许静默互换）：
 *   - 官方前端获取失败 → **非 0 退出**。官方前端是默认页面，缺了它整站没有可用
 *     界面，静默跳过会部署出一个打不开的站点。
 *   - openlist-web 获取失败 → 打印显式警告，**退出码 0**，且不生成 dist/web、
 *     不注入按钮。它是可选的第二套前端，任何下载/校验问题（Release 被删、镜像
 *     未同步、SHA256 不匹配）都不应阻断官方前端的正常发布。
 *
 * 用法：
 *   node scripts/build-frontends.mjs            # 等价的 pnpm run build:dual
 *   FRONTEND_VERSION=v0.1.0 node scripts/build-frontends.mjs   # 固定 openlist-web tag
 *   FRONTEND_WEB_VERSION=v0.1.0 node scripts/build-frontends.mjs
 *   FRONTEND_MIRROR=https://mirror.example/ node scripts/build-frontends.mjs
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { downloadOpenlistWebDist } from "./frontend-openlist-web.mjs"
import {
  INJECT_MARKER,
  countInjections,
  injectSwitchButton,
  removeSwitchButton,
  switchOptionsFor,
} from "./frontend-switch-snippet.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 始终以仓库根目录为基准（无论从哪个 cwd 调用）
const ROOT = path.resolve(__dirname, "..")
const DIST = path.join(ROOT, "dist")
const WEB_SHELL_DIR = path.join(DIST, "web")

/**
 * 顶层目录前缀映射：上游目录名 -> 部署后的目录名。
 *
 * 为什么逐个目录加 `web-` 前缀而不是整体放进 /web/：产物里的引用形如
 * `/assets/index-xxx.js`（根绝对路径），只有把目录名本身改名，才能让浏览器
 * 从 `/web-assets/...` 命中。保留 `static/ images/ streamer/` 的对应关系，
 * 是因为 openlist-web 与官方前端目录结构一致，改名规则一一对应即可。
 */
const DIR_MAP = {
  assets: "web-assets",
  static: "web-static",
  images: "web-images",
  streamer: "web-streamer",
}

/** 参与前缀改写的文本类文件（二进制/字体/图片一律跳过，避免破坏内容）。 */
const TEXT_EXT = new Set([
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".json",
  ".webmanifest",
  ".svg",
  ".xml",
  ".txt",
])

/**
 * 判断 `dir/` 的这次出现是否该被改写。
 *
 * 只接受两种位置（其余一律原样保留，宁可漏改也不误伤）：
 *   1. 根绝对路径：`/assets/x.js` —— 前一个字符是 `/` 且再往前不是 `/`、
 *      也不是 hostname 的延续（`https://cdn.com/assets/`、`//cdn/assets/`、
 *      `x.com/assets/` 都会被排除）。
 *   2. 引号紧跟的裸路径：`"assets/x.js"` —— openlist-web 的壳用
 *      `b + '/' + f` 拼基址，产物里写的就是 `"assets/index-xxx.js"`。
 *
 * 明确排除：
 *   - 绝对 URL / 协议相对 URL（改了就指向别站或不存在的路径）；
 *   - 显式相对路径 `./assets/`、`../assets/`（前一个字符是 `.`）。
 */
function isRewritableRef(text, idx) {
  const prev = idx > 0 ? text[idx - 1] : ""
  if (prev === "/") {
    if (idx < 2) return true
    const before = text[idx - 2]
    // `//assets/...`：协议相对 URL 的 host 段
    if (before === "/") return false
    // `https://cdn.com/assets/...`、`x.com/assets/...`：URL 路径段
    if (/[A-Za-z0-9._~%-]/.test(before)) return false
    return true
  }
  if (prev === "") return true
  // 引号紧跟（HTML/JS 字符串里的裸相对路径）。模板反引号同样按字符串处理。
  return prev === '"' || prev === "'" || prev === "`"
}

/**
 * 把文本里的 `assets/` 等目录引用改写成 `web-assets/` 等。
 *
 * @returns {{ text: string, hits: number }}
 */
function rewriteDirRefs(text, from, to) {
  const needle = `${from}/`
  let out = ""
  let cursor = 0
  let hits = 0
  for (;;) {
    const idx = text.indexOf(needle, cursor)
    if (idx < 0) {
      out += text.slice(cursor)
      break
    }
    out += text.slice(cursor, idx)
    if (isRewritableRef(text, idx)) {
      out += `${to}/`
      hits += 1
    } else {
      out += needle
    }
    cursor = idx + needle.length
  }
  return { text: out, hits }
}

/** 递归列出目录下所有文件（绝对路径）。 */
function walk(dir) {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(full))
    else if (entry.isFile()) files.push(full)
  }
  return files
}

/**
 * 原地改写暂存目录里所有文本文件的目录前缀，并返回命中统计。
 *
 * 命中数为 0 是明确的异常信号：说明上游产物结构变了（比如资源改放 assets/ 之外的
 * 位置），此时资源会 404，必须让人看见，因此打印警告。
 */
function rewriteStagedDist(stagedDir) {
  const stats = {}
  for (const from of Object.keys(DIR_MAP)) stats[from] = 0
  for (const file of walk(stagedDir)) {
    if (!TEXT_EXT.has(path.extname(file).toLowerCase())) continue
    const original = fs.readFileSync(file, "utf-8")
    let text = original
    for (const [from, to] of Object.entries(DIR_MAP)) {
      const res = rewriteDirRefs(text, from, to)
      text = res.text
      stats[from] += res.hits
    }
    if (text !== original) fs.writeFileSync(file, text)
  }
  return stats
}

/**
 * 把暂存目录装配进 dist/：顶层目录改名后放 dist/ 根，其余文件放 dist/web/。
 */
function installStagedDist(stagedDir) {
  fs.rmSync(WEB_SHELL_DIR, { recursive: true, force: true })
  fs.mkdirSync(WEB_SHELL_DIR, { recursive: true })

  for (const entry of fs.readdirSync(stagedDir, { withFileTypes: true })) {
    const from = path.join(stagedDir, entry.name)
    const mapped = Object.hasOwn(DIR_MAP, entry.name) && entry.isDirectory()
    const dest = mapped ? path.join(DIST, DIR_MAP[entry.name]) : path.join(WEB_SHELL_DIR, entry.name)
    if (mapped) fs.rmSync(dest, { recursive: true, force: true })
    fs.cpSync(from, dest, { recursive: true })
  }
}

/** 官方前端：交给既有链路（含 npm registry / 本地仓库 / SHA 校验等全部逻辑）。 */
function buildOfficialFrontend() {
  console.log("[build-frontends] 1/3 获取官方前端（默认页）...")
  try {
    execFileSync(process.execPath, [path.join(__dirname, "fetch-frontend.mjs"), "--official"], {
      cwd: ROOT,
      stdio: "inherit",
    })
  } catch (err) {
    console.error(
      "[build-frontends] 官方前端获取失败。官方前端是默认页面，缺失会导致整站无法打开，构建中止。",
    )
    throw err
  }
}

/**
 * openlist-web：下载 → 校验 → 前缀改写 → 装配到 dist/web + dist/web-*。
 *
 * 任何一步失败都只警告并返回 false（调用方保持退出码 0），同时清掉可能残留的
 * dist/web 与 dist/web-*，保证「没有按钮就没有对应的 cookie 目标」这一不变式。
 */
async function buildWebFrontend() {
  console.log("[build-frontends] 2/3 获取 openlist-web（第二套前端）...")

  // FRONTEND_VERSION 是两条链路共用的变量名：官方前端要 npm 版本号（4.2.6），
  // openlist-web 要 Release tag（v0.1.0）。若用户只填了官方版本号，直接拿它当 tag
  // 会必然 404 并静默退化成单前端，因此这里优先用 FRONTEND_WEB_VERSION；
  // 未设置时只有「看起来像 tag」（以 v 开头）才复用 FRONTEND_VERSION。
  const savedVersion = process.env.FRONTEND_VERSION
  const webVersion = (process.env.FRONTEND_WEB_VERSION || "").trim()
  if (webVersion) process.env.FRONTEND_VERSION = webVersion
  else if (savedVersion && !/^v/i.test(savedVersion.trim())) delete process.env.FRONTEND_VERSION

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlist-web-dual-"))
  const staged = path.join(tmp, "dist")
  try {
    const { version } = await downloadOpenlistWebDist({ destDir: staged })

    const stats = rewriteStagedDist(staged)
    if (stats.assets === 0) {
      console.warn(
        "[build-frontends] 警告：未在 openlist-web 产物里找到任何 assets/ 引用（命中 0 次）；" +
          "上游目录结构可能已变化，/web-assets/ 可能 404，请检查产物",
      )
    }
    console.log(
      `[build-frontends] 前缀改写命中：${Object.entries(stats)
        .map(([from, n]) => `${from}→${DIR_MAP[from]} ${n}`)
        .join("，")}`,
    )

    installStagedDist(staged)

    const shell = path.join(WEB_SHELL_DIR, "index.html")
    if (!fs.existsSync(shell)) throw new Error("暂存产物缺少 index.html")
    const injected = injectSwitchButton(fs.readFileSync(shell, "utf-8"), switchOptionsFor("web"))
    fs.writeFileSync(shell, injected)

    if (/\/assets\//.test(injected)) {
      throw new Error("dist/web/index.html 里仍存在 /assets/ 引用（前缀改写未覆盖壳文件）")
    }
    console.log(`[build-frontends] ✓ openlist-web ${version} → dist/web（资源在 dist/web-*）`)
    return true
  } catch (err) {
    console.warn(
      `[build-frontends] 警告：openlist-web 获取失败，本次部署仅包含官方前端（退出码仍为 0）。原因：${
        err?.message || err
      }`,
    )
    cleanWebArtifacts()
    return false
  } finally {
    if (webVersion) process.env.FRONTEND_VERSION = savedVersion ?? ""
    else if (savedVersion !== undefined) process.env.FRONTEND_VERSION = savedVersion
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * 清理 web 侧产物，避免「壳文件在、资源不在」或反之的中间态。
 *
 * 关键不变式：切换按钮只在 dist/web 就位时注入。若某次构建失败却留着旧的
 * dist/web，用户点了按钮会把 cookie 置为 web 却拿到 404（middleware 读不到
 * 文件系统，无法判断本次构建是否真的带了第二套前端）。
 */
function cleanWebArtifacts() {
  fs.rmSync(WEB_SHELL_DIR, { recursive: true, force: true })
  for (const dir of Object.values(DIR_MAP)) {
    fs.rmSync(path.join(DIST, dir), { recursive: true, force: true })
  }
}

/** 给官方壳注入按钮；同时校验 dist 关键结构。 */
function injectOfficialShell() {
  const shell = path.join(DIST, "index.html")
  if (!fs.existsSync(shell)) {
    throw new Error("dist/index.html 不存在：官方前端未正确安装")
  }
  const html = fs.readFileSync(shell, "utf-8")
  fs.writeFileSync(shell, injectSwitchButton(html, switchOptionsFor("official")))
}

function verify(hasWeb) {
  console.log("[build-frontends] 3/3 校验产物...")
  const official = fs.readFileSync(path.join(DIST, "index.html"), "utf-8")
  const oc = countInjections(official)
  if (!oc.ok) {
    throw new Error(
      `dist/index.html 注入异常（marker=${oc.markers}, script=${oc.scripts}），期望各 1 处`,
    )
  }
  if (!official.includes(INJECT_MARKER)) throw new Error("dist/index.html 缺少注入标记")

  if (hasWeb) {
    const webShell = path.join(WEB_SHELL_DIR, "index.html")
    if (!fs.existsSync(webShell)) throw new Error("dist/web/index.html 缺失")
    const web = fs.readFileSync(webShell, "utf-8")
    const wc = countInjections(web)
    if (!wc.ok) {
      throw new Error(
        `dist/web/index.html 注入异常（marker=${wc.markers}, script=${wc.scripts}），期望各 1 处`,
      )
    }
    const assetsDir = path.join(DIST, DIR_MAP.assets)
    const assetCount = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).length : 0
    if (assetCount === 0) throw new Error(`dist/${DIR_MAP.assets} 不存在或为空`)
    console.log(
      `[build-frontends] ✓ 双前端就绪（dist/${DIR_MAP.assets} ${assetCount} 个文件，两壳各 1 处注入）`,
    )
  } else {
    console.log("[build-frontends] ✓ 仅官方前端（未注入切换入口，无 dist/web）")
  }
}

async function main() {
  fs.mkdirSync(DIST, { recursive: true })
  // 官方前端先跑：fetch-frontend 的 replaceDist 会整体重建 dist/，
  // 顺序反了会把它刚刚装配好的 dist/web 一起删掉。
  buildOfficialFrontend()
  const hasWeb = await buildWebFrontend()
  injectOfficialShell()
  verify(hasWeb)

  const marker = path.join(ROOT, ".cache", "frontend-source.json")
  if (!fs.existsSync(marker)) {
    fs.mkdirSync(path.dirname(marker), { recursive: true })
    fs.writeFileSync(
      marker,
      `${JSON.stringify(
        {
          source: hasWeb ? "official+openlist-web" : "official",
          origin: "build-frontends",
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    )
  }
}

try {
  await main()
} catch (err) {
  console.error("[build-frontends] Failed:", err?.message || err)
  process.exit(1)
}
