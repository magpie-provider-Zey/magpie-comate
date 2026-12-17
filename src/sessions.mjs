// Comate conversation reuse.
//
// Official clients keep one Comate conversation+task per chat and send only the new user
// query (plus tool results) on later turns; the server keeps the history. OpenAI callers
// resend the whole history, so we recognize a continuation by hashing the message chain:
//
//   key = H(scope, m1, …, mk, our reply)
//   scope = H(license) + model public id + system prompt + tool schemas + tool mode
//
// A later request whose messages start with exactly that prefix continues the same Comate
// task with only the messages after it. Anything else starts a fresh conversation.
// Entries are claimed (removed) when used, so a retry never replays a turn the server has.
// Memory only; the license is kept only as a hash.

import { createHash } from "node:crypto"
import { textOf } from "./translate.mjs"

export const SESSION_DEFAULTS = Object.freeze({ ttlMs: 30 * 60 * 1000, max: 200 })

const sha = (s) => createHash("sha256").update(s).digest("hex")
const normSpace = (s) => String(s ?? "").replace(/\s+/gu, " ").trim()

/** Canonical form of one message, tolerant to what clients/gateways re-serialize. */
export function canonMessage(m) {
  if (!m) return ""
  if (m.role === "assistant") {
    const calls = (m.tool_calls || []).map((c) => `${c.id}:${c.function?.name ?? ""}`).join(",")
    return `assistant|${normSpace(textOf(m.content))}|${calls}`
  }
  if (m.role === "tool") return `tool|${m.tool_call_id ?? ""}|${normSpace(textOf(m.content))}`
  if (m.role === "function") return `function|${m.name ?? ""}|${normSpace(textOf(m.content))}`
  return `${m.role}|${normSpace(textOf(m.content))}`
}

export function replyMessage(text, calls) {
  return { role: "assistant", content: text, tool_calls: calls.map((c) => ({ id: c.id, function: { name: c.name } })) }
}

export function licenseHash(license) {
  return sha(`comate-license:${String(license ?? "")}`)
}

export function sessionScope(license, modelPublicId, systemText, tools) {
  return sha(
    `${licenseHash(license)}|${sha(String(modelPublicId ?? ""))}|${sha(normSpace(systemText))}|${sha(JSON.stringify(tools ?? []))}`,
  )
}

/** h[k] = hash of the first k messages under scope (h[0] = scope). */
export function chainHashes(scope, messages) {
  const h = [scope]
  for (const m of messages) h.push(sha(`${h[h.length - 1]}\n${canonMessage(m)}`))
  return h
}

export const extendHash = (prev, m) => sha(`${prev}\n${canonMessage(m)}`)

export function createSessionStore({ ttlMs = SESSION_DEFAULTS.ttlMs, max = SESSION_DEFAULTS.max, now = () => Date.now() } = {}) {
  const map = new Map() // key → { entry, at }; insertion order = LRU
  const live = (key) => {
    const v = map.get(key)
    if (!v) return undefined
    if (now() - v.at > ttlMs) {
      map.delete(key)
      return undefined
    }
    return v
  }
  return {
    has: (key) => !!live(key),
    /** Remove and return a live entry. */
    take(key) {
      const v = live(key)
      if (!v) return undefined
      map.delete(key)
      return v.entry
    },
    set(key, entry) {
      map.delete(key)
      map.set(key, { entry, at: now() })
      while (map.size > max) map.delete(map.keys().next().value)
    },
    get size() {
      return map.size
    },
    clear: () => map.clear(),
  }
}

/**
 * Find the newest cached state that the conversation extends.
 * @returns {{index:number, entry:object, delta:Array}|undefined}
 */
export function findContinuation(store, hashes, convo) {
  for (let i = convo.length - 1; i >= 1; i--) {
    if (convo[i - 1]?.role !== "assistant") continue
    if (!store.has(hashes[i])) continue
    const delta = convo.slice(i)
    if (!delta.length || delta.some((m) => m.role !== "user" && m.role !== "tool" && m.role !== "function")) return undefined
    const entry = store.take(hashes[i])
    return entry ? { index: i, entry, delta } : undefined
  }
  return undefined
}

/** Turn the new messages into one Comate turn on the existing task. */
export function buildDelta(delta, pendingNative = {}, callNames = {}, carryResults = []) {
  const toolUseResults = [...(carryResults ?? [])]
  const lines = []
  let userText = ""
  for (const m of delta) {
    const text = textOf(m.content)
    if (m.role === "tool" && pendingNative[m.tool_call_id]) {
      const p = pendingNative[m.tool_call_id]
      toolUseResults.push({ id: m.tool_call_id, name: p.name, success: true, params: p.params ?? {}, message: text })
    } else if (m.role === "tool" || m.role === "function") {
      lines.push(`<tool_result id="${m.tool_call_id ?? ""}" name="${m.name || callNames[m.tool_call_id] || ""}">\n${text}\n</tool_result>`)
    } else if (m.role === "user") {
      userText += (userText ? "\n\n" : "") + text
    }
  }
  if (!lines.length && !userText) return { query: "", toolUseResults, isUserQuery: false }
  const query = [lines.join("\n"), userText || (lines.length ? "Continue: use the tool results above to proceed with the task." : "")].filter(Boolean).join("\n\n")
  return { query, toolUseResults, isUserQuery: true }
}
