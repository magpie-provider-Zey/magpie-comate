import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createRoutine } from "../../src/dumate/routine.mjs"
import { createCheckinSides } from "../../src/dumate/checkin.mjs"
import { jsonResponse } from "../helpers.mjs"

function sampleCreds() {
  return {
    uid: "u-test",
    bceAccountId: "u-test",
    displayName: "tester",
    csrftoken: "csrf",
    cookieHeader: "bce-sessionid=s; BDUSS=b",
    cookies: [
      { name: "bce-sessionid", value: "s", domain: ".bce.baidu.com" },
      { name: "BDUSS", value: "b", domain: ".baidu.com" },
    ],
  }
}

function consoleOk() {
  let gets = 0
  return {
    get: async (path) => {
      if (String(path).endsWith("loginBonusInfo")) {
        gets += 1
        return gets === 1 ? { totalPoints: 100, totalTimes: 18 } : { totalPoints: 600, totalTimes: 19 }
      }
      return {}
    },
    post: async () => true,
  }
}

function consoleExpired() {
  return {
    get: async () => {
      throw Object.assign(new Error("console 会话失效"), { signIn: "expired" })
    },
    post: async () => {
      throw Object.assign(new Error("console 会话失效"), { signIn: "expired" })
    },
  }
}

function talkativeFetch(hosts, handler) {
  return async (url) => {
    const host = new URL(String(url)).host
    hosts.push(host)
    return handler(host, String(url))
  }
}

test("web 端：Cookie 不覆盖的备用 host 不请求，单侧业务错误不升级为登录失效", async () => {
  const hosts = []
  const fetchImpl = talkativeFetch(hosts, () => jsonResponse({
    code: 410105,
    success: false,
    message: "您当前版本无法参加此活动，请更新成最新版本",
  }))
  const sides = createCheckinSides({ consoleApiFor: () => consoleOk(), fetch: fetchImpl })
  const r = await sides(sampleCreds(), Date.parse("2026-12-22T10:03:38Z"))
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, 500)
  assert.equal(r.anyExpired, false)
  assert.equal(r.sides.find((s) => s.side === "web").outcome, "failed")
  assert.deepEqual(hosts, ["dumate.baidu.com"])
})

test("web 端：主 host 返回登录失效时标 expired（不是验证码）", async () => {
  const fetchImpl = talkativeFetch([], () => jsonResponse({ code: 10001, message: "登录已经过期" }, { status: 401 }))
  const sides = createCheckinSides({ consoleApiFor: () => consoleOk(), fetch: fetchImpl })
  const r = await sides(sampleCreds(), Date.parse("2026-12-22T10:03:38Z"))
  assert.equal(r.outcome, "claimed")
  assert.equal(r.anyExpired, true)
  assert.equal(r.sides.find((s) => s.side === "web").outcome, "expired")
})

function makeRoutine(fetchImpl, consoleApi) {
  const stateDir = mkdtempSync(join(tmpdir(), "comate-routine-"))
  const routine = createRoutine({
    consoleApiFor: () => consoleApi,
    credsOf: (c) => c,
    fetch: fetchImpl,
    newuser: { claimIfEligible: async () => ({ granted: false, reason: "already_granted" }) },
    tasks: async () => ({ completed: 0, draws: 0, failed: 0 }),
    sweep: async () => ({ draws: 0, failed: 0 }),
    stateDir,
    now: () => Date.parse("2026-12-22T10:03:38Z"),
  })
  return { routine, stateDir }
}

test("routine：console 已领到积分时，web 端过期不写 signIn expired", async () => {
  const fetchImpl = talkativeFetch([], () => jsonResponse({ code: 10001, message: "登录已经过期" }, { status: 401 }))
  const { routine, stateDir } = makeRoutine(fetchImpl, consoleOk())
  try {
    const r = await routine.runAccountRoutine(sampleCreds(), { isLogin: false })
    assert.equal(r.checkin.outcome, "claimed")
    assert.equal(r.checkin.credit, 500)
    assert.equal("signIn" in r.checkin, false)
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test("routine：两端都过期才写 signIn expired", async () => {
  const fetchImpl = talkativeFetch([], () => jsonResponse({ code: 10001, message: "登录已经过期" }, { status: 401 }))
  const { routine, stateDir } = makeRoutine(fetchImpl, consoleExpired())
  try {
    const r = await routine.runAccountRoutine(sampleCreds(), { isLogin: false })
    assert.equal(r.checkin.outcome, "failed")
    assert.equal(r.checkin.signIn, "expired")
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})
