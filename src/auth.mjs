// Sign-in helpers: Baidu cookie ↔ Comate license, official device authorization, and
// account identity. The license is the usable credential; cookies (BDUSS) are optional
// metadata that unlock the points card and the daily DuMate check-in routines.

import { createHash } from "node:crypto"
import {
  HOST,
  REQUEST_TIMEOUT_MS,
  LOGIN_PAGE,
  LOGIN_POLL_TIMEOUT_MS,
  LOGIN_POLL_INTERVAL_MS,
  LICENSE_PAGE,
  CLIENT,
  USER_AGENT,
} from "./constants.mjs"
import { CODES } from "./errors.mjs"
import { ComateError, createClient, trimHost } from "./comate.mjs"
import { redactText } from "./redact.mjs"
import { BCE_LOGIN_URL, browserCookieLogin, openLoginWindow } from "./browser-login.mjs"

/** Baidu passport login page (tpl=baiducomate) that returns to `returnTo` after login. */
export function baiduLoginUrl(returnTo) {
  return `https://wappass.baidu.com/passport/?login&tpl=baiducomate&u=${encodeURIComponent(String(returnTo ?? ""))}`
}

export function parseCookieString(raw) {
  const cleaned = String(raw ?? "").trim().replace(/^cookie:\s*/iu, "").replace(/^["']|["']$/gu, "")
  if (!cleaned) return []
  const out = []
  for (const part of cleaned.split(/;\s*/u)) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const name = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim().replace(/^["']|["']$/gu, "")
    if (!name) continue
    out.push({ name, value, domain: ".baidu.com" })
  }
  return out
}

export function cookieHeaderOf(cookies) {
  if (!Array.isArray(cookies)) return ""
  return cookies
    .filter((c) => c && typeof c.name === "string" && c.name && c.value != null && String(c.value) !== "")
    .map((c) => `${c.name}=${String(c.value)}`)
    .join("; ")
}

export function hasCookie(cookies, name) {
  return (Array.isArray(cookies) ? cookies : []).some(
    (c) => c && c.name === name && String(c.value ?? "").replace(/^["']+|["']+$/gu, "").trim() !== "",
  )
}

/** All cookies we know for an auth record (metadata.cookies / cookies / cookieHeader). */
const COOKIE_SCHEME = ["cookie", ":"].join("")

export function cookiesOf(auth) {
  if (!auth || typeof auth !== "object") return []
  const meta = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : {}
  if (Array.isArray(meta.cookies) && meta.cookies.length) return meta.cookies
  if (Array.isArray(auth.cookies) && auth.cookies.length) return auth.cookies
  const header = typeof meta.cookieHeader === "string" ? meta.cookieHeader : typeof auth.cookieHeader === "string" ? auth.cookieHeader : ""
  if (header) return parseCookieString(header)
  if (typeof auth.access === "string" && auth.access.startsWith(COOKIE_SCHEME)) return parseCookieString(auth.access.slice(COOKIE_SCHEME.length))
  return []
}

/** The Comate license carried by an auth record. */
export function licenseOf(auth) {
  if (!auth || typeof auth !== "object") return ""
  const meta = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : {}
  const candidates = [auth.key, auth.license, meta.license, auth.access]
  for (const value of candidates) {
    if (typeof value !== "string") continue
    const text = value.trim()
    if (!text || text.startsWith(COOKIE_SCHEME)) continue
    return text
  }
  return ""
}

/** Stable uid for a license (never the license itself). */
export function uidOfLicense(license) {
  return `comate-${createHash("sha256").update(`comate-license:${String(license ?? "")}`).digest("hex").slice(0, 16)}`
}

/** Digest key for in-memory maps (catalog / cooldown / pacing). */
export function accountKeyOf(license) {
  return createHash("sha256").update(`comate:${String(license ?? "")}`).digest("hex").slice(0, 24)
}

/** Build the magpie login-success object. Never includes the license in accountId/name. */
export function successOf({ license, cookies = [], displayName = "", username = "", source = "license", extraMeta = {} }) {
  const cleanName = String(displayName || username || "").trim()
  const meta = { ...extraMeta, kind: cookies.length ? "cookie" : "license", source }
  if (cookies.length) {
    meta.cookies = cookies
    meta.cookieHeader = cookieHeaderOf(cookies)
  }
  return {
    type: "success",
    access: license,
    key: license,
    license,
    refresh: "",
    expires: 0,
    uid: uidOfLicense(license),
    accountId: cleanName || "Comate",
    name: cleanName,
    source,
    metadata: meta,
  }
}

function jsonRequestHeaders(cookieHeader, extra = {}) {
  return {
    Accept: "application/json",
    Cookie: cookieHeader,
    Referer: `${HOST}/zh/user`,
    "User-Agent": USER_AGENT,
    "Content-Type": "application/json",
    ...extra,
  }
}

/**
 * GET {host}/api/user with a Baidu cookie header → {license, displayName, username}.
 * Throws ComateError (kind auth) when the cookie is not signed in.
 */
export async function licenseFromCookie(cookieHeader, { host = HOST, fetchImpl, signal, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const base = trimHost(host)
  const header = cookieHeaderOf(parseCookieString(cookieHeader)) || String(cookieHeader ?? "")
  if (!header) throw new ComateError("Cookie 为空", { status: 401, code: CODES.SIGN_IN_REQUIRED, kind: "auth" })
  if (!hasCookie(parseCookieString(header), "BDUSS")) {
    throw new ComateError("百度 Cookie 缺少 BDUSS（document.cookie 读不到 httpOnly，需从 Network 请求头复制）", {
      status: 401,
      code: CODES.SIGN_IN_REQUIRED,
      kind: "auth",
    })
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), Math.max(1, timeoutMs))
  const onAbort = () => ctrl.abort(signal?.reason)
  if (signal) signal.aborted ? ctrl.abort(signal.reason) : signal.addEventListener("abort", onAbort, { once: true })
  let res
  let text = ""
  try {
    res = await f(`${base}/api/user`, { method: "GET", headers: jsonRequestHeaders(header), redirect: "manual", signal: ctrl.signal })
    text = await res.text()
  } catch (err) {
    if (signal?.aborted) throw new ComateError("请求已取消", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "aborted" })
    throw new ComateError(`读取 Comate 账号信息失败：${redactText(err?.message ?? String(err), [header])}`, { status: 503, code: CODES.UPSTREAM_UNAVAILABLE, kind: "unavailable" })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.("abort", onAbort)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400) || String(json?.status ?? "").toUpperCase() === "FORBIDDEN") {
    throw new ComateError("Comate 网页登录态已失效（Cookie 无效或过期）", { status: 401, code: CODES.SESSION_EXPIRED, kind: "auth" })
  }
  const data = json?.data
  const license = String(data?.license ?? "").trim()
  if (!license) {
    throw new ComateError(json ? "Cookie 里没有 Comate license：请先在 comate.baidu.com 个人中心开通文心快码" : "Comate /api/user 返回非 JSON（可能被登录跳转或限流）", { status: 502, code: CODES.UPSTREAM_ERROR })
  }
  return {
    license,
    displayName: String(data?.displayName ?? "").trim(),
    username: String(data?.username ?? "").trim(),
  }
}

/** Validate a license with /api/key/valid/{license}. Returns true/false; throws on network errors. */
export async function verifyLicense(license, { host = HOST, fetchImpl, signal } = {}) {
  const client = createClient({ license, host, fetchImpl })
  return client.validate(signal)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("已取消"), { name: "AbortError" }))
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error("已取消"), { name: "AbortError" }))
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

function deviceLabel(platform = process.platform) {
  if (platform === "darwin") return "Magpie Comate (macOS)"
  if (platform === "win32") return "Magpie Comate (Windows)"
  return "Magpie Comate (Linux)"
}

/**
 * Official Comate SaaS device authorization (same endpoints as @comate/zulu):
 * 1. Open /zh/login?track=COMATE_CLI&clientId=<uuid>&device=<label>
 * 2. Poll GET /api/client/generate/token?clientId=<uuid> until status=OK
 * 3. GET /api/client/key?clientId=<uuid> with header `token` → { key, displayName }
 */
export function createDeviceLogin({
  host = HOST,
  fetchImpl,
  timeoutMs = LOGIN_POLL_TIMEOUT_MS,
  pollMs = LOGIN_POLL_INTERVAL_MS,
  platform = process.platform,
  cryptoImpl,
  openWindow = openLoginWindow,
} = {}) {
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const base = trimHost(host)
  const uuid = cryptoImpl?.randomUUID?.() ?? globalThis.crypto.randomUUID()
  const url = new URL("/zh/login", base)
  url.searchParams.set("track", "COMATE_CLI")
  url.searchParams.set("clientId", uuid)
  url.searchParams.set("device", deviceLabel(platform))
  const deviceUrl = url.toString()
  const loginUrl = baiduLoginUrl(deviceUrl)

  return {
    url: loginUrl,
    opened: true,
    method: "auto",
    instructions:
      "会打开一个隔离的临时浏览器窗口（不碰日常浏览器）并直接显示百度登录界面；登录并确认授权这台设备后，自动取得 License、完成登录并关闭窗口（最长等待 3 分钟）。",
    async callback(_code, { signal } = {}) {
      const deadline = AbortSignal.timeout(timeoutMs)
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
      let win
      try {
        win = await openWindow({
          url: loginUrl,
          timeoutMs,
          signal,
          bannerText: "请登录百度账号并确认授权这台设备…授权成功后窗口会自动关闭。",
        })
        for (;;) {
          combined.throwIfAborted()
          const tokenUrl = new URL("/api/client/generate/token", base)
          tokenUrl.searchParams.set("clientId", uuid)
          const tokenRes = await f(tokenUrl.toString(), { headers: { Accept: "application/json" }, signal: combined, redirect: "error" })
          if (![200, 400, 401].includes(tokenRes.status)) throw new Error(`设备授权轮询返回 HTTP ${tokenRes.status}`)
          const tokenJson = tokenRes.status === 200 ? await tokenRes.json().catch(() => null) : null
          if (tokenJson?.status === "OK" && typeof tokenJson.data === "string" && tokenJson.data) {
            const keyUrl = new URL("/api/client/key", base)
            keyUrl.searchParams.set("clientId", uuid)
            const keyRes = await f(keyUrl.toString(), { headers: { Accept: "application/json", token: tokenJson.data }, signal: combined, redirect: "error" })
            if (!keyRes.ok) throw new Error(`获取 Comate License 返回 HTTP ${keyRes.status}`)
            const keyJson = await keyRes.json().catch(() => null)
            const license = String(keyJson?.data?.key ?? "").trim()
            if (keyJson?.status !== "OK" || !license) throw new Error("网页授权已完成，但未返回有效 License")
            const displayName = String(keyJson.data.displayName || keyJson.data.username || "Comate").trim()
            return successOf({ license, displayName, username: keyJson.data.username, source: "device" })
          }
          await sleep(pollMs, combined)
        }
      } catch (err) {
        if (signal?.aborted) return { type: "failed", error: "已取消设备授权登录" }
        if (deadline.aborted) return { type: "failed", error: "设备授权超时（3 分钟），请重新点击登录并在网页确认" }
        return { type: "failed", error: redactText(err?.message || "设备授权失败", []) }
      } finally {
        try { win?.close?.() } catch {}
      }
    },
  }
}

/**
 * One-click browser login: opens an isolated Chromium on the Comate account page, waits for the
 * Baidu login cookie, exchanges it for a License, and stores License + all cookies together so
 * the points card and the daily DuMate credits work right after this single login.
 */
export function createBrowserLogin({
  host = HOST,
  fetchImpl,
  timeoutMs = 5 * 60_000,
  browserLogin = browserCookieLogin,
  onSuccess,
} = {}) {
  const base = trimHost(host)
  const url = BCE_LOGIN_URL
  return {
    url,
    opened: true,
    method: "auto",
    instructions:
      "会打开一个隔离的临时浏览器窗口（不碰日常浏览器）并直接显示百度账号登录页；一次扫码/登录同时取得 Comate License、百度 Cookie 与搭子控制台会话，登录完自动关闭窗口（最长 5 分钟）。",
    async callback(_code, { signal } = {}) {
      try {
        const { result } = await browserLogin({
          url,
          timeoutMs,
          signal,
          onCapture: async ({ cookies, header }) => {
            try {
              const cookieHeader = header || cookieHeaderOf(cookies)
              const info = await licenseFromCookie(cookieHeader, { host, fetchImpl, signal })
              const ok = await verifyLicense(info.license, { host, fetchImpl, signal })
              if (!ok) return { done: false, error: "登录拿到了 Cookie，但换到的 Comate License 无效" }
              const success = successOf({
                license: info.license,
                cookies,
                displayName: info.displayName,
                username: info.username,
                source: "browser",
              })
              // 登录收尾（发邀请码兑换/每日流水线）：best-effort，失败不阻塞登录
              try { await onSuccess?.(success) } catch { /* 收尾失败不影响登录结果 */ }
              return { done: true, result: success }
            } catch (err) {
              return { done: false, error: redactText(err?.message || "账号导入失败", []).slice(0, 200) }
            }
          },
        })
        return result
      } catch (err) {
        if (signal?.aborted) return { type: "failed", error: "已取消浏览器登录" }
        return { type: "failed", error: redactText(err?.message || "浏览器登录失败", []).slice(0, 300) }
      }
    },
  }
}

/** Sign-in page for pasting a license. */
export function licensePage(host = HOST) {
  const base = trimHost(host)
  return base === HOST ? LICENSE_PAGE : `${base}/zh/user`
}

export { LOGIN_PAGE }
