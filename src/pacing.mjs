// Per-account + global outbound pacing for one plugin instance: concurrency limits plus a
// minimum gap (with jitter) between request starts of the same account. Read-only hooks do
// not pass through here; only chat turns and their upstream session calls do.

import { PACING } from "./constants.mjs"

const abortError = () => Object.assign(new Error("请求已取消"), { name: "AbortError" })

export function createPacingGate({
  perAccount = PACING.perAccount,
  global: globalLimit = PACING.global,
  minIntervalMs = PACING.minIntervalMs,
  jitterPct = PACING.jitterPct,
  now = () => Date.now(),
  random = Math.random,
} = {}) {
  const waiters = []
  const activeByKey = new Map()
  const lastStart = new Map()
  let activeTotal = 0
  let timer = null

  const gapOf = (key) => {
    const last = lastStart.get(key)
    if (last === undefined) return 0
    const jitter = Math.floor(Math.min(Math.max(random(), 0), 1) * (minIntervalMs * jitterPct / 100))
    return Math.max(0, minIntervalMs + jitter - Math.max(0, now() - last))
  }

  function pump() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    let earliest = Infinity
    for (let i = 0; i < waiters.length; ) {
      const w = waiters[i]
      if (w.done) {
        waiters.splice(i, 1)
        continue
      }
      if (activeTotal >= globalLimit) break
      if ((activeByKey.get(w.key) ?? 0) >= perAccount) {
        i++
        continue
      }
      const gap = gapOf(w.key)
      if (gap > 0) {
        earliest = Math.min(earliest, gap)
        i++
        continue
      }
      waiters.splice(i, 1)
      w.done = true
      activeTotal++
      activeByKey.set(w.key, (activeByKey.get(w.key) ?? 0) + 1)
      lastStart.set(w.key, now())
      let released = false
      const release = () => {
        if (released) return
        released = true
        activeTotal = Math.max(0, activeTotal - 1)
        const left = (activeByKey.get(w.key) ?? 1) - 1
        if (left > 0) activeByKey.set(w.key, left)
        else activeByKey.delete(w.key)
        pump()
      }
      w.grant(release)
    }
    if (earliest !== Infinity) {
      timer = setTimeout(() => {
        timer = null
        pump()
      }, Math.max(1, Math.ceil(earliest)))
      timer.unref?.()
    }
  }

  /** Wait for a slot on `key`; resolves with a release() function. */
  function acquire(key, { signal } = {}) {
    if (signal?.aborted) return Promise.reject(abortError())
    return new Promise((resolve, reject) => {
      const w = { key: String(key ?? ""), done: false, grant: undefined }
      const onAbort = () => {
        if (w.done) return
        w.done = true
        const i = waiters.indexOf(w)
        if (i >= 0) waiters.splice(i, 1)
        reject(abortError())
        pump()
      }
      w.grant = (release) => {
        signal?.removeEventListener?.("abort", onAbort)
        resolve(release)
      }
      signal?.addEventListener?.("abort", onAbort, { once: true })
      waiters.push(w)
      pump()
    })
  }

  /** Convenience: run `fn` inside a paced slot. */
  async function run(key, fn, { signal } = {}) {
    const release = await acquire(key, { signal })
    try {
      return await fn()
    } finally {
      release()
    }
  }

  function reset() {
    if (timer) clearTimeout(timer)
    timer = null
    waiters.length = 0
    activeByKey.clear()
    lastStart.clear()
    activeTotal = 0
  }

  function snapshot() {
    return { activeTotal, activeByKey: Object.fromEntries(activeByKey), waiting: waiters.filter((w) => !w.done).length, keys: [...lastStart.keys()] }
  }

  return { acquire, run, reset, snapshot }
}
