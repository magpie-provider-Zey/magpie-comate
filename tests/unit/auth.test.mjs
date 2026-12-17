import test from "node:test"
import assert from "node:assert/strict"

import {
  accountKeyOf,
  cookieHeaderOf,
  cookiesOf,
  createDeviceLogin,
  hasCookie,
  licenseFromCookie,
  licenseOf,
  licensePage,
  parseCookieString,
  successOf,
  uidOfLicense,
  verifyLicense,
} from "../../src/auth.mjs"
import { ComateError } from "../../src/comate.mjs"
import { LICENSE, jsonResponse } from "../helpers.mjs"

test("parseCookieString / cookieHeaderOf / hasCookie", () => {
  const cookies = parseCookieString('cookie: BDUSS="abc"; STOKEN=def=ghi; bare; =nope; X=1')
  assert.deepEqual(cookies, [
    { name: "BDUSS", value: "abc", domain: ".baidu.com" },
    { name: "STOKEN", value: "def=ghi", domain: ".baidu.com" },
    { name: "X", value: "1", domain: ".baidu.com" },
  ])
  assert.equal(cookieHeaderOf(cookies), "BDUSS=abc; STOKEN=def=ghi; X=1")
  assert.equal(cookieHeaderOf([]), "")
  assert.equal(cookieHeaderOf(null), "")
  assert.equal(parseCookieString("").length, 0)
  assert.equal(parseCookieString(null).length, 0)

  assert.equal(hasCookie(cookies, "BDUSS"), true)
  assert.equal(hasCookie(cookies, "STOKEN"), true)
  assert.equal(hasCookie(cookies, "MISSING"), false)
  assert.equal(hasCookie([{ name: "BDUSS", value: '""' }], "BDUSS"), false)
  assert.equal(hasCookie([{ name: "BDUSS", value: "   " }], "BDUSS"), false)
  assert.equal(hasCookie(null, "BDUSS"), false)
})

test("cookiesOf：metadata.cookies / metadata.cookieHeader / access cookie: 三种来源与优先级", () => {
  const fromMeta = [{ name: "BDUSS", value: "v1" }]
  assert.deepEqual(
    cookiesOf({
      metadata: { cookies: fromMeta, cookieHeader: "STOKEN=other" },
      cookies: [{ name: "OTHER", value: "v9" }],
      cookieHeader: "X=1",
      access: "cookie:FOO=bar",
    }),
    fromMeta,
  )

  const fromAuthCookies = [{ name: "BDUSS", value: "v2" }]
  assert.deepEqual(cookiesOf({ cookies: fromAuthCookies }), fromAuthCookies)

  const fromMetaHeader = cookiesOf({ metadata: { cookieHeader: "BDUSS=v3; STOKEN=s3" } })
  assert.deepEqual(
    fromMetaHeader.map((c) => `${c.name}=${c.value}`),
    ["BDUSS=v3", "STOKEN=s3"],
  )

  const fromAuthHeader = cookiesOf({ cookieHeader: "BDUSS=v4" })
  assert.equal(fromAuthHeader[0].name, "BDUSS")
  assert.equal(fromAuthHeader[0].value, "v4")

  const fromAccess = cookiesOf({ access: "cookie:BDUSS=v5; X=1" })
  assert.deepEqual(
    fromAccess.map((c) => `${c.name}=${c.value}`),
    ["BDUSS=v5", "X=1"],
  )

  assert.deepEqual(cookiesOf({}), [])
  assert.deepEqual(cookiesOf({ metadata: { cookies: [] } }), [])
  assert.deepEqual(cookiesOf(null), [])
})

test("licenseOf 优先级：key > license > metadata.license > access；跳过 cookie: 前缀", () => {
  assert.equal(licenseOf({ key: "k1", license: "k2", metadata: { license: "k3" }, access: "k4" }), "k1")
  assert.equal(licenseOf({ license: "k2", metadata: { license: "k3" }, access: "k4" }), "k2")
  assert.equal(licenseOf({ metadata: { license: "k3" }, access: "k4" }), "k3")
  assert.equal(licenseOf({ access: "k4" }), "k4")
  assert.equal(licenseOf({ key: " cookie:BDUSS=x ", license: "k2" }), "k2")
  assert.equal(licenseOf({ access: "cookie:BDUSS=x", license: "k2" }), "k2")
  assert.equal(licenseOf({ key: "   ", license: "k2" }), "k2")
  assert.equal(licenseOf({}), "")
  assert.equal(licenseOf(null), "")
})

test("successOf：accountId/name 不带明文 license，uid 是 hash；cookie 元数据随附", () => {
  const result = successOf({ license: LICENSE, displayName: "测试用户", source: "license" })
  assert.equal(result.type, "success")
  assert.equal(result.access, LICENSE)
  assert.equal(result.key, LICENSE)
  assert.equal(result.license, LICENSE)
  assert.equal(result.refresh, "")
  assert.equal(result.expires, 0)
  assert.equal(result.accountId, "测试用户")
  assert.equal(result.name, "测试用户")
  assert.equal(result.accountId.includes(LICENSE), false)
  assert.equal(result.name.includes(LICENSE), false)
  assert.equal(result.uid, uidOfLicense(LICENSE))
  assert.match(result.uid, /^comate-[0-9a-f]{16}$/u)
  assert.equal(result.uid.includes(LICENSE), false)
  assert.equal(result.metadata.kind, "license")
  assert.equal(result.metadata.source, "license")

  const fallback = successOf({ license: LICENSE })
  assert.equal(fallback.accountId, "Comate")
  assert.equal(fallback.name, "")
  assert.equal(fallback.accountId.includes(LICENSE), false)

  const cookies = [{ name: "BDUSS", value: "fake-bduss-value", domain: ".baidu.com" }]
  const withCookie = successOf({
    license: LICENSE,
    cookies,
    username: "user1",
    source: "cookie",
  })
  assert.equal(withCookie.accountId, "user1")
  assert.equal(withCookie.metadata.kind, "cookie")
  assert.equal(withCookie.metadata.source, "cookie")
  assert.deepEqual(withCookie.metadata.cookies, cookies)
  assert.equal(withCookie.metadata.cookieHeader, "BDUSS=fake-bduss-value")
  assert.notEqual(accountKeyOf(LICENSE), LICENSE)
})

test("licenseFromCookie：缺 BDUSS → 401 且不发 fetch；空 Cookie 同样", async () => {
  for (const raw of ["", "STOKEN=abc123; foo=bar", "BDUSS=; STOKEN=x"]) {
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      return jsonResponse({})
    }
    await assert.rejects(
      () => licenseFromCookie(raw, { fetchImpl }),
      (err) => err instanceof ComateError && err.status === 401 && err.code === "sign_in_required",
      raw,
    )
    assert.equal(calls, 0, raw)
  }
})

test("licenseFromCookie：mock /api/user 200 status OK 返回 license", async () => {
  const requests = []
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), init })
    return jsonResponse({
      status: "OK",
      data: { license: LICENSE, displayName: "测试用户", username: "user1" },
    })
  }
  const info = await licenseFromCookie("BDUSS=fake-bduss-value; STOKEN=abc123", { fetchImpl })
  assert.deepEqual(info, { license: LICENSE, displayName: "测试用户", username: "user1" })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, "https://comate.baidu.com/api/user")
  assert.equal(requests[0].init.method, "GET")
  assert.equal(requests[0].init.redirect, "manual")
  assert.match(requests[0].init.headers.Cookie, /BDUSS=fake-bduss-value/u)
  assert.equal(requests[0].init.headers.Referer, "https://comate.baidu.com/zh/user")
  assert.equal(/magpie/iu.test(requests[0].init.headers["User-Agent"]), false)
})

test("licenseFromCookie：FORBIDDEN 与 3xx → 401 session_expired", async () => {
  await assert.rejects(
    () => licenseFromCookie("BDUSS=fake-bduss-value", { fetchImpl: async () => jsonResponse({ status: "FORBIDDEN" }) }),
    (err) => err instanceof ComateError && err.status === 401 && err.code === "session_expired",
  )
  await assert.rejects(
    () =>
      licenseFromCookie("BDUSS=fake-bduss-value", {
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: "/zh/login" } }),
      }),
    (err) => err instanceof ComateError && err.status === 401 && err.code === "session_expired",
  )
  await assert.rejects(
    () => licenseFromCookie("BDUSS=fake-bduss-value", { fetchImpl: async () => new Response("no", { status: 401 }) }),
    (err) => err instanceof ComateError && err.status === 401 && err.code === "session_expired",
  )
})

test("verifyLicense：/api/key/valid 的 data/status 映射", async () => {
  assert.equal(
    await verifyLicense(LICENSE, { fetchImpl: async () => jsonResponse({ status: "OK", data: true }) }),
    true,
  )
  assert.equal(
    await verifyLicense(LICENSE, { fetchImpl: async () => jsonResponse({ status: "FORBIDDEN", data: false }) }),
    false,
  )
})

test("createDeviceLogin：初始 authorize 返回带 clientId/track/COMATE_CLI 的 url，不访问网络", () => {
  let calls = 0
  const flow = createDeviceLogin({
    openWindow: async () => ({ close() {} }),
    host: "https://comate.baidu.com",
    platform: "win32",
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({})
    },
    cryptoImpl: { randomUUID: () => "test-uuid-1234" },
  })
  const loginUrl = new URL(flow.url)
  assert.equal(loginUrl.origin, "https://wappass.baidu.com")
  assert.equal(loginUrl.pathname, "/passport/")
  assert.equal(loginUrl.searchParams.get("login"), "")
  assert.equal(loginUrl.searchParams.get("tpl"), "baiducomate")
  const url = new URL(loginUrl.searchParams.get("u"))
  assert.equal(url.origin, "https://comate.baidu.com")
  assert.equal(url.pathname, "/zh/login")
  assert.equal(url.searchParams.get("track"), "COMATE_CLI")
  assert.equal(url.searchParams.get("clientId"), "test-uuid-1234")
  assert.equal(url.searchParams.get("device"), "Magpie Comate (Windows)")
  assert.equal(flow.opened, true)
  assert.equal(flow.method, "auto")
  assert.equal(typeof flow.callback, "function")
  assert.equal(calls, 0)
})

test("createDeviceLogin.callback：轮询 generate/token → key 拿到 license 返回 success", async () => {
  const requests = []
  let polls = 0
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url))
    requests.push({ url: String(url), path: parsed.pathname, search: parsed.searchParams, init })
    if (parsed.pathname === "/api/client/generate/token") {
      polls += 1
      if (polls === 1) return jsonResponse({ status: "PENDING" })
      return jsonResponse({ status: "OK", data: "fake-token-abc" })
    }
    if (parsed.pathname === "/api/client/key") {
      return jsonResponse({
        status: "OK",
        data: { key: LICENSE, displayName: "授权用户", username: "user2" },
      })
    }
    return jsonResponse({})
  }
  const flow = createDeviceLogin({
    openWindow: async () => ({ close() {} }),
    host: "https://comate.baidu.com",
    fetchImpl,
    timeoutMs: 2_000,
    pollMs: 1,
    platform: "win32",
    cryptoImpl: { randomUUID: () => "test-uuid-1234" },
  })
  const result = await flow.callback("ignored-code")
  assert.equal(result.type, "success")
  assert.equal(result.access, LICENSE)
  assert.equal(result.key, LICENSE)
  assert.equal(result.accountId, "授权用户")
  assert.equal(result.name, "授权用户")
  assert.equal(result.metadata.source, "device")
  assert.equal(result.uid.includes(LICENSE), false)
  assert.equal(polls, 2)

  const tokenReq = requests.find((r) => r.path === "/api/client/generate/token")
  assert.ok(tokenReq)
  assert.equal(tokenReq.search.get("clientId"), "test-uuid-1234")
  const keyReq = requests.find((r) => r.path === "/api/client/key")
  assert.ok(keyReq)
  assert.equal(keyReq.search.get("clientId"), "test-uuid-1234")
  assert.equal(keyReq.init.headers.token, "fake-token-abc")
})

test("createDeviceLogin.callback：失败与超时都返回 type failed", async () => {
  const failing = createDeviceLogin({
    openWindow: async () => ({ close() {} }),
    host: "https://comate.baidu.com",
    fetchImpl: async () => new Response("boom", { status: 500 }),
    timeoutMs: 2_000,
    pollMs: 1,
    platform: "linux",
    cryptoImpl: { randomUUID: () => "test-uuid-fail" },
  })
  const failed = await failing.callback("")
  assert.equal(failed.type, "failed")
  assert.match(failed.error, /HTTP 500/u)

  const pendingFlow = createDeviceLogin({
    openWindow: async () => ({ close() {} }),
    host: "https://comate.baidu.com",
    fetchImpl: async () => jsonResponse({ status: "PENDING" }),
    timeoutMs: 20,
    pollMs: 2,
    platform: "darwin",
    cryptoImpl: { randomUUID: () => "test-uuid-timeout" },
  })
  const timedOut = await pendingFlow.callback("")
  assert.equal(timedOut.type, "failed")
  assert.match(timedOut.error, /超时/u)

  const ctrl = new AbortController()
  ctrl.abort()
  const cancelled = await pendingFlow.callback("", { signal: ctrl.signal })
  assert.equal(cancelled.type, "failed")
  assert.match(cancelled.error, /取消/u)
})

test("licensePage 默认返回个人中心地址", () => {
  assert.equal(licensePage(), "https://comate.baidu.com/zh/user")
  assert.equal(licensePage("https://example.test/"), "https://example.test/zh/user")
})
