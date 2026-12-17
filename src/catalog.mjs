// Per-account Comate model catalog cache.
//
// Rules: TTL + single-flight + last-good, failures are never cached. A stale entry is
// returned immediately while one background refresh runs; when the refresh fails the old
// list keeps serving only inside the last-good window, after that the error is thrown.
// Keys are a SHA-256 prefix of the license (no plaintext credential in a Map key).

import { createHash } from "node:crypto"
import {
  CATALOG_TTL_MS,
  CATALOG_LAST_GOOD_MS,
  CATALOG_MAX_ENTRIES,
} from "./constants.mjs"
import { findRawModel, filterUsable } from "./models.mjs"

export function accountKeyOf(license) {
  return createHash("sha256").update(`comate:${String(license ?? "")}`).digest("hex").slice(0, 24)
}

export function createCatalog({
  fetchList,
  ttlMs = CATALOG_TTL_MS,
  lastGoodMs = CATALOG_LAST_GOOD_MS,
  maxEntries = CATALOG_MAX_ENTRIES,
  now = () => Date.now(),
  logger,
} = {}) {
  if (typeof fetchList !== "function") throw new TypeError("createCatalog: fetchList is required")
  const map = new Map() // accountKey → { list, at, goodAt }
  const inflight = new Map() // accountKey → Promise
  const forceInflight = new Map()
  const storedSeq = new Map() // accountKey → newest fetch sequence that landed in `map`
  let seq = 0
  let epoch = 0 // bumped by clear(); fetches started before it must not write back

  const prune = () => {
    const t = now()
    for (const [key, entry] of map) {
      if (t - entry.goodAt > lastGoodMs) map.delete(key)
    }
    while (map.size > maxEntries) map.delete(map.keys().next().value)
  }

  function store(key, list) {
    const t = now()
    map.delete(key)
    map.set(key, { list, at: t, goodAt: t })
    prune()
  }

  function staleServing(entry) {
    return entry && now() - entry.goodAt <= lastGoodMs ? entry.list : undefined
  }

  async function fetchAndStore(license, key, signal, mySeq, myEpoch) {
    const raw = await fetchList(license, { signal })
    if (!Array.isArray(raw) || raw.length === 0) throw new Error("Comate 模型目录为空")
    const list = filterUsable(raw)
    // A force refresh and an ordinary refresh may race; never let the older answer win.
    if (myEpoch === epoch && mySeq >= (storedSeq.get(key) ?? 0)) {
      storedSeq.set(key, mySeq)
      store(key, list)
    }
    return list
  }

  /**
   * Read the catalog for a license.
   * @param {string} license
   * @param {{signal?: AbortSignal, force?: boolean}} [opts]
   */
  async function read(license, { signal, force = false } = {}) {
    const key = accountKeyOf(license)
    const entry = map.get(key)
    if (!force && entry && now() - entry.at < ttlMs) return entry.list

    // Stale-while-revalidate: every caller gets the old list now; one background refresh runs.
    if (!force && entry) {
      const old = staleServing(entry)
      if (old) {
        if (!inflight.has(key) && !forceInflight.has(key)) {
          const mySeq = ++seq
          const myEpoch = epoch
          const job = fetchAndStore(license, key, undefined, mySeq, myEpoch)
            .catch((err) => {
              logger?.debug?.(`comate catalog refresh failed: ${err?.message ?? err}`)
              return undefined
            })
            .finally(() => {
              if (inflight.get(key) === job) inflight.delete(key)
            })
          inflight.set(key, job)
        }
        return old
      }
    }

    const jobs = force ? forceInflight : inflight
    if (jobs.has(key)) return jobs.get(key)

    const mySeq = ++seq
    const myEpoch = epoch
    const job = fetchAndStore(license, key, signal, mySeq, myEpoch)
      .catch((err) => {
        const old = staleServing(entry)
        if (old) return old
        throw err
      })
      .finally(() => {
        if (jobs.get(key) === job) jobs.delete(key)
      })
    jobs.set(key, job)
    return job
  }

  /** Last list seen for a license, fresh or stale, without any network. */
  function peek(license) {
    const entry = map.get(accountKeyOf(license))
    return entry ? entry.list : undefined
  }

  /** Raw-entry lookup by public id, raw id, or raw base. */
  function findModel(license, requested) {
    const list = peek(license)
    if (!list) return undefined
    return findRawModel(list, requested)
  }

  function clear() {
    epoch += 1
    map.clear()
    inflight.clear()
    forceInflight.clear()
    storedSeq.clear()
  }

  return {
    read,
    peek,
    findModel,
    clear,
    get size() {
      return map.size
    },
    get inflightSize() {
      return inflight.size + forceInflight.size
    },
  }
}
