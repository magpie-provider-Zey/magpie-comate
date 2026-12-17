// Controlled-browser helpers for Comate login flows.
//
// Opens an isolated temporary Chromium profile (never the user's daily browser data) and closes
// it when the flow finishes — the window never stays behind after a successful login. Reuses the
// Chromium discovery / CDP primitives ported from magpie-dumate-plus (src/dumate/browser-login.mjs).

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { findBrowser, cdpBanner, _internal as browserInternal } from "./dumate/browser-login.mjs"
import { hasRequiredCookies } from "./dumate/cookie.mjs"

const REQUIRED_COOKIE = "BDUSS"

/**
 * Login page used by the controlled browser: Baidu Cloud console login (plain Baidu account page,
 * no DuMate branding because `from` is omitted). One scan there does both jobs at once:
 *   · Baidu passport sets BDUSS on `.baidu.com` (Comate /api/user accepts BDUSS-only cookies);
 *   · the page's own postlogin step mints `bce-sessionid` / `bce-user-info` on `.bce.baidu.com`
 *     (needed by the DuMate daily credits, invite redeem and risk heartbeat);
 *   · then it redirects to `comate.baidu.com/zh/user` (never www.dumate.cn).
 */
export const BCE_LOGIN_URL =
  "https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser"

/** True when the cookie list carries a DuMate console session cookie (bce-sessionid 等). */
export function hasConsoleCookie(cookies) {
  return hasRequiredCookies(cookies)
}

/** True when a cookie array carries a non-empty BDUSS. */
export function hasLoginCookie(cookies) {
  return (cookies ?? []).some((c) => c?.name === REQUIRED_COOKIE && typeof c.value === "string" && c.value.trim() !== "")
}

/** Build the Cookie request header from cookie objects (name=value; ...). */
export function cookieHeaderFrom(cookies) {
  return (cookies ?? [])
    .filter((c) => c?.name && typeof c.value === "string")
    .map((c) => `${c.name}=${c.value}`)
    .join("; ")
}

/** Navigate the controlled page via CDP (kept for optional navigation tests). */
export async function cdpNavigate(pageWsUrl, url) {
  const ws = new WebSocket(pageWsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true })
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket 连不上")), { once: true })
  })
  try {
    return await new Promise((resolve, reject) => {
      const id = 1
      const onMessage = (event) => {
        let msg
        try { msg = JSON.parse(String(event.data)) } catch { return }
        if (msg.id !== id) return
        ws.removeEventListener("message", onMessage)
        if (msg.error) reject(new Error(msg.error.message || "CDP error"))
        else resolve(msg.result)
      }
      ws.addEventListener("message", onMessage)
      ws.send(JSON.stringify({ id, method: "Page.navigate", params: { url } }))
    })
  } finally {
    try { ws.close() } catch {}
  }
}

/**
 * Open `url` in an isolated Chromium window and wait until the page target is reachable.
 * Returns `{ pageWs, banner, close, deadline }`. Call close() in a finally block.
 */
export async function openLoginWindow({ url, timeoutMs = 5 * 60_000, signal, browser, bannerText } = {}) {
  const found = browser ?? findBrowser()
  if (!found?.path) throw new Error("没有可用的 Chromium 浏览器（Edge / Chrome 等都没找到）")
  const profile = mkdtempSync(join(tmpdir(), "comate-login-"))
  const port = await browserInternal.freePort()
  const child = spawn(found.path, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--no-service-autorun",
    "--disable-features=msEdgeSyncPromoInFirstRun,msMarketingConsent",
    url,
  ], { stdio: "ignore", windowsHide: false })

  const close = () => {
    try { child.kill() } catch {}
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
  const deadline = Date.now() + timeoutMs
  let pageWs = ""
  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("登录已取消")
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })
        if (res.ok) {
          const pages = await res.json()
          pageWs = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? ""
          if (pageWs) break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
    if (!pageWs) throw new Error("受控浏览器没有打开调试端口（浏览器可能吞掉了 --remote-debugging-port）")
  } catch (err) {
    close()
    throw err
  }
  const banner = async (text, tone) => {
    try { await cdpBanner(pageWs, { text, tone }) } catch { /* 纯展示 */ }
  }
  if (bannerText) await banner(bannerText, "info")
  return { pageWs, banner, close, deadline, browser: found.name }
}

/**
 * Open the login page in a controlled browser and wait for the BDUSS cookie plus the console
 * session cookie (bce-sessionid) that the same login page mints on its own. `consoleWaitMs` bounds
 * the extra wait for the console cookie so a slow redirect never blocks the Comate login.
 * `onCapture({ cookies, header })` returns `{ done: true, result }` or `{ done: false, error }`.
 * The window stays open while onCapture reports done:false so the user can retry in the same window,
 * and closes as soon as onCapture reports done (or on timeout/cancel).
 */
export async function browserCookieLogin({
  url,
  timeoutMs = 5 * 60_000,
  signal,
  browser,
  onCapture,
  consoleWaitMs = 25_000,
  openWindow = openLoginWindow,
  readCookies = (pageWs) => browserInternal.cdpCookies(pageWs),
}) {
  const win = await openWindow({
    url,
    timeoutMs,
    signal,
    browser,
    bannerText: "正在等待你登录百度账号…登录成功会自动完成并关闭本窗口。",
  })
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  try {
    const mapCookies = (cookies) => cookies
      .filter((c) => c?.name && typeof c.value === "string")
      .map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain ?? "",
        path: c.path ?? "/",
        secure: !!c.secure,
        httpOnly: !!c.httpOnly,
        ...(typeof c.expires === "number" && c.expires > 0 ? { expirationDate: c.expires } : {}),
      }))

    const poll = async () => {
      const raw = await readCookies(win.pageWs).catch(() => [])
      const mapped = mapCookies(raw)
      if (!hasLoginCookie(mapped)) return null
      return { header: cookieHeaderFrom(mapped), cookies: mapped }
    }

    let lastHeader = ""
    let lastError = ""
    let lastAttemptAt = -Infinity
    let consoleWaitStart = 0
    for (;;) {
      if (Date.now() >= win.deadline) {
        throw new Error(lastError ? `登录未完成：${lastError}` : "登录超时：没有拿到百度账号 Cookie（BDUSS）")
      }
      if (signal?.aborted) throw new Error("登录已取消")
      const captured = await poll()
      if (captured) {
        // 同一登录页会先写 BDUSS，再由 postlogin 写 bce-sessionid；等搭子控制台 Cookie 一起齐了再抓。
        if (!hasConsoleCookie(captured.cookies)) {
          if (!consoleWaitStart) consoleWaitStart = Date.now()
          if (Date.now() - consoleWaitStart < consoleWaitMs) {
            await wait(400)
            continue
          }
        }
        const changed = captured.header !== lastHeader
        const due = lastAttemptAt === -Infinity || Date.now() - lastAttemptAt >= 5_000
        if (changed || due) {
          lastHeader = captured.header
          lastAttemptAt = Date.now()
          let verdict
          try {
            verdict = onCapture ? await onCapture(captured) : { done: true, result: undefined }
          } catch (e) {
            verdict = { done: false, error: String(e?.message ?? e) }
          }
          if (verdict?.done) {
            await win.banner("登录成功，窗口即将自动关闭。", "ok")
            await wait(300)
            return { cookies: captured.cookies, result: verdict.result }
          }
          lastError = verdict?.error ?? ""
          await win.banner(`登录还没完成：${lastError || "未知原因"}\n可以在本窗口换号或重新登录再试。`, "error")
        }
      }
      await wait(Math.min(400, Math.max(100, win.deadline - Date.now())))
    }
  } finally {
    win.close()
  }
}
