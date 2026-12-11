/**
 * 从第三方前端 openlist-web 获取预构建 dist 产物并落到仓库 dist/。
 *
 * 为什么单独成文件：openlist-web（FlintyLemming/openlist-web）是社区维护的纯前端
 * 替换方案，产物发布在 GitHub Release 里（预构建 tar.gz + SHA256SUMS.txt），与
 * 官方 @openlist-frontend/* npm 包没有关系。它既没有官方版本号（stampFrontendVersion
 * 会戳出错误的 CDN 版本），也不保证包含 Worker 初始化协议，因此下载/校验/解压
 * 逻辑独立存放，只由 FRONTEND_SOURCE=openlist-web 显式启用，默认构建流程不受影响。
 *
 * 为什么必须校验 SHA256：官方链路走 npm registry（内容寻址 + TLS + 包签名），
 * 这里直接拉第三方 Release 压缩包。校验失败必须硬失败（绝不静默降级回官方前端），
 * 否则会部署出一个哈希对不上、静态资源 404 的前端。SHA256SUMS.txt 拉不到同样视为
 * 失败——没有校验和等于不校验。
 *
 * 用法：
 *   node scripts/frontend-openlist-web.mjs
 *   FRONTEND_VERSION=v0.1.0 node scripts/frontend-openlist-web.mjs
 *   FRONTEND_MIRROR=https://mirror.example/ node scripts/frontend-openlist-web.mjs
 */

import { execSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 始终以仓库根目录为基准（无论从哪个 cwd 调用）
const ROOT = path.resolve(__dirname, "..")
const DEST = path.join(ROOT, "dist")

const REPO = process.env.FRONTEND_WEB_REPO || "FlintyLemming/openlist-web"
const ASSET = "openlist-web-dist.tar.gz"
const SUMS = "SHA256SUMS.txt"

/** 镜像前缀统一补齐结尾斜杠：镜像服务要求「前缀 + 完整 https://github.com/...」。 */
function mirrorPrefix() {
  const raw = (process.env.FRONTEND_MIRROR || "").trim()
  if (!raw) return ""
  return raw.endsWith("/") ? raw : `${raw}/`
}

/**
 * Release 资产地址。
 *
 * 未指定 tag 时直接走 releases/latest/download 固定路径：GitHub 会 302 到最新
 * 版本，省掉一次 API 请求（API 在镜像/匿名限流下更容易失败）。
 */
function releaseAssetUrl(version, name) {
  const ref = version ? `download/${encodeURIComponent(version)}` : "latest/download"
  return `${mirrorPrefix()}https://github.com/${REPO}/releases/${ref}/${name}`
}

/** fetch 流式落盘：前端产物约几十 MB，不整块读进内存。 */
async function download(url, file) {
  console.log(`  Downloading: ${url}`)
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok || !res.body) {
    throw new Error(`download failed: HTTP ${res.status} ${url}`)
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file))
}

/** 计算文件 sha256（同为流式，避免大文件占内存）。 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256")
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
  })
}

/**
 * 从 SHA256SUMS.txt 里取出目标文件的摘要。
 *
 * 兼容 `sum  file` 与 `sum *file`（GNU coreutils 二进制模式）两种格式，以及
 * 带目录前缀（如 `./dist/x.tar.gz`）的记录。
 */
function expectedHash(sumsText, name) {
  for (const line of sumsText.split(/\r?\n/)) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (!m) continue
    const file = m[2].trim().replace(/^\.\//, "")
    if (file === name || file.endsWith(`/${name}`)) return m[1].toLowerCase()
  }
  return ""
}

/**
 * 解压 tar.gz。
 *
 * 与 fetch-frontend.mjs 的取舍一致：用系统 tar（Node 内置无解压能力），并且以
 * 解压目录为 cwd 传相对路径 —— Windows 上 tar 会把绝对路径里的盘符冒号当成
 * 远程主机（"Cannot connect to C: resolve failed"）。
 */
function extract(tarRelPath, cwd) {
  execSync(`tar -xzf "${tarRelPath}"`, { cwd, stdio: "inherit" })
}

/**
 * 定位包含 index.html 的产物根。
 *
 * Release 包可能多套一层顶层目录（tar czf 打包时的常见习惯），因此只剥离
 * 「解压目录下唯一子目录」这一层；再兜底找一层子目录里的 index.html。
 */
function resolveDistRoot(dir) {
  if (fs.existsSync(path.join(dir, "index.html"))) return dir
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const dirs = entries.filter((entry) => entry.isDirectory())
  if (entries.length === 1 && dirs.length === 1) {
    const only = resolveDistRoot(path.join(dir, dirs[0].name))
    if (only) return only
  }
  for (const entry of dirs) {
    const full = path.join(dir, entry.name)
    if (fs.existsSync(path.join(full, "index.html"))) return full
  }
  return ""
}

/**
 * 把 dist/static/manifest.json 复制到 dist/manifest.json。
 *
 * 与 fetch-frontend.mjs 的 copyManifestToRoot 保持一致：前端 #162 起 index.html
 * 引用 /manifest.json，而产物文件仍在 /static/manifest.json。纯静态部署没有
 * Go 版那条例行动态路由，必须在构建期把文件补到链接指向的位置，否则 PWA
 * 解析失败（或落到 SPA 兜底返回 HTML）。
 */
function copyManifestToRoot() {
  const src = path.join(DEST, "static", "manifest.json")
  const dest = path.join(DEST, "manifest.json")
  try {
    if (!fs.existsSync(src) || fs.existsSync(dest)) return
    fs.copyFileSync(src, dest)
    console.log("  Copied static/manifest.json -> manifest.json")
  } catch (err) {
    console.warn(`  [openlist-web] copy manifest.json skipped: ${err?.message || err}`)
  }
}

/** 清空并替换仓库 dist/。 */
function installToDist(src) {
  console.log(`  Copying openlist-web dist: ${src} -> ${DEST}`)
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.cpSync(src, DEST, { recursive: true })
  copyManifestToRoot()
  console.log(`✓ openlist-web dist ready (${DEST})`)
}

/**
 * 下载 + 校验 + 解压 openlist-web 的预构建 dist，返回解压出的产物根目录。
 *
 * 调用方负责在 finally 中删除返回的 tmp 目录。抽成独立函数是为了让
 * scripts/build-frontends.mjs 能复用「下载 + SHA256 校验」能力而不落 dist/
 * （双前端构建需要先暂存、做 /web 前缀隔离，再复制到 dist/web/）。
 *
 * @returns {Promise<{ src: string, version: string, tmp: string }>}
 */
async function prepareOpenlistWebDist() {
  const version = (process.env.FRONTEND_VERSION || "").trim()
  const label = version || "latest"
  console.log(`[openlist-web] Source: ${REPO} (${label})`)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlist-web-dist-"))
  const dl = path.join(tmp, "dl")
  const unpack = path.join(tmp, "unpack")
  fs.mkdirSync(dl, { recursive: true })
  fs.mkdirSync(unpack, { recursive: true })
  try {
    const tarFile = path.join(dl, ASSET)
    const sumsFile = path.join(dl, SUMS)
    await download(releaseAssetUrl(version, ASSET), tarFile)
    // 摘要文件失败必须抛错，不允许「拿不到校验和就跳过校验」
    await download(releaseAssetUrl(version, SUMS), sumsFile)

    const want = expectedHash(fs.readFileSync(sumsFile, "utf-8"), ASSET)
    if (!want) {
      throw new Error(`${SUMS} 中未找到 ${ASSET} 的校验和，拒绝安装`)
    }
    const actual = await sha256File(tarFile)
    if (actual !== want) {
      throw new Error(`SHA256 校验失败：${ASSET} 期望 ${want}，实际 ${actual}`)
    }
    console.log(`[openlist-web] SHA256 verified (${actual.slice(0, 12)}…)`)

    extract(`../dl/${ASSET}`, unpack)
    const src = resolveDistRoot(unpack)
    if (!src) {
      throw new Error(`解压后未找到 index.html（产物不完整）: ${unpack}`)
    }
    return { src, version: label, tmp }
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw err
  }
}

/**
 * 只下载 openlist-web 产物到指定目录（不碰 dist/）。
 *
 * 双前端构建（scripts/build-frontends.mjs）用它把产物落到临时暂存目录，
 * 之后做 /web-assets/ 等前缀隔离，再复制进 dist/web/。目标目录存在时先清空。
 *
 * @param {{ destDir: string }} options
 * @returns {Promise<{ version: string, dist: string }>}
 */
export async function downloadOpenlistWebDist(options = {}) {
  const destDir = options.destDir ? path.resolve(options.destDir) : ""
  if (!destDir) throw new Error("downloadOpenlistWebDist: destDir 不能为空")

  const prepared = await prepareOpenlistWebDist()
  try {
    fs.rmSync(destDir, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(destDir), { recursive: true })
    console.log(`  Staging openlist-web dist: ${prepared.src} -> ${destDir}`)
    fs.cpSync(prepared.src, destDir, { recursive: true })
    return { version: prepared.version, dist: destDir }
  } finally {
    fs.rmSync(prepared.tmp, { recursive: true, force: true })
  }
}

/**
 * 下载并安装 openlist-web 预构建 dist。
 *
 * @param {{ install?: (src: string) => void }} [options]
 *   install：接管「复制到 dist」这一步。fetch-frontend.mjs 传入自己的 replaceDist
 *   （并关闭官方版本戳），以共享 manifest / crossorigin 等一致性处理；不传时
 *   本模块自行安装，便于单独运行本脚本排查问题。
 * @returns {Promise<{ version: string, dist: string }>}
 */
export async function fetchOpenlistWebDist(options = {}) {
  const prepared = await prepareOpenlistWebDist()
  try {
    if (typeof options.install === "function") {
      options.install(prepared.src)
    } else {
      installToDist(prepared.src)
    }
    console.log(`[openlist-web] Product: ${DEST}`)
    return { version: prepared.version, dist: DEST }
  } finally {
    fs.rmSync(prepared.tmp, { recursive: true, force: true })
  }
}

// 允许直接运行本脚本（等价 FRONTEND_SOURCE=openlist-web 的 fetch 步骤）
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await fetchOpenlistWebDist()
  } catch (err) {
    console.error("[openlist-web] Failed:", err?.message || err)
    process.exit(1)
  }
}
