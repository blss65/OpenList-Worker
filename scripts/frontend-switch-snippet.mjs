/**
 * 页内「前端切换」按钮的代码生成器（同域双前端）。
 *
 * 为什么单独成模块：同一段内联脚本要注入两份壳文件——官方前端
 * `dist/index.html`（切到 openlist-web）与 openlist-web 壳
 * `dist/web/index.html`（切回官方）——只有 CURRENT / TARGET / 文案四个值不同。
 * 生成逻辑集中在这里，避免两份手写脚本漂移，也便于 build-frontends.mjs 与
 * 自检脚本复用同一套「注入标记 / 幂等」规则。
 *
 * 设计要点（与 middleware.js 的分流规则配套）：
 *   1. 按钮优先插在「主题 / 暗夜切换」按钮**右侧**；
 *      探测不到（DOM 改版、选择器不匹配、元素不可见）时降级为右上角固定悬浮，
 *      所以任何页面都能看到入口。
 *   2. 点击写 cookie `oe_frontend=<target>`（`path=/; max-age=31536000; SameSite=Lax`）
 *      后 reload；middleware.js 按该 cookie 决定返回哪个壳文件。
 *      为什么用 cookie 而不是 localStorage：middleware 在边缘层读不到 localStorage，
 *      cookie 是随每个导航请求发来的请求头，也是边缘唯一能拿到的用户选择。
 *   3. 防重复注入：HTML 层用 `<!-- oe-frontend-switch-injected -->` 注释标记 +
 *      `data-oe-frontend-switch` 属性识别既有块（重复构建时先删后插，绝不叠加）；
 *      运行时用 `window.__oeFrontendSwitchInstalled` 兜住同一页面重复执行。
 *   4. 跟随明暗主题：把页面的 `data-theme` / `.dark` / `.light` 归一化为
 *      `oe-fs-dark` / `oe-fs-light` 类，供悬浮形态的 CSS 使用；同时兼容
 *      `prefers-color-scheme`，CSS 变量一律用 currentColor / 半透明灰，避免在白底
 *      页面上出现突兀的深色块。
 *   5. 注入的内联脚本必须能被 `node --check` 通过：生成时统一把可能出现的
 *      `</script` 转成 `<\/script`，否则注入 HTML 后会提前截断脚本
 *      （浏览器把 `</script>` 当结束标签，后面的代码变成页面文本）。
 */

/** HTML 层的注入标记：既用于幂等判断，也便于构建日志 / 自检统计命中数。 */
export const INJECT_MARKER = "<!-- oe-frontend-switch-injected -->"

/** 匹配「标记 + 脚本」整体，用于重复注入时先清空再写入。 */
const BLOCK_RE =
  /<!-- oe-frontend-switch-injected -->\s*<script[^>]*data-oe-frontend-switch="[^"]*"[^>]*>[\s\S]*?<\/script>\s*/g

/**
 * 把内联脚本里可能出现的 `</script` 转义。
 *
 * 为什么必须做：HTML 解析器只在 `<script>` 内部识别 `</script`，一旦命中就结束
 * 脚本；浏览器不会再关心它是否在字符串/正则里。转成 `<\/script` 后 JS 语义不变
 * （`\/` 等价 `/`），但 HTML 解析器不再截断。
 */
function escapeScriptClose(code) {
  return String(code).replace(/<\/script/gi, "<\\/script")
}

/** HTML 属性值转义（文案进 title / aria-label 时用）。 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

/**
 * 生成按钮脚本主体（不含 `<script>` 标签）。
 *
 * @param {{ current: string, target: string, label: string, title: string }} options
 * @returns {string} 可直接放进 `<script>` 的 JS 代码
 */
export function buildSnippet(options = {}) {
  const current = String(options.current || "official")
  const target = String(options.target || "web")
  const label = String(options.label || "切换前端")
  const title = String(options.title || label)

  // 用占位符而非 `${}` 拼接：主体里带正则与模板易混字符，占位替换最不易引入
  // 语法错误，且能被 node --check 直接验证。
  const body = `(function () {
  "use strict";

  // 幂等：同一页面只安装一次（SPA 重复执行内联脚本也不会叠加按钮）
  if (window.__oeFrontendSwitchInstalled) return;
  window.__oeFrontendSwitchInstalled = true;

  var CURRENT = __OE_CURRENT__;
  var TARGET = __OE_TARGET__;
  var LABEL = __OE_LABEL__;
  var TITLE = __OE_TITLE__;
  var COOKIE = "oe_frontend";
  var BUTTON_ID = "oe-frontend-switch";
  var STYLE_ID = "oe-frontend-switch-style";

  // 主题/暗夜切换按钮的候选选择器（按优先级）。两类前端 DOM 结构不同，
  // 官方前端用 aria-label（含中文「暗夜」），openlist-web 用 data-* / class。
  var THEME_SELECTORS = [
    "[data-theme-toggle]",
    "[data-theme-switch]",
    "[class*='theme-switch']",
    "[class*='themeSwitch']",
    "[class*='ThemeSwitch']",
    "[class*='themeToggle']",
    "[class*='ThemeToggle']",
    "[class*='dark-mode']",
    "[class*='darkMode']",
    "[aria-label*='theme' i]",
    "[aria-label*='dark' i]",
    "[aria-label*='light' i]",
    "[aria-label*='暗夜']",
    "[aria-label*='主题']",
    "[title*='theme' i]",
    "[title*='主题']"
  ];

  var DARK_SELECTOR =
    "html.oe-fs-dark,html.dark,html[data-theme='dark'],html[data-color-mode='dark'],html[data-mode='dark']";
  var LIGHT_SELECTOR =
    "html.oe-fs-light,html.light,html[data-theme='light'],html[data-color-mode='light'],html[data-mode='light']";

  var MAX_ATTEMPTS = 20;
  var INTERVAL_MS = 300;
  var FALLBACK_AFTER_MS = 3000;

  var attempts = 0;
  var startedAt = Date.now();
  var timer = 0;
  var observer = null;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var base = "#" + BUTTON_ID + "{";
    var css = "";
    // 基础样式：小圆角胶囊，继承字体与圆角，低存在感
    css += base +
      "box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;" +
      "margin:0 6px;padding:0 10px;height:30px;min-width:0;border-radius:999px;" +
      "border:1px solid rgba(128,128,128,.45);background:rgba(128,128,128,.14);color:inherit;" +
      "font-family:inherit;font-size:12px;line-height:1;font-weight:500;letter-spacing:0;" +
      "white-space:nowrap;text-decoration:none;cursor:pointer;opacity:.92;" +
      "z-index:2147483000;transition:background-color .15s ease,opacity .15s ease;}";
    css += base + "text-transform:none;-webkit-appearance:none;appearance:none;}";
    css += "#" + BUTTON_ID + ":hover{background:rgba(128,128,128,.28);opacity:1;}";
    css += "#" + BUTTON_ID + ":focus-visible{outline:2px solid currentColor;outline-offset:2px;}";
    css += "#" + BUTTON_ID + ":active{transform:scale(.98);}";
    // 降级形态：右上角悬浮（任何页面都能看到）
    css += "#" + BUTTON_ID + ".oe-fs-fixed{" +
      "position:fixed;top:12px;right:12px;left:auto;bottom:auto;margin:0;" +
      "height:30px;border-radius:999px;z-index:2147483647;" +
      "background:rgba(255,255,255,.92);color:#222;border-color:rgba(0,0,0,.18);" +
      "box-shadow:0 2px 10px rgba(0,0,0,.18);}";
    // 明暗跟随：系统偏好 + 页面自身的主题标记（class / data-theme 等）
    css += "@media (prefers-color-scheme:dark){#" + BUTTON_ID + ".oe-fs-fixed{" +
      "background:rgba(32,32,32,.92);color:#eee;border-color:rgba(255,255,255,.22);}}";
    css += DARK_SELECTOR + " #" + BUTTON_ID + ".oe-fs-fixed{" +
      "background:rgba(32,32,32,.92);color:#eee;border-color:rgba(255,255,255,.22);}";
    css += LIGHT_SELECTOR + " #" + BUTTON_ID + ".oe-fs-fixed{" +
      "background:rgba(255,255,255,.92);color:#222;border-color:rgba(0,0,0,.18);}";

    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.appendChild(document.createTextNode(css));
    (document.head || document.documentElement).appendChild(style);
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0 && !el.offsetParent) return false;
    var cs;
    try { cs = window.getComputedStyle(el); } catch (err) { return false; }
    if (!cs) return false;
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    return true;
  }

  function labelMatches(el) {
    var text = "";
    try {
      text = (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("title") || "");
    } catch (err) { return false; }
    return /theme|dark|light|暗夜|主题|明亮|夜间/i.test(text);
  }

  function findThemeToggle() {
    var i;
    var j;
    for (i = 0; i < THEME_SELECTORS.length; i++) {
      var nodes = null;
      try { nodes = document.querySelectorAll(THEME_SELECTORS[i]); } catch (err) { nodes = null; }
      if (!nodes) continue;
      for (j = 0; j < nodes.length; j++) {
        var el = nodes[j];
        if (!el || el.id === BUTTON_ID) continue;
        if (!isVisible(el)) continue;
        return el;
      }
    }
    // 兜底：遍历可交互元素按 aria-label / title 关键字匹配（选择器语法不被支持时也能命中）
    var all = null;
    try {
      all = document.querySelectorAll("button,[role='button'],a,[role='switch']");
    } catch (err) { all = null; }
    if (!all) return null;
    for (i = 0; i < all.length; i++) {
      if (!all[i] || all[i].id === BUTTON_ID) continue;
      if (labelMatches(all[i]) && isVisible(all[i])) return all[i];
    }
    return null;
  }

  function onClick(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    try {
      document.cookie = COOKIE + "=" + TARGET + "; path=/; max-age=31536000; SameSite=Lax";
    } catch (err) {}
    window.location.reload();
  }

  function createButton() {
    var btn = document.createElement("button");
    btn.id = BUTTON_ID;
    btn.type = "button";
    btn.textContent = LABEL;
    btn.title = TITLE;
    btn.setAttribute("aria-label", LABEL);
    btn.setAttribute("data-oe-frontend-switch", TARGET);
    btn.setAttribute("data-oe-frontend-current", CURRENT);
    btn.addEventListener("click", onClick);
    return btn;
  }

  /** 继承原生主题按钮的视觉高度 / 圆角 / 字号，贴近原生按钮外观。 */
  function inheritFrom(btn, ref) {
    try {
      var cs = window.getComputedStyle(ref);
      if (!cs) return;
      if (cs.height && cs.height !== "auto") btn.style.height = cs.height;
      if (cs.borderRadius && cs.borderRadius !== "0px") btn.style.borderRadius = cs.borderRadius;
      if (cs.fontSize) btn.style.fontSize = cs.fontSize;
      if (cs.fontFamily) btn.style.fontFamily = cs.fontFamily;
      if (cs.color) btn.style.color = cs.color;
      // 父容器若是 flex/grid，纵向 margin 会破坏对齐，这里清掉
      btn.style.marginTop = "0";
      btn.style.marginBottom = "0";
    } catch (err) {}
  }

  function clearInlineStyles(btn) {
    btn.style.height = "";
    btn.style.borderRadius = "";
    btn.style.fontSize = "";
    btn.style.fontFamily = "";
    btn.style.color = "";
  }

  /** 插到主题按钮的**右侧**（主题按钮常是最右一个工具栏项，放右边最不遮挡）。 */
  function mountInline(btn, themeBtn) {
    var parent = themeBtn && themeBtn.parentNode;
    if (!parent) return false;
    // themeBtn.nextSibling 可能为 null（主题按钮是父容器最后一个子节点），
    // insertBefore(btn, null) 等价 appendChild，正是我们要的位置。
    var anchor = themeBtn.nextSibling;
    if (btn.parentNode !== parent || anchor !== btn) {
      parent.insertBefore(btn, anchor);
    }
    if (btn.classList.contains("oe-fs-fixed")) btn.classList.remove("oe-fs-fixed");
    btn.classList.add("oe-fs-inline");
    inheritFrom(btn, themeBtn);
    return true;
  }

  function mountFixed(btn) {
    if (!document.body) return false;
    if (btn.parentNode !== document.body) document.body.appendChild(btn);
    if (btn.classList.contains("oe-fs-inline")) btn.classList.remove("oe-fs-inline");
    btn.classList.add("oe-fs-fixed");
    clearInlineStyles(btn);
    return true;
  }

  function isMounted() {
    var btn = document.getElementById(BUTTON_ID);
    return !!(btn && btn.parentNode && document.body && document.body.contains(btn));
  }

  /** 跟随页面的明暗状态打标记，供 fixed 形态的 CSS 使用。 */
  function syncThemeClass() {
    var html = document.documentElement;
    if (!html || !html.classList) return;
    var attr = "";
    try {
      attr = String(
        html.getAttribute("data-theme") ||
        html.getAttribute("data-color-mode") ||
        html.getAttribute("data-mode") ||
        ""
      ).toLowerCase();
    } catch (err) { attr = ""; }
    var known = false;
    var dark = false;
    if (attr) {
      known = true;
      dark = attr.indexOf("dark") >= 0;
    } else if (html.classList.contains("dark")) {
      known = true;
      dark = true;
    } else if (html.classList.contains("light")) {
      known = true;
      dark = false;
    }
    if (!known) return;
    if (dark) {
      html.classList.add("oe-fs-dark");
      html.classList.remove("oe-fs-light");
    } else {
      html.classList.add("oe-fs-light");
      html.classList.remove("oe-fs-dark");
    }
  }

  /** 单次尝试：优先挂到主题按钮右侧，超时后降级为右上角悬浮。 */
  function attempt() {
    if (!document.body) return false;
    syncThemeClass();
    var btn = document.getElementById(BUTTON_ID);
    var themeBtn = findThemeToggle();

    if (themeBtn) {
      var created = false;
      if (!btn) {
        btn = createButton();
        created = true;
      }
      var needMove =
        btn.parentNode !== themeBtn.parentNode || themeBtn.nextSibling !== btn;
      if (needMove) mountInline(btn, themeBtn);
      return created || needMove;
    }

    if (!isMounted() && Date.now() - startedAt >= FALLBACK_AFTER_MS) {
      if (!btn) btn = createButton();
      if (btn.classList.contains("oe-fs-fixed") && btn.parentNode === document.body) return false;
      return mountFixed(btn);
    }
    return false;
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = 0;
      if (attempts >= MAX_ATTEMPTS) {
        // 额度用完：只做一次「按钮是否还在」的兜底检查
        if (!isMounted()) attempt();
        return;
      }
      attempts += 1;
      var changed = attempt();
      // 成功挂载（或位置变化）后重置计数：为后续 SPA 路由重渲染留出额度
      if (changed) attempts = 0;
      if (!isMounted() && attempts < MAX_ATTEMPTS) schedule();
    }, INTERVAL_MS);
  }

  function startObserver() {
    if (typeof MutationObserver !== "function" || !document.body) return;
    try {
      observer = new MutationObserver(function () {
        if (!document.body) return;
        if (attempts >= MAX_ATTEMPTS) {
          // 已达上限但按钮被 SPA 卸载：重置计数再试一轮
          if (!isMounted()) {
            attempts = 0;
            startedAt = Date.now();
            schedule();
          }
          return;
        }
        schedule();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    } catch (err) {}
  }

  function run() {
    try {
      ensureStyle();
      startedAt = Date.now();
      attempt();
      if (!isMounted()) schedule();
      startObserver();
    } catch (err) {}
  }

  if (document.body) {
    run();
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }
  // 页面很慢或脚本先于工具栏渲染时，load 再补一次（IIFE 内已有幂等判断）
  window.addEventListener("load", run);
})();`

  const filled = body
    .replace("__OE_CURRENT__", JSON.stringify(current))
    .replace("__OE_TARGET__", JSON.stringify(target))
    .replace("__OE_LABEL__", JSON.stringify(label))
    .replace("__OE_TITLE__", JSON.stringify(title))

  return escapeScriptClose(filled)
}

/**
 * 生成要注入 HTML 的 `<script>` 标签（含 HTML 属性转义）。
 *
 * `data-oe-frontend-switch` 记录**目标**前端，便于 DevTools 里一眼看出按钮作用，
 * 也是幂等判断与自检脚本定位既有块的锚点。
 */
export function buildScriptTag(options = {}) {
  const target = String(options.target || "web")
  return `<script data-oe-frontend-switch="${escapeHtml(target)}">${buildSnippet(options)}</script>`
}

/**
 * 把按钮注入到 HTML 壳。
 *
 * 幂等语义：先删除既有的「标记 + 脚本」块，再插入一份新的。这样重复执行
 * （build-frontends 重跑、或对已注入的产物再次构建）不会出现两个按钮，
 * 同时保证脚本内容始终与本次生成的版本一致（旧版本残留会被替换掉）。
 *
 * 插入位置：`</body>` 之前（脚本自带 DOMContentLoaded / load / MutationObserver
 * 兜底，放在底部不阻塞首屏）；没有 body 标签时追加到末尾。
 *
 * @param {string} html 原始壳文件内容
 * @param {{ current: string, target: string, label: string, title: string }} options
 * @returns {string} 注入后的 HTML
 */
export function injectSwitchButton(html, options = {}) {
  const source = String(html).replace(BLOCK_RE, "")
  const block = `${INJECT_MARKER}\n${buildScriptTag(options)}\n`
  if (/<\/body>/i.test(source)) {
    return source.replace(/<\/body>/i, (match) => `${block}${match}`)
  }
  const sep = source.endsWith("\n") ? "" : "\n"
  return `${source}${sep}${block}`
}

/**
 * 移除已注入的按钮块（连同标记）。
 *
 * 用途：某次构建 openlist-web 获取失败时，dist/ 可能还留着上一次构建注入的按钮
 * （dist/index.html 由官方前端整体替换，一般不会残留；但 FRONTEND_DIST 复用等
 * 场景可能保留）。切成「只有官方前端」时必须把入口一起撤掉，否则用户点了按钮会
 * 把 cookie 置为 web 却拿到 404 —— middleware 读不到文件系统，无法自我纠正。
 */
export function removeSwitchButton(html) {
  return String(html).replace(BLOCK_RE, "")
}

/**
 * 统计注入痕迹，供构建日志与自检使用。
 *
 * @returns {{ markers: number, scripts: number, ok: boolean }}
 *   ok 表示「恰好注入一份」（markers === 1 且 scripts === 1）。
 */
export function countInjections(html) {
  const text = String(html)
  const markers = text.split(INJECT_MARKER).length - 1
  const scripts = (text.match(/data-oe-frontend-switch="/g) || []).length
  return { markers, scripts, ok: markers === 1 && scripts === 1 }
}

/**
 * 两套壳的按钮配置。集中定义，避免调用方各写一份文案。
 *
 * @param {"official" | "web"} current
 */
export function switchOptionsFor(current) {
  if (current === "web") {
    return {
      current: "web",
      target: "official",
      label: "切换到官方前端",
      title: "当前为 openlist-web，点击切换到官方前端",
    }
  }
  return {
    current: "official",
    target: "web",
    label: "切换到新前端",
    title: "当前为官方前端，点击切换到 openlist-web",
  }
}
