/**
 * 前端来源解析（official | openlist-web）与来源标记读写。
 *
 * 为什么要单独成文件：前端来源现在有三个入口——构建脚本（fetch-frontend）、
 * 构建期日志（build-edge）、以及用户手动自查（frontend:current）。三处必须用
 * 同一套判定规则，否则「提示说 openlist-web、实际拉的是官方」这类静默错配无法
 * 排查。因此把优先级、取值归一化、交互提示集中在这里，其余脚本只消费结果。
 *
 * 判定优先级（高 -> 低）：
 *   1. CLI 参数：--source=openlist-web / --source openlist-web / --official /
 *      --openlist-web / --ask（强制交互）/ --no-ask（禁止交互）
 *   2. 环境变量 FRONTEND_SOURCE=official | openlist-web（兼容别名 web，
 *      大小写不敏感，下划线/空格视为连字符）
 *   3. 交互提示（仅当 stdin 是 TTY、未设置 CI、且没传 --no-ask）
 *   4. 默认 official
 *
 * 非法取值一律抛错（错误信息列出可选值），由调用方以非 0 退出——绝不静默回退，
 * 否则 CI 里写错变量会悄悄构建出另一个前端。
 *
 * 用法：
 *   node scripts/frontend-source.mjs              # 自查当前来源（默认不交互）
 *   node scripts/frontend-source.mjs --ask        # 强制交互选择
 *   FRONTEND_SOURCE=openlist-web node scripts/frontend-source.mjs
 */

import fs from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 始终以仓库根目录为基准（无论从哪个 cwd 调用）
const ROOT = path.resolve(__dirname, "..")

/** 来源标记：构建期由 fetch-frontend 写、build-edge 读，用于回显来源。 */
const MARKER_FILE = path.join(ROOT, ".cache", "frontend-source.json")

/** 受支持的来源取值。 */
export const FRONTEND_SOURCES = ["official", "openlist-web"]

const LABELS = {
  official: "官方 OpenList-Frontend",
  "openlist-web": "openlist-web 第三方前端",
}

/** 可选值清单（错误信息与自查处共用）。 */
const CHOICES_TEXT =
  "official（官方 OpenList-Frontend）、openlist-web（openlist-web 第三方前端，兼容别名 web；大小写与下划线不敏感）"

/** 判定方式的中文说明（日志里统一用它，避免各处措辞不一致）。 */
export function describeOrigin(origin) {
  switch (origin) {
    case "cli":
      return "命令行参数"
    case "env":
      return "环境变量 FRONTEND_SOURCE"
    case "prompt":
      return "交互选择"
    case "default":
      return "默认值"
    default:
      return origin ? String(origin) : "未知"
  }
}

/**
 * 取值归一化：大小写不敏感，下划线/连续空白转连字符，并兼容别名 web。
 * 返回归一化后的字符串（可能仍非法，由调用方校验）。
 */
function normalizeSource(raw) {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
  if (!value) return ""
  if (value === "web" || value === "openlist-web") return "openlist-web"
  if (value === "official") return "official"
  return value
}

/** 非法取值的统一错误：必须列出可选值，且被 fetch-frontend 的 catch 识别。 */
function invalidSourceError(raw) {
  const shown = String(raw ?? "").trim() || "(空)"
  return new Error(`无效的前端来源：${shown}；可选值：${CHOICES_TEXT}`)
}

/** 归一化并校验，非法即抛错。 */
function requireSource(raw, from) {
  const source = normalizeSource(raw)
  if (!FRONTEND_SOURCES.includes(source)) {
    const err = invalidSourceError(raw)
    err.message = `${err.message}（来自 ${from}）`
    throw err
  }
  return source
}

/**
 * 解析 CLI 参数。
 * 只认本模块关心的开关，其余参数忽略（脚本可能被别的命令行复用）。
 */
function parseArgs(argv) {
  const result = { source: "", ask: false, noAsk: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--ask") {
      result.ask = true
      continue
    }
    if (arg === "--no-ask") {
      result.noAsk = true
      continue
    }
    if (arg === "--official") {
      result.source = "official"
      continue
    }
    if (arg === "--openlist-web") {
      result.source = "openlist-web"
      continue
    }
    if (arg.startsWith("--source=")) {
      result.source = requireSource(arg.slice("--source=".length), "--source")
      continue
    }
    if (arg === "--source") {
      const next = argv[i + 1]
      // 缺值时 next 为 undefined 或另一个开关，归一化后必然非法 -> 抛错
      result.source = requireSource(next, "--source")
      i += 1
    }
  }
  return result
}

/** CI 判定：非空且不为 0/false 视为 CI。 */
function isCI() {
  const value = String(process.env.CI ?? "").trim().toLowerCase()
  return value !== "" && value !== "0" && value !== "false"
}

/** 交互条件：强制 --ask 时不再看 TTY；否则要求 stdin 是 TTY 且非 CI。 */
function shouldPrompt(ask, noAsk) {
  if (noAsk) return false
  if (ask) return true
  return Boolean(process.stdin.isTTY) && !isCI()
}

const PROMPT_TEXT =
  "选择前端来源：\n" +
  "  1) 官方 OpenList-Frontend（默认，回车即选）\n" +
  "  2) openlist-web（第三方前端）\n" +
  "请输入序号 [1]: "

/**
 * 交互选择。无法识别时重问一次，仍失败则取 official 并说明。
 * 返回 "official" | "openlist-web"。
 *
 * 用 readline 的异步迭代器而不是 rl.question：question 在 stdin 提前 EOF
 * （管道 / Ctrl-D）时永远不 resolve，会让顶层 await 悬挂（Node 以退出码 13
 * 结束且没有任何提示）。迭代器能直接拿到 done。
 */
async function promptSource() {
  const rl = createInterface({ input: process.stdin })
  const lines = rl[Symbol.asyncIterator]()
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      process.stdout.write(PROMPT_TEXT)
      const next = await lines.next().catch(() => ({ done: true }))
      if (next.done) {
        console.log("\n未读取到输入，使用官方前端")
        return "official"
      }
      const answer = String(next.value ?? "").trim()
      if (answer === "" || answer === "1") return "official"
      if (answer === "2") return "openlist-web"
      const normalized = normalizeSource(answer)
      if (FRONTEND_SOURCES.includes(normalized)) return normalized
      console.log(
        attempt === 0
          ? `无法识别输入「${answer}」，请重新选择（1 或 2）`
          : `仍无法识别输入「${answer}」，使用默认官方前端`,
      )
    }
    return "official"
  } finally {
    rl.close()
  }
}

/**
 * 解析前端来源。
 *
 * @param {{ argv?: string[] }} [options]
 *   argv：自定义参数列表（默认取 process.argv.slice(2)），便于测试与自查入口。
 * @returns {Promise<{ source: "official" | "openlist-web", origin: "cli" | "env" | "prompt" | "default" }>}
 */
export async function resolveFrontendSource(options = {}) {
  const argv = options.argv || process.argv.slice(2)
  const { source: cliSource, ask, noAsk } = parseArgs(argv)

  // 1. CLI 参数
  if (cliSource) return { source: cliSource, origin: "cli" }

  // 2. 环境变量（非法值直接抛错，绝不回退）
  const envRaw = String(process.env.FRONTEND_SOURCE ?? "").trim()
  if (envRaw) {
    return { source: requireSource(envRaw, "环境变量 FRONTEND_SOURCE"), origin: "env" }
  }

  // 3. 交互提示（TTY + 非 CI + 未禁用）
  if (shouldPrompt(ask, noAsk)) {
    return { source: await promptSource(), origin: "prompt" }
  }

  // 4. 默认 official
  console.log("非交互环境，使用官方前端")
  return { source: "official", origin: "default" }
}

/**
 * 写入来源标记（仓库根 .cache/frontend-source.json）。
 * 标记只用于构建期回显来源，写失败仅警告——缓存目录不可写不应中断构建。
 */
export function writeFrontendSourceMarker(source, origin = "") {
  try {
    fs.mkdirSync(path.dirname(MARKER_FILE), { recursive: true })
    const payload = {
      source,
      origin,
      updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(MARKER_FILE, `${JSON.stringify(payload, null, 2)}\n`)
  } catch (err) {
    console.warn(
      `[frontend-source] 写入来源标记失败（忽略）：${err?.message || err}`,
    )
  }
}

/** 读取来源标记；不存在 / 解析失败 / 取值非法时返回 null。 */
export function readFrontendSourceMarker() {
  try {
    const data = JSON.parse(fs.readFileSync(MARKER_FILE, "utf-8"))
    if (!data || !FRONTEND_SOURCES.includes(data.source)) return null
    return data
  } catch {
    return null
  }
}

/** 清除来源标记（例如本次用的是外部 FRONTEND_DIST，来源未知）。 */
export function clearFrontendSourceMarker() {
  try {
    fs.rmSync(MARKER_FILE, { force: true })
  } catch (err) {
    console.warn(
      `[frontend-source] 清除来源标记失败（忽略）：${err?.message || err}`,
    )
  }
}

// 直接运行：打印当前来源、判定方式、可用开关与切换命令后退出（默认不交互）。
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const argv = process.argv.slice(2)
    // 自查默认不打断用户；显式传 --ask 才交互
    if (!argv.includes("--ask") && !argv.includes("--no-ask")) {
      argv.push("--no-ask")
    }
    const { source, origin } = await resolveFrontendSource({ argv })
    const marker = readFrontendSourceMarker()

    console.log(`当前前端来源：${source}（${LABELS[source]}）`)
    console.log(`判定方式：${describeOrigin(origin)}`)
    if (marker) {
      console.log(
        `上次构建产物标记：${marker.source}（判定方式：${describeOrigin(marker.origin)}，${marker.updatedAt || "时间未知"}）`,
      )
    }
    console.log("可用开关：")
    console.log(
      "  FRONTEND_SOURCE=official|openlist-web   指定前端来源（兼容别名 web）",
    )
    console.log(
      "  FRONTEND_VERSION=<版本>                 前端版本（openlist-web 下为 Release tag，默认 latest）",
    )
    console.log(
      "  FRONTEND_MIRROR=<前缀>                  GitHub 下载加速前缀，如 https://mirror.example/",
    )
    console.log(
      "  FRONTEND_WEB_REPO=<owner/repo>          openlist-web 仓库，默认 FlintyLemming/openlist-web",
    )
    console.log("切换命令：")
    console.log("  pnpm run frontend:pick                  交互选择来源")
    console.log("  pnpm run build:pick                     交互选择 + 完整构建")
    console.log("  pnpm run build:web                      切到 openlist-web（含构建）")
    console.log("  pnpm run build                          回滚官方前端")
    console.log("  详见 docs/openlist-web-frontend.md")
  } catch (err) {
    console.error("[frontend-source] Failed:", err?.message || err)
    process.exit(1)
  }
}
