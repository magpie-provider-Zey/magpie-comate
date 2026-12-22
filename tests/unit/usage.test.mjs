import test from "node:test"
import assert from "node:assert/strict"

import { createUsageReader, formatUsage, toIsoFromBeijing } from "../../src/usage.mjs"
import { HOST } from "../../src/constants.mjs"
import { LICENSE, jsonResponse } from "../helpers.mjs"

const flush = () => new Promise((resolve) => setImmediate(resolve))

const BALANCE = {
  seatPoints: { totalPoints: 1000, usedPoints: 200, availablePoints: 800 },
  addonPoints: { totalPoints: 500, usedPoints: 100 },
  giftPoints: { total: 300, used: 50 },
  standalonePackPoints: { totalPoints: 200, usedPoints: 0, availablePoints: 200 },
  seatPointsNextUpdate: "2027-01-10 06:29:56",
}

function cookieAuth(extra = {}) {
  return {
    key: LICENSE,
    name: "测试用户",
    metadata: {
      cookies: [{ name: "BDUSS", value: "fake-bduss-value", domain: ".baidu.com" }],
      cookieHeader: "BDUSS=fake-bduss-value",
    },
    ...extra,
  }
}

test("formatUsage 汇总 4 个桶，used 是有限百分比，limit/amount/resetsAt ISO 正确", () => {
  const usage = formatUsage(BALANCE, { user: "测试用户" })
  assert.equal(usage.user, "测试用户")
  assert.equal(usage.plan, "Comate · 席位 1,000 分/月")
  assert.equal(usage.balance, "1650.00 积分")
  assert.equal("signIn" in usage, false)
  assert.equal(usage.windows.length, 1)
  const win = usage.windows[0]
  assert.equal(win.name, "积分")
  assert.equal(win.used, 17.5)
  assert.equal(Number.isFinite(win.used), true)
  assert.equal(win.amount, 350)
  assert.equal(win.limit, 2000)
  assert.equal(win.unit, "积分")
  assert.equal(win.display, "350.00 / 2000.00")
  assert.equal(win.resetsAt, "2027-01-09T22:29:56.000Z")

  assert.equal(toIsoFromBeijing("2027-01-10 06:29:56"), "2027-01-09T22:29:56.000Z")
  assert.equal(toIsoFromBeijing("2027-01-10T06:29:56"), "2027-01-09T22:29:56.000Z")
  assert.equal(toIsoFromBeijing("not a date"), "")
  assert.equal(toIsoFromBeijing(null), "")
})

test("formatUsage 无积分时返回 0 积分窗口，used=100 表示已耗尽", () => {
  const usage = formatUsage({}, { user: "空账号" })
  assert.equal(usage.plan, "Comate")
  assert.equal(usage.balance, "0.00 积分")
  assert.equal("signIn" in usage, false)
  assert.deepEqual(usage.windows, [{ name: "积分", used: 100, display: "0 积分", unit: "积分" }])
})

test("无 cookie（仅 License）时 read 不报错：无 error、windows 为空、不发 fetch", async () => {
  let calls = 0
  const reader = createUsageReader({
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({ status: "OK", data: BALANCE })
    },
  })
  const value = await reader.read({ key: LICENSE, accountId: "alice" })
  assert.equal(value.user, "alice")
  assert.equal("error" in value, false)
  assert.equal("signIn" in value, false)
  assert.deepEqual(value.windows, [])
  assert.equal(calls, 0)
})

test("TTL 60s 内缓存不重复 fetch", async () => {
  let clock = 1_000
  let calls = 0
  const requests = []
  const reader = createUsageReader({
    fetchImpl: async (url, init = {}) => {
      calls += 1
      requests.push({ url: String(url), init })
      return jsonResponse({ status: "OK", data: BALANCE })
    },
    now: () => clock,
  })
  const auth = cookieAuth()
  const first = await reader.read(auth)
  assert.equal(calls, 1)
  assert.equal(first.windows[0].limit, 2000)
  assert.equal(requests[0].url, `${HOST}/api/user/agent/balance`)
  assert.equal(requests[0].init.headers.Cookie, "BDUSS=fake-bduss-value")
  assert.equal(requests[0].init.redirect, "manual")
  assert.equal(/magpie/iu.test(requests[0].init.headers["User-Agent"]), false)

  clock += 30_000
  const second = await reader.read(auth)
  assert.equal(calls, 1)
  assert.deepEqual(second, first)

  // 超过 TTL 后旧值立刻返回并触发一次后台刷新
  clock += 31_000
  const stale = await reader.read(auth)
  assert.equal(stale.windows[0].limit, 2000)
  await flush()
  await flush()
  assert.equal(calls, 2)
})

test("失败（非 expired）缓存 5s，过期后重试", async () => {
  let clock = 0
  let calls = 0
  const reader = createUsageReader({
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({ message: "boom" }, { status: 500 })
    },
    now: () => clock,
  })
  const auth = cookieAuth()
  const first = await reader.read(auth)
  assert.equal(calls, 1)
  assert.equal("signIn" in first, false)
  assert.deepEqual(first.windows, [])
  assert.match(first.error, /HTTP 500/u)

  clock += 4_999
  const second = await reader.read(auth)
  assert.equal(calls, 1)
  assert.deepEqual(second, first)

  clock += 2
  const third = await reader.read(auth)
  assert.equal(calls, 2)
  assert.equal("signIn" in third, false)
})

test("expired 返回 signIn expired 且不缓存", async () => {
  let calls = 0
  const reader = createUsageReader({
    fetchImpl: async () => {
      calls += 1
      return new Response("", { status: 401 })
    },
  })
  const auth = cookieAuth()
  const first = await reader.read(auth)
  assert.equal(first.signIn, "expired")
  assert.deepEqual(first.windows, [])
  assert.match(first.error, /登录态已失效/u)
  assert.equal(calls, 1)
  assert.equal(reader.size, 0)

  const second = await reader.read(auth)
  assert.equal(second.signIn, "expired")
  assert.equal(calls, 2)

  const forbiddenReader = createUsageReader({
    fetchImpl: async () => jsonResponse({ status: "FORBIDDEN" }),
  })
  const forbidden = await forbiddenReader.read(auth)
  assert.equal(forbidden.signIn, "expired")
  assert.deepEqual(forbidden.windows, [])
})
