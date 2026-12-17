// Single place that scrubs credentials and personal data out of text, logs and errors.

const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/gu
const BEARER_RE = /\b(Bearer|Authorization)\s+[A-Za-z0-9._~+/=-]{8,}/giu
const QUERY_SECRET_RE = /([?&](?:key|token|license|code|access_token|refresh_token)=)[^&\s"']+/giu
const COOKIE_HEADER_RE = /((?:set-)?cookie\s*:\s*)[^\r\n]+/giu
const KV_SECRET_RE = /\b(cookie|token|api[_-]?key|license|password|passwd|secret)\s*=\s*[^;\s"']+/giu
const PHONE_RE = /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}(?!\d)/gu

/** Escape a literal so it can be used in a RegExp. */
function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
}

/** Replace every exact occurrence of `secret` when it is long enough to be meaningful. */
function maskExact(text, secret) {
  const value = String(secret ?? "").trim()
  if (value.length < 4) return text
  const re = new RegExp(escapeRe(value), "gu")
  return text.replace(re, "***")
}

/** Cut to at most `max` code points without splitting surrogate pairs. */
export function clipText(value, max = 300) {
  const text = String(value ?? "")
  if (text.length <= max) return text
  let out = ""
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}…`
}

/**
 * Redact secrets in a text. `secrets` are exact values (license, cookie values) that are
 * removed before pattern-based scrubbing. Control characters are flattened so a hostile
 * upstream body cannot forge log lines.
 */
export function redactText(input, secrets = []) {
  let text = String(input ?? "")
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) text = maskExact(text, secret)
  text = text.replace(JWT_RE, "***")
  text = text.replace(BEARER_RE, "$1 ***")
  text = text.replace(QUERY_SECRET_RE, "$1***")
  text = text.replace(COOKIE_HEADER_RE, "$1***")
  text = text.replace(KV_SECRET_RE, "$1=***")
  text = text.replace(PHONE_RE, (m) => {
    const digits = m.replace(/\D/gu, "")
    if (digits.length < 11) return m
    const last4 = digits.slice(-4)
    return `***${last4}`
  })
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/[ \t]{2,}/gu, " ").trim()
}

/** Collect every secret-looking string from a cookie array (values and the raw header). */
export function secretsFromCookies(cookies = []) {
  const out = []
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (c && typeof c === "object" && c.value != null) out.push(String(c.value))
  }
  return out
}
