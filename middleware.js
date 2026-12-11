// EdgeOne Makers 边缘中间件：SPA 路由回退
//
// cloud-functions/[[default]].js（构建产物，见 scripts/build-edge.mjs）是根级
// catch-all，会接管所有未命中静态文件的
// 请求（包括 /add、/@manage/* 等前端路由），而 Node 函数内没有 ASSETS 绑定，
// Hono 兜底只能返回 404 —— 这就是「访问 /add 404 后整站打不开」的原因。
// 此中间件在边缘层先行拦截：浏览器导航请求（Accept: text/html）且不属于
// 后端路径时，透明改写为 /index.html，由静态 CDN 直接返回页面壳；
// /api、/d、/p、/sd、/health 等后端路径照常放行到云函数。
//
// 注意：EdgeOne 的 middleware 属于轻量中间件，context 仅提供
// request / next / redirect / rewrite / geo / clientIp，**没有 env**，
// 因此无法访问 KV 或环境变量。KV 代理请使用 functions/ 目录下的
// Edge Functions（见 functions/kv-get 等），那里才具备 KV 能力。
// EdgeOne 约定 middleware.js 需显式导出 config 声明匹配范围；缺失时 CLI
// 报「Could not find config in middleware file, using defaults」并回退
// 默认 matcher。这里显式声明与默认值一致的 /:path*，消除警告并锁定行为。
export const config = {
  matcher: [{ source: "/:path*" }],
}

/** 解析 cookie 头里的单个键（不引第三方解析器：中间件跑在边缘，越轻越好）。 */
function readCookie(cookieHeader, name) {
  if (!cookieHeader) return ""
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=")
    if (idx < 0) continue
    if (part.slice(0, idx).trim() !== name) continue
    return decodeURIComponent(part.slice(idx + 1).trim())
  }
  return ""
}

export function middleware(context) {
  const { request, next, rewrite } = context
  const { pathname } = new URL(request.url)
  const accept = request.headers.get("accept") || ""

  const isBackend =
    pathname === "/health" || /^\/(api|d|p|sd|kv-get|kv-put|kv-delete|kv-list)(\/|$)/.test(pathname)

  // 直接访问壳文件本身（/index.html、/web/index.html）时不再改写：
  // 否则显式打开 /web/index.html 会被改写成官方壳（或自身自指），
  // 让「检查 /web/index.html 可访问」这类自检失真。
  const isShellFile = pathname === "/index.html" || pathname === "/web/index.html"

  if (
    !isBackend &&
    !isShellFile &&
    (request.method === "GET" || request.method === "HEAD") &&
    accept.includes("text/html")
  ) {
    // 为什么需要按 cookie 分流：双前端构建把 openlist-web 放在 /web/ 下，两套
    // 产物共享同一个域名与同一个入口路径（/ 以及 /add、/@manage 等前端路由）。
    // 静态站点没法按「用户偏好」返回不同文件，只能靠壳文件区分：官方前端用
    // /index.html，openlist-web 用 /web/index.html，中间件在这里决定返回哪个。
    // 页面内的切换按钮写 cookie oe_frontend 后 reload，即完成一次「热切换」。
    //
    // 为什么读 cookie 而不是环境变量/配置：EdgeOne 的 middleware context 只有
    // request / next / redirect / rewrite / geo / clientIp，**没有 env**，
    // 无法访问 KV 或环境变量；cookie 是随每个导航请求一起发来的请求头，也是
    // 边缘层唯一能拿到的用户选择。
    //
    // 注意：中间件读不到文件系统，无法判断本次构建是否真的带了 openlist-web。
    // 若某次构建 openlist-web 下载失败（dist/web 不存在），而浏览器仍留着
    // oe_frontend=web 的旧 cookie，该用户会拿到 404 —— 删除这条 cookie 即可恢复
    // 官方前端。正常流程不会进入该状态：构建脚本只在 dist/web 就位时才注入
    // 切换按钮，用户无从把 cookie 置为 web。
    const cookieFrontend = readCookie(
      request.headers.get("cookie") || "",
      "oe_frontend",
    )
    return rewrite(cookieFrontend === "web" ? "/web/index.html" : "/index.html")
  }

  return next()
}
