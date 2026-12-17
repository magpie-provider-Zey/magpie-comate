import test from "node:test"
import assert from "node:assert/strict"

import { createCooldownGate } from "../../src/cooldown.mjs"
import {
  COOLDOWN_402_MS,
  COOLDOWN_403_BASE_MS,
  COOLDOWN_403_MAX_MS,
  COOLDOWN_429_DEFAULT_MS,
  COOLDOWN_MAX_MS,
  COOLDOWN_MIN_MS,
} from "../../src/constants.mjs"

test("429 冷却期 remaining > 0，noteSuccess 清零，到期自然恢复", () => {
  let clock = 1_000_000
  const gate = createCooldownGate({ now: () => clock })
  const remaining = gate.noteFailure("acc", { status: 429, kind: "quota" })
  assert.equal(remaining, COOLDOWN_429_DEFAULT_MS)
  assert.equal(remaining, 60_000)
  assert.ok(gate.remaining("acc") > 0)
  assert.equal(gate.remaining("acc"), 60_000)
  assert.equal(gate.remaining("other"), 0)

  clock += 10_000
  assert.equal(gate.remaining("acc"), 50_000)

  gate.noteSuccess("acc")
  assert.equal(gate.remaining("acc"), 0)
  assert.deepEqual(gate.snapshot().cooled, [])

  gate.noteFailure("acc2", { status: 429 })
  clock += COOLDOWN_429_DEFAULT_MS
  assert.equal(gate.remaining("acc2"), 0)
})

test("429 使用 Retry-After 并在 min/max 之间 clamp", () => {
  let clock = 0
  const gate = createCooldownGate({ now: () => clock })
  assert.equal(gate.noteFailure("r1", { status: 429, retryAfterMs: 5_000 }), 5_000)
  assert.equal(gate.noteFailure("r2", { status: 429, retryAfterMs: 100 }), COOLDOWN_MIN_MS)
  assert.equal(gate.noteFailure("r3", { status: 429, retryAfterMs: 99_999_999 }), COOLDOWN_MAX_MS)
  assert.equal(gate.noteFailure("r4", { status: 429 }), COOLDOWN_429_DEFAULT_MS)
  assert.equal(gate.noteFailure("", { status: 429, retryAfterMs: 5_000 }), 0)
})

test("402 配额冷却 30 分钟；不同 key 隔离", () => {
  let clock = 0
  const gate = createCooldownGate({ now: () => clock })
  assert.equal(gate.noteFailure("quota", { status: 402, kind: "quota" }), COOLDOWN_402_MS)
  assert.equal(gate.remaining("quota"), COOLDOWN_402_MS)
  assert.equal(gate.remaining("someone-else"), 0)
  clock += COOLDOWN_402_MS
  assert.equal(gate.remaining("quota"), 0)
})

test("403 risk 指数退避（30s, 60s, ... 上限 10min），noteSuccess 清零", () => {
  let clock = 0
  const gate = createCooldownGate({ now: () => clock })
  const expected = [
    COOLDOWN_403_BASE_MS,
    60_000,
    120_000,
    240_000,
    480_000,
    COOLDOWN_403_MAX_MS,
    COOLDOWN_403_MAX_MS,
  ]
  for (const want of expected) {
    assert.equal(gate.noteFailure("risk", { status: 403, kind: "risk" }), want)
    assert.ok(gate.remaining("risk") > 0)
    clock += want
    assert.equal(gate.remaining("risk"), 0)
  }
  assert.equal(gate.snapshot().strikes.risk, expected.length)

  const gate2 = createCooldownGate({ now: () => 0 })
  assert.equal(gate2.noteFailure("k", { status: 403, kind: "risk" }), 30_000)
  gate2.noteSuccess("k")
  assert.equal(gate2.remaining("k"), 0)
  assert.equal(gate2.noteFailure("k", { status: 403, kind: "risk" }), 30_000)
})

test("非冷却类失败不冷却：auth/model/permission/audit/5xx/缺失 key", () => {
  const gate = createCooldownGate()
  assert.equal(gate.noteFailure("x", { status: 403, kind: "permission" }), 0)
  assert.equal(gate.noteFailure("x", { status: 403, kind: "audit" }), 0)
  assert.equal(gate.noteFailure("x", { status: 401, kind: "auth" }), 0)
  assert.equal(gate.noteFailure("x", { status: 404, kind: "model" }), 0)
  assert.equal(gate.noteFailure("x", { status: 500, kind: "unavailable" }), 0)
  assert.equal(gate.noteFailure("x", { status: 504, kind: "timeout" }), 0)
  assert.equal(gate.noteFailure("", { status: 429 }), 0)
  assert.equal(gate.remaining("x"), 0)
  assert.equal(gate.remaining(""), 0)
})

test("apply 直接设置并 clamp 时长", () => {
  const gate = createCooldownGate({ now: () => 0 })
  assert.equal(gate.apply("a", 10), COOLDOWN_MIN_MS)
  assert.equal(gate.apply("b", 99_999_999), COOLDOWN_MAX_MS)
  assert.equal(gate.apply("c", 1_500.6), 1_501)
  assert.equal(gate.apply("d", 0), 0)
  assert.equal(gate.apply("", 5_000), 0)
  assert.equal(gate.remaining("d"), 0)
})
