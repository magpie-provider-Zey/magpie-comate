import test from "node:test"
import assert from "node:assert/strict"

import { createPacingGate } from "../../src/pacing.mjs"

test("perAccount 并发上限：超过槽位要等 release", async () => {
  const gate = createPacingGate({ perAccount: 2, global: 10, minIntervalMs: 0, jitterPct: 0 })
  const r1 = await gate.acquire("a")
  const r2 = await gate.acquire("a")
  assert.equal(gate.snapshot().activeTotal, 2)
  assert.equal(gate.snapshot().activeByKey.a, 2)

  let resolved = false
  const pending = gate.acquire("a").then((release) => {
    resolved = true
    return release
  })
  await Promise.resolve()
  assert.equal(resolved, false)
  assert.equal(gate.snapshot().waiting, 1)

  r1()
  const r3 = await pending
  assert.equal(resolved, true)
  assert.equal(gate.snapshot().activeByKey.a, 2)

  r2()
  r3()
  assert.equal(gate.snapshot().activeTotal, 0)
  assert.deepEqual(gate.snapshot().activeByKey, {})
})

test("global 并发上限：不同 key 合计不超过 global", async () => {
  const gate = createPacingGate({ perAccount: 5, global: 2, minIntervalMs: 0, jitterPct: 0 })
  const r1 = await gate.acquire("x")
  const r2 = await gate.acquire("y")
  let resolved = false
  const pending = gate.acquire("z").then((release) => {
    resolved = true
    return release
  })
  await Promise.resolve()
  assert.equal(resolved, false)
  assert.equal(gate.snapshot().activeTotal, 2)
  assert.equal(gate.snapshot().waiting, 1)

  r2()
  const r3 = await pending
  assert.equal(resolved, true)
  assert.equal(gate.snapshot().activeTotal, 2)

  r1()
  r3()
  assert.equal(gate.snapshot().activeTotal, 0)
})

test("minInterval：真实小间隔生效；fake now 前进后不再等待", async () => {
  const gate = createPacingGate({ minIntervalMs: 25, jitterPct: 0 })
  const r1 = await gate.acquire("a")
  r1()
  const started = Date.now()
  const r2 = await gate.acquire("a")
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 10, `expected a small wait, got ${elapsed}ms`)
  r2()

  let fakeNow = 10_000
  const gate2 = createPacingGate({ minIntervalMs: 500, jitterPct: 0, now: () => fakeNow })
  const r3 = await gate2.acquire("a")
  r3()
  fakeNow += 1_000
  let guardTimer
  const guard = new Promise((_, reject) => {
    guardTimer = setTimeout(() => reject(new Error("waited on minInterval after clock advanced")), 200)
  })
  const r4 = await Promise.race([gate2.acquire("a"), guard])
  clearTimeout(guardTimer)
  r4()
})

test("acquire 支持 abort；pending 取消后从队列移除", async () => {
  const gate = createPacingGate({ perAccount: 1, global: 1, minIntervalMs: 0, jitterPct: 0 })
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    () => gate.acquire("a", { signal: aborted.signal }),
    (err) => err.name === "AbortError",
  )

  const release = await gate.acquire("a")
  const ctrl = new AbortController()
  const pending = gate.acquire("a", { signal: ctrl.signal })
  await Promise.resolve()
  assert.equal(gate.snapshot().waiting, 1)
  ctrl.abort()
  await assert.rejects(pending, (err) => err.name === "AbortError")
  assert.equal(gate.snapshot().waiting, 0)
  release()
  assert.equal(gate.snapshot().activeTotal, 0)
})

test("run 成功/失败都释放槽位；release 幂等；reset 清空", async () => {
  const gate = createPacingGate({ perAccount: 1, minIntervalMs: 0, jitterPct: 0 })
  assert.equal(await gate.run("a", async () => "ok"), "ok")
  assert.equal(gate.snapshot().activeTotal, 0)
  await assert.rejects(
    () =>
      gate.run("a", async () => {
        throw new Error("boom")
      }),
    /boom/u,
  )
  assert.equal(gate.snapshot().activeTotal, 0)

  const release = await gate.acquire("a")
  assert.equal(gate.snapshot().activeTotal, 1)
  release()
  release()
  assert.equal(gate.snapshot().activeTotal, 0)

  gate.reset()
  assert.deepEqual(gate.snapshot().keys, [])
  assert.equal(gate.snapshot().activeTotal, 0)
})
