// Per-account cooldown after upstream responses that will not change by retrying at once.
// 429 follows Retry-After (clamped 1s..30min); 402 quota cools 30min; 403 risk cools
// exponentially (30s, 60s, ... max 10min) and resets on success. Model-level / permission
// failures never cool the account. During a cooldown the handler returns a local 429 with
// Retry-After and sends nothing upstream.

import {
  COOLDOWN_MIN_MS,
  COOLDOWN_MAX_MS,
  COOLDOWN_429_DEFAULT_MS,
  COOLDOWN_402_MS,
  COOLDOWN_403_BASE_MS,
  COOLDOWN_403_MAX_MS,
} from "./constants.mjs"

export function createCooldownGate({
  now = () => Date.now(),
  maxMs = COOLDOWN_MAX_MS,
  minMs = COOLDOWN_MIN_MS,
  default429Ms = COOLDOWN_429_DEFAULT_MS,
  quota402Ms = COOLDOWN_402_MS,
  riskBaseMs = COOLDOWN_403_BASE_MS,
  riskMaxMs = COOLDOWN_403_MAX_MS,
} = {}) {
  const untilByKey = new Map()
  const strikesByKey = new Map() // 403 risk exponential backoff counter

  function remaining(key) {
    if (!key) return 0
    const until = untilByKey.get(key)
    if (!until) return 0
    if (now() >= until) {
      untilByKey.delete(key)
      return 0
    }
    return until - now()
  }

  function apply(key, ms) {
    if (!key || !(ms > 0)) return 0
    const capped = Math.min(Math.max(Math.round(ms), minMs), maxMs)
    untilByKey.set(key, Math.max(untilByKey.get(key) ?? 0, now() + capped))
    return remaining(key)
  }

  /**
   * Record a failure. `kind`: "quota" (429/402), "risk" (403 risk), "auth" / "model" /
   * "permission" (no cooldown). Returns remaining ms (0 = not cooled).
   */
  function noteFailure(key, { status = 0, retryAfterMs = 0, kind = "" } = {}) {
    if (!key) return 0
    if (status === 402) return apply(key, quota402Ms)
    if (status === 429) {
      const hinted = Number(retryAfterMs) > 0 ? retryAfterMs : default429Ms
      return apply(key, hinted)
    }
    if (status === 403 && kind === "risk") {
      const n = strikesByKey.get(key) ?? 0
      const ms = Math.min(riskBaseMs * 2 ** Math.min(n, 20), riskMaxMs)
      strikesByKey.set(key, n + 1)
      return apply(key, ms)
    }
    return 0
  }

  function noteSuccess(key) {
    if (!key) return
    untilByKey.delete(key)
    strikesByKey.delete(key)
  }

  function reset() {
    untilByKey.clear()
    strikesByKey.clear()
  }

  function snapshot() {
    return { cooled: [...untilByKey.keys()], strikes: Object.fromEntries(strikesByKey) }
  }

  return { remaining, apply, noteFailure, noteSuccess, reset, snapshot }
}
