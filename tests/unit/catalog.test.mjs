import test from "node:test"
import assert from "node:assert/strict"

import { accountKeyOf, createCatalog } from "../../src/catalog.mjs"

const flush = () => new Promise((resolve) => setImmediate(resolve))
const row = (name) => [{ modelId: `${name}_0123456789abcdef`, displayName: name }]

test("TTL 内不再调用 fetchList", async () => {
  let clock = 1_000
  let calls = 0
  const catalog = createCatalog({
    fetchList: async () => {
      calls += 1
      return row("a")
    },
    ttlMs: 1_000,
    lastGoodMs: 5_000,
    now: () => clock,
  })
  const first = await catalog.read("test-license-1234")
  const second = await catalog.read("test-license-1234")
  assert.equal(calls, 1)
  assert.equal(first, second)
  clock += 999
  await catalog.read("test-license-1234")
  assert.equal(calls, 1)
  clock += 1
  await catalog.read("test-license-1234")
  assert.equal(calls, 2)
})

test("并发 N 路只调 1 次（single-flight）", async () => {
  let calls = 0
  let release
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const catalog = createCatalog({
    fetchList: () => {
      calls += 1
      return pending
    },
    ttlMs: 10_000,
  })
  const jobs = [catalog.read("lic"), catalog.read("lic"), catalog.read("lic"), catalog.read("lic")]
  await flush()
  assert.equal(calls, 1)
  assert.equal(catalog.inflightSize, 1)
  release(row("shared"))
  const results = await Promise.all(jobs)
  assert.equal(calls, 1)
  assert.equal(catalog.inflightSize, 0)
  for (const list of results) assert.equal(list, results[0])
  assert.equal(results[0][0].modelId, "shared_0123456789abcdef")
})

test("过期后立即返回旧值并后台刷新 1 次", async () => {
  let clock = 0
  let calls = 0
  let resolveSecond
  const catalog = createCatalog({
    fetchList: () => {
      calls += 1
      if (calls === 1) return Promise.resolve(row("first"))
      return new Promise((resolve) => {
        resolveSecond = resolve
      })
    },
    ttlMs: 100,
    lastGoodMs: 1_000,
    now: () => clock,
  })
  const first = await catalog.read("lic")
  assert.equal(calls, 1)
  clock = 150
  const stale = await catalog.read("lic")
  assert.equal(stale, first)
  assert.equal(calls, 2)
  // 刷新还在途：再读仍立即拿到旧值，也不触发第二次刷新
  const concurrent = await catalog.read("lic")
  assert.equal(concurrent, first)
  assert.equal(calls, 2)
  resolveSecond(row("second"))
  await flush()
  await flush()
  assert.equal(calls, 2)
  assert.equal(catalog.peek("lic")[0].modelId, "second_0123456789abcdef")
  const fresh = await catalog.read("lic")
  assert.equal(calls, 2)
  assert.equal(fresh[0].modelId, "second_0123456789abcdef")
})

test("刷新失败：last-good 窗口内继续返回旧值，超过后无缓存时抛错", async () => {
  let clock = 0
  let calls = 0
  let fail = false
  const catalog = createCatalog({
    fetchList: async () => {
      calls += 1
      if (fail) throw new Error("upstream boom")
      return row("good")
    },
    ttlMs: 100,
    lastGoodMs: 1_000,
    now: () => clock,
  })
  const good = await catalog.read("lic")
  assert.equal(calls, 1)
  clock = 200
  fail = true
  const stale1 = await catalog.read("lic")
  assert.equal(stale1, good)
  assert.equal(calls, 2)
  await flush()
  await flush()
  assert.equal(catalog.peek("lic")[0].modelId, "good_0123456789abcdef")

  clock = 500
  const stale2 = await catalog.read("lic")
  assert.equal(stale2, good)
  assert.equal(calls, 3)
  await flush()
  await flush()

  clock = 1_001
  await assert.rejects(() => catalog.read("lic"), /upstream boom/u)
  assert.equal(calls, 4)
})

test("失败不缓存：下一次会重新调用 fetchList", async () => {
  let clock = 0
  let calls = 0
  let fail = true
  const catalog = createCatalog({
    fetchList: async () => {
      calls += 1
      if (fail) throw new Error("network down")
      return row("ok")
    },
    ttlMs: 5_000,
    now: () => clock,
  })
  await assert.rejects(() => catalog.read("lic"), /network down/u)
  assert.equal(calls, 1)
  assert.equal(catalog.size, 0)
  assert.equal(catalog.peek("lic"), undefined)
  fail = false
  const list = await catalog.read("lic")
  assert.equal(calls, 2)
  assert.equal(list[0].modelId, "ok_0123456789abcdef")
  assert.equal(catalog.size, 1)
})

test("空目录当失败处理且不缓存；下次可重试", async () => {
  let calls = 0
  let empty = true
  const catalog = createCatalog({
    fetchList: async () => {
      calls += 1
      return empty ? [] : row("later")
    },
    ttlMs: 5_000,
  })
  await assert.rejects(() => catalog.read("lic"), /模型目录为空/u)
  assert.equal(calls, 1)
  assert.equal(catalog.size, 0)
  empty = false
  const list = await catalog.read("lic")
  assert.equal(calls, 2)
  assert.equal(list[0].modelId, "later_0123456789abcdef")
})

test("map key 不是明文 license（hashed）；clear 后 size 0", async () => {
  const keyA = accountKeyOf("test-license-1234")
  const keyB = accountKeyOf("other-license")
  assert.match(keyA, /^[0-9a-f]{24}$/u)
  assert.equal(keyA.includes("test-license-1234"), false)
  assert.notEqual(keyA, keyB)
  assert.equal(keyA, accountKeyOf("test-license-1234"))

  let calls = 0
  const catalog = createCatalog({
    fetchList: async () => {
      calls += 1
      return row("cached")
    },
    ttlMs: 60_000,
  })
  await catalog.read("test-license-1234")
  assert.equal(catalog.size, 1)
  assert.ok(catalog.peek("test-license-1234"))
  catalog.clear()
  assert.equal(catalog.size, 0)
  assert.equal(catalog.peek("test-license-1234"), undefined)
  await catalog.read("test-license-1234")
  assert.equal(calls, 2)
})

test("force 不走普通 inflight，可强制重新 fetch", async () => {
  let calls = 0
  let resolveNormal
  const catalog = createCatalog({
    fetchList: () => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveNormal = resolve
        })
      }
      if (calls === 2) return Promise.resolve(row("forced"))
      return Promise.resolve(row("forced-2"))
    },
    ttlMs: 100_000,
  })
  const normalJob = catalog.read("lic")
  await flush()
  assert.equal(calls, 1)
  assert.equal(catalog.inflightSize, 1)

  // 普通请求还在途时，force 另开一条 fetch 路径
  const forced = await catalog.read("lic", { force: true })
  assert.equal(calls, 2)
  assert.equal(forced[0].modelId, "forced_0123456789abcdef")

  resolveNormal(row("normal"))
  const normal = await normalJob
  assert.equal(normal[0].modelId, "normal_0123456789abcdef")
  // 普通旧请求晚到不能把 force 拿到的新列表覆盖回去
  assert.equal(catalog.peek("lic")[0].modelId, "forced_0123456789abcdef")

  // 即使缓存新鲜，force 也会重新 fetch
  const forcedAgain = await catalog.read("lic", { force: true })
  assert.equal(calls, 3)
  assert.equal(forcedAgain[0].modelId, "forced-2_0123456789abcdef")
})
