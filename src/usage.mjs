// Points card for the Comate account. GET /api/user/agent/balance with the Baidu cookie
// returns four buckets (seat / addon / gift / standalone). Success is cached 60s, failure
// 5s; a stale good value is served immediately while one background refresh runs.

import { HOST, REQUEST_TIMEOUT_MS, USAGE_TTL_MS, USAGE_FAIL_TTL_MS, USER_AGENT } from "./constants.mjs"
import { cookiesOf, cookieHeaderOf, accountKeyOf, licenseOf } from "./auth.mjs"
import { redactText, secretsFromCookies } from "./redact.mjs"

const BUCKETS = [
  ["seatPoints", "席位积分"],
  ["addonPoints", "增购积分"],
  ["giftPoints", "赠送积分"],
  ["standalonePackPoints", "独立积分包"],
]

const num = (v) => {
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function packOf(raw) {
  if (!raw || typeof raw !== "object") return { used: 0, total: 0, available: 0 }
  const total = Math.max(0, num(raw.totalPoints ?? raw.total))
  const used = Math.max(0, num(raw.usedPoints ?? raw.used))
  const availRaw = raw.availablePoints ?? raw.available
  const available = availRaw != null ? Math.max(0, num(availRaw)) : Math.max(0, total - used)
  return { used, total, available }
}

/** "2027-01-10 06:29:56" (Beijing) → ISO string; "" when unparsable. */
export function toIsoFromBeijing(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/u.exec(String(text ?? "").trim())
  if (!m) return ""
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toISOString() : ""
}

/** Turn the balance payload into magpie auth.usage fields. */
export function formatUsage(balance, { user = "Comate" } = {}) {
  const data = balance && typeof balance === "object" ? balance : {}
  const packs = BUCKETS.map(([key, name]) => ({ name, ...packOf(data[key]) }))
  const total = packs.reduce((s, p) => s + p.total, 0)
  const used = packs.reduce((s, p) => s + p.used, 0)
  const available = packs.reduce((s, p) => s + p.available, 0)
  const windows = []
  if (total > 0) {
    const win = {
      name: "积分",
      used: (100 * used) / total,
      amount: used,
      limit: total,
      unit: "积分",
      display: `${used.toFixed(2)} / ${total.toFixed(2)}`,
    }
    const reset = toIsoFromBeijing(data.seatPointsNextUpdate)
    if (reset) win.resetsAt = reset
    windows.push(win)
  } else {
    // 没有剩余额度：used=100 才表示「已用完」，used=0 会被宿主当成满额参与路由。
    windows.push({ name: "积分", used: 100, display: "0 积分", unit: "积分" })
  }
  const seatTotal = packs[0].total
  const planBits = ["Comate"]
  if (seatTotal > 0) planBits.push(`席位 ${Math.round(seatTotal).toLocaleString("en-US")} 分/月`)
  return {
    plan: planBits.join(" · "),
    user: String(user || "Comate"),
    windows,
    balance: `${available.toFixed(2)} 积分`,
    signIn: "kept",
  }
}

async function fetchBalance(cookieHeader, { fetchImpl, signal, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), Math.max(1, timeoutMs))
  const onAbort = () => ctrl.abort(signal?.reason)
  if (signal) signal.aborted ? ctrl.abort(signal.reason) : signal.addEventListener("abort", onAbort, { once: true })
  try {
    const res = await f(`${HOST}/api/user/agent/balance`, {
      method: "GET",
      headers: { Accept: "application/json", Cookie: cookieHeader, Referer: `${HOST}/zh/user`, "User-Agent": USER_AGENT },
      redirect: "manual",
      signal: ctrl.signal,
    })
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
      throw Object.assign(new Error("Comate 网页登录态已失效，积分卡片不可用"), { signIn: "expired", status: 401 })
    }
    const text = await res.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error(`积分接口返回非 JSON（HTTP ${res.status}）`)
    }
    if (String(json?.status ?? "").toUpperCase() === "FORBIDDEN" || Number(json?.code) === 401) {
      throw Object.assign(new Error("Comate 网页登录态已失效，积分卡片不可用"), { signIn: "expired", status: 401 })
    }
    if (!res.ok) throw new Error(`积分接口 HTTP ${res.status}`)
    if (!json?.data || typeof json.data !== "object") throw new Error("积分接口没有返回数据")
    return json.data
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.("abort", onAbort)
  }
}

export function createUsageReader({
  fetchImpl,
  now = () => Date.now(),
  ttlMs = USAGE_TTL_MS,
  failTtlMs = USAGE_FAIL_TTL_MS,
} = {}) {
  const cache = new Map() // key → { value, at, ok }
  const inflight = new Map()

  function remember(key, value, ok) {
    cache.set(key, { value, at: now(), ok })
    while (cache.size > 16) cache.delete(cache.keys().next().value)
    return value
  }

  async function refresh(key, cookieHeader, user, signal) {
    if (inflight.has(key)) return inflight.get(key)
    const job = (async () => {
      try {
        const data = await fetchBalance(cookieHeader, { fetchImpl, signal })
        return remember(key, formatUsage(data, { user }), true)
      } catch (err) {
        const expired = err?.signIn === "expired"
        const secrets = [cookieHeader]
        const value = {
          error: redactText(err?.message || "积分查询失败", secrets).slice(0, 200),
          signIn: expired ? "expired" : "kept",
          windows: [],
        }
        if (!expired) remember(key, value, false)
        return value
      } finally {
        inflight.delete(key)
      }
    })()
    inflight.set(key, job)
    return job
  }

  /** auth.usage implementation. Never throws: returns { error, signIn } instead. */
  async function read(auth, { signal } = {}) {
    const cookies = cookiesOf(auth)
    if (!cookies.length) {
      // License-only login (no Baidu Cookie): no error banner — the points card stays empty.
      return {
        user: String(auth?.accountId || auth?.name || "Comate"),
        signIn: "kept",
        windows: [],
      }
    }
    const cookieHeader = cookieHeaderOf(cookies)
    const key = accountKeyOf(licenseOf(auth) || cookieHeader)
    const hit = cache.get(key)
    const fresh = hit && now() - hit.at < (hit.ok ? ttlMs : failTtlMs)
    if (fresh) return hit.value
    if (hit?.ok) {
      // Stale-while-revalidate: answer now, refresh in the background (single-flight).
      refresh(key, cookieHeader, auth?.name || auth?.accountId || "Comate", undefined).catch(() => {})
      return hit.value
    }
    return refresh(key, cookieHeader, auth?.name || auth?.accountId || "Comate", signal)
  }

  return { read, clear: () => cache.clear(), get size() { return cache.size } }
}

export { secretsFromCookies }
