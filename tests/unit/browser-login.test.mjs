import test from "node:test"
import assert from "node:assert/strict"

import { createBrowserLogin } from "../../src/auth.mjs"
import { BCE_LOGIN_URL, browserCookieLogin, cookieHeaderFrom, hasConsoleCookie, hasLoginCookie } from "../../src/browser-login.mjs"
import { LICENSE, jsonResponse } from "../helpers.mjs"

test("browser-login helpers：BDUSS 判定与 Cookie 头拼接", () => {
  assert.equal(hasLoginCookie([{ name: "STOKEN", value: "x" }]), false)
  assert.equal(hasLoginCookie([{ name: "BDUSS", value: "  " }]), false)
  assert.equal(hasLoginCookie([{ name: "BDUSS", value: "abc" }]), true)
  assert.equal(cookieHeaderFrom([{ name: "BDUSS", value: "abc" }, { name: "STOKEN", value: "d=e" }, null]), "BDUSS=abc; STOKEN=d=e")
  assert.equal(cookieHeaderFrom(null), "")
})

function cookieFetch(requests) {
  return async (url, init = {}) => {
    const parsed = new URL(String(url))
    requests.push({ path: parsed.pathname, headers: new Headers(init.headers ?? {}) })
    if (parsed.pathname === "/api/user") {
      return jsonResponse({ status: "OK", data: { license: LICENSE, displayName: "浏览器用户", username: "buser" } })
    }
    if (parsed.pathname.startsWith("/api/key/valid/")) return jsonResponse({ status: "OK", data: true })
    return jsonResponse({})
  }
}

test("createBrowserLogin：opened:true、一次登录同时拿到 License 与全部 Cookie", async () => {
  const requests = []
  const cookies = [
    { name: "BDUSS", value: "fake-bduss", domain: ".baidu.com", path: "/" },
    { name: "bce-sessionid", value: "fake-session", domain: ".baidu.com", path: "/" },
  ]
  let captured = null
  let closed = false
  const flow = createBrowserLogin({
    host: "https://comate.baidu.com",
    fetchImpl: cookieFetch(requests),
    browserLogin: async ({ url, onCapture }) => {
      captured = { url }
      const verdict = await onCapture({ cookies, header: cookieHeaderFrom(cookies) })
      return { cookies, result: verdict.result }
    },
  })
  assert.equal(flow.opened, true)
  assert.equal(flow.method, "auto")
  const loginUrl = new URL(flow.url)
  assert.equal(loginUrl.origin, "https://login.bce.baidu.com")
  assert.equal(loginUrl.searchParams.get("redirect"), "https://comate.baidu.com/zh/user")
  assert.equal(loginUrl.searchParams.get("from"), null)
  assert.equal(typeof flow.callback, "function")
  assert.equal(typeof flow.instructions, "string")
  assert.equal(closed, false)

  const result = await flow.callback("", {})
  assert.equal(captured.url, flow.url)
  assert.equal(result.type, "success")
  assert.equal(result.access, LICENSE)
  assert.equal(result.key, LICENSE)
  assert.equal(result.accountId, "浏览器用户")
  assert.equal(result.metadata.source, "browser")
  assert.equal(result.metadata.kind, "cookie")
  assert.deepEqual(result.metadata.cookies, cookies)
  assert.equal(result.metadata.cookieHeader, "BDUSS=fake-bduss; bce-sessionid=fake-session")

  const userReq = requests.find((r) => r.path === "/api/user")
  assert.ok(userReq)
  assert.match(userReq.headers.get("cookie"), /BDUSS=fake-bduss/u)
  assert.ok(requests.some((r) => r.path.startsWith("/api/key/valid/")))
})

test("createBrowserLogin：浏览器超时/取消返回 failed；License 无效时窗口侧拿到 done:false", async () => {
  const failing = createBrowserLogin({
    host: "https://comate.baidu.com",
    fetchImpl: cookieFetch([]),
    browserLogin: async () => {
      throw new Error("登录超时：没有拿到百度账号 Cookie（BDUSS）")
    },
  })
  const failed = await failing.callback("", {})
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /超时/u)

  const ctrl = new AbortController()
  const cancelled = createBrowserLogin({
    host: "https://comate.baidu.com",
    fetchImpl: cookieFetch([]),
    browserLogin: async () => {
      throw new Error("登录已取消")
    },
  })
  ctrl.abort()
  const out = await cancelled.callback("", { signal: ctrl.signal })
  assert.equal(out.type, "failed")
  assert.match(out.error, /取消/u)

  let verdict
  const badLicense = createBrowserLogin({
    host: "https://comate.baidu.com",
    fetchImpl: async (url) => {
      const parsed = new URL(String(url))
      if (parsed.pathname === "/api/user") return jsonResponse({ status: "OK", data: { license: LICENSE, displayName: "u" } })
      if (parsed.pathname.startsWith("/api/key/valid/")) return jsonResponse({ status: "FORBIDDEN" })
      return jsonResponse({})
    },
    browserLogin: async ({ onCapture }) => {
      verdict = await onCapture({ cookies: [{ name: "BDUSS", value: "v" }], header: "BDUSS=v" })
      return { result: undefined }
    },
  })
  const r = await badLicense.callback("", {})
  assert.equal(verdict.done, false)
  assert.match(verdict.error, /License 无效/u)
  assert.equal(r, undefined)
})

test("createBrowserLogin：onSuccess 在返回成功登录结果之前被调用", async () => {
  const cookies = [
    { name: "BDUSS", value: "fake-bduss", domain: ".baidu.com", path: "/" },
    { name: "bce-sessionid", value: "fake-session", domain: ".baidu.com", path: "/" },
  ]
  const order = []
  let seen = null
  const flow = createBrowserLogin({
    host: "https://comate.baidu.com",
    fetchImpl: cookieFetch([]),
    browserLogin: async ({ onCapture }) => {
      const verdict = await onCapture({ cookies, header: cookieHeaderFrom(cookies) })
      order.push("capture-done")
      return { cookies, result: verdict.result }
    },
    onSuccess: async (success) => {
      order.push("onSuccess")
      seen = success
    },
  })
  const result = await flow.callback("", {})
  assert.equal(result.type, "success")
  assert.deepEqual(order, ["onSuccess", "capture-done"])
  assert.equal(seen.license, LICENSE)
  assert.equal(seen.metadata.source, "browser")
})

test("browserCookieLogin：等 bce-sessionid 和 BDUSS 一起齐了再交给 onCapture（不跳转页面）", async () => {
  assert.equal(hasConsoleCookie([{ name: "bce-sessionid", value: "x" }]), true)
  assert.equal(hasConsoleCookie([{ name: "bce-long-term-sessionid", value: "x" }]), true)
  assert.equal(hasConsoleCookie([{ name: "BDUSS", value: "x" }]), false)
  assert.match(BCE_LOGIN_URL, /^https:\/\/login\.bce\.baidu\.com\//u)
  assert.equal(new URL(BCE_LOGIN_URL).searchParams.get("redirect"), "https://comate.baidu.com/zh/user")
  assert.equal(new URL(BCE_LOGIN_URL).searchParams.get("from"), null)
  assert.doesNotMatch(BCE_LOGIN_URL, /dumate/iu)

  let polls = 0
  let captured = null
  let closed = false
  const out = await browserCookieLogin({
    url: BCE_LOGIN_URL,
    timeoutMs: 10_000,
    consoleWaitMs: 5_000,
    openWindow: async () => ({
      pageWs: "ws://fake",
      banner: async () => {},
      close: () => {
        closed = true
      },
      deadline: Date.now() + 10_000,
    }),
    readCookies: async () => {
      polls += 1
      if (polls === 1) return []
      if (polls === 2) return [{ name: "BDUSS", value: "b1", domain: ".baidu.com", path: "/" }]
      return [
        { name: "BDUSS", value: "b1", domain: ".baidu.com", path: "/" },
        { name: "bce-sessionid", value: "s1", domain: ".bce.baidu.com", path: "/" },
        { name: "bce-login-accountid", value: "acct-1", domain: ".bce.baidu.com", path: "/" },
      ]
    },
    onCapture: async ({ cookies, header }) => {
      captured = { cookies, header }
      return { done: true, result: { ok: 1 } }
    },
  })
  assert.equal(closed, true)
  assert.equal(out.result.ok, 1)
  assert.ok(captured.cookies.some((c) => c.name === "bce-sessionid"))
  assert.match(captured.header, /bce-sessionid=s1/u)
})

test("browserCookieLogin：等不到控制台 Cookie 也不拖住 Comate 登录", async () => {
  let closed = false
  const out = await browserCookieLogin({
    url: BCE_LOGIN_URL,
    timeoutMs: 10_000,
    consoleWaitMs: 50,
    openWindow: async () => ({
      pageWs: "ws://fake",
      banner: async () => {},
      close: () => {
        closed = true
      },
      deadline: Date.now() + 10_000,
    }),
    readCookies: async () => [{ name: "BDUSS", value: "b1", domain: ".baidu.com", path: "/" }],
    onCapture: async () => ({ done: true, result: { ok: 2 } }),
  })
  assert.equal(closed, true)
  assert.equal(out.result.ok, 2)
})
