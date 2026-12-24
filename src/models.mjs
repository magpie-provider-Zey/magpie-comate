// Comate model catalog → magpie model entries.
//
// Facts come only from what GET /api/v2/api/models/available returns (no per-family guesses):
//   modelId (has a deployment suffix), displayName, maxContextWindow (K tokens), ratio ("0.3x"),
//   supportImage, supportThinking, thinkingConfig.switchable, effortConfig.{levels,defaultLevel}.
//
// Public ids are clean slugs derived from the display name (no "/" and no hash suffix);
// the raw upstream modelId stays on api.id / apiId and is the only value sent upstream.
// Context: >= 1,000,000 is advertised as exactly 1,000,000 so the UI renders "1M";
// below that the real value is kept and a K tag (max 16 chars) carries the short label.

import {
  BASE,
  SDK,
  CONTEXT_NORMALIZED_LIMIT,
  TAG_MAX_LENGTH,
} from "./constants.mjs"

export const EFFORT_ORDER = Object.freeze(["low", "medium", "high", "max"])
export const DEFAULT_PUBLIC_ID = "comate"

export const alnumOf = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")

/** "0.3x" / "1x" / 0.3 → 0.3 (0 when missing or unparsable). */
export function num(value) {
  const n = typeof value === "string" ? Number(value.trim().replace(/^[x×]\s*|\s*[x×]$/giu, "")) : value
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0
}

/** maxContextWindow is K tokens (the official extension does 1e3 * value). */
export function contextTokens(value) {
  const n = num(value)
  return n > 0 ? Math.round(n * 1000) : 0
}

/** Display name → clean public slug: lower-case, spaces to dashes, only [a-z0-9._-]. */
export function slugOf(name) {
  const raw = String(name ?? "").trim().toLowerCase()
  const slug = raw
    .replace(/\s+/gu, "-")
    .replace(/[^a-z0-9._-]/gu, "")
    .replace(/-+/gu, "-")
    .replace(/^[-._]+|[-._]+$/gu, "")
  return slug || ""
}

/** The raw modelId without its deployment suffix: "glm-5.4_<hash>" → "glm-5.4". */
export function rawBase(modelId) {
  const id = String(modelId ?? "").trim()
  const match = /^(.*?)_[0-9a-fA-F]{16,}$/u.exec(id)
  return match ? match[1] : id
}

// Fingerprint-verified identity (magpie Model Lab, 2026-12-18; 3 samples, decision=scored,
// verified=true, mismatch=false). Comate's three DeepSeek catalog rows all answered as
// deepseek-v4.1-flash-1214 (p=0.9940-0.9999); the canonical row is the cheapest (0.3x, image +
// effort levels) and gets the aligned public id and display name. Keyed by the exact raw
// modelId (deployment hash): if Comate redeploys a row under a new hash, the override stops
// applying and the row must be fingerprinted again.
export const VERIFIED_MODELS = Object.freeze({
  "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066": Object.freeze({
    publicId: "deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
  }),
})

// Same fingerprint run: these two upstream rows are the same real model as the canonical row
// above, at equal-or-higher advertised ratio (V4 Pro is 1x). Keep only the cheapest row in
// the exposed catalog; the dropped rows are not listed and no longer resolve by id.
export const DROPPED_MODELS = Object.freeze({
  "deepseek-v4-flash_a8668ea86c3d40e7ad1f8ee45715d447": "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066",
  "deepseek-v4-pro_4ba5277b630243be9eeb19fe48f853fa": "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066",
})

export function isDroppedModel(raw) {
  const id = String(raw?.modelId ?? raw?.id ?? "").trim()
  return Object.prototype.hasOwnProperty.call(DROPPED_MODELS, id)
}

export function levelsOf(raw) {
  const levels = raw?.effortConfig?.levels
  if (!Array.isArray(levels)) return []
  const out = []
  for (const item of levels) {
    const value = typeof item === "string" ? item : item?.value
    if (typeof value === "string" && value && !out.includes(value)) out.push(value)
  }
  return out
}

export function profileOf(raw) {
  const id = String(raw?.modelId ?? raw?.id ?? "").trim()
  const upstreamName = String(raw?.displayName || raw?.name || id).trim()
  const verified = VERIFIED_MODELS[id]
  const name = verified?.name || upstreamName
  const auto = raw?.requestType === "COMATE_DEFAULT_MODE"
  const levels = levelsOf(raw)
  const def = raw?.effortConfig?.defaultLevel
  const contextRaw = contextTokens(raw?.maxContextWindow)
  const switchable = raw?.thinkingConfig?.switchable === true
  return {
    id,
    rawId: id,
    publicId: verified?.publicId || slugOf(upstreamName) || (rawBase(id).replace(/[^a-z0-9._-]/gu, "") || DEFAULT_PUBLIC_ID),
    name,
    upstreamName,
    verified: Boolean(verified),
    auto,
    contextRaw,
    contextLimit: contextRaw >= CONTEXT_NORMALIZED_LIMIT ? CONTEXT_NORMALIZED_LIMIT : contextRaw,
    contextTag: contextRaw > 0 && contextRaw < CONTEXT_NORMALIZED_LIMIT ? `${Math.round(contextRaw / 1000)}K` : "",
    thinking: !auto && raw?.supportThinking === true,
    switchable,
    levels,
    defaultLevel: levels.includes(def) ? def : levels[0],
    image: raw?.supportImage === true,
    rate: num(raw?.ratio),
    ratioText: typeof raw?.ratio === "string" ? raw.ratio.trim() : "",
  }
}

/** Efforts an agent may pick: effortConfig levels, plus "none" only when switchable. */
export function effortsOf(profile) {
  if (!profile?.thinking) return []
  if (!profile.levels.length && !profile.switchable) return []
  const lv = profile.levels.length ? profile.levels : ["high"]
  return profile.switchable ? ["none", ...lv] : lv
}

/** Nearest offered level not above the asked one, else the lowest offered. */
export function clampLevel(asked, levels) {
  if (!Array.isArray(levels) || !levels.length) return undefined
  if (levels.includes(asked)) return asked
  const want = EFFORT_ORDER.indexOf(asked)
  if (want < 0) return undefined
  const below = levels.filter((l) => EFFORT_ORDER.includes(l) && EFFORT_ORDER.indexOf(l) <= want)
  return below.length ? below[below.length - 1] : levels[0]
}

export function budgetEffort(budget) {
  const b = Number(budget)
  if (b === -1 || !Number.isFinite(b)) return ""
  if (b <= 0) return "none"
  if (b <= 1024) return "low"
  if (b <= 8192) return "medium"
  if (b <= 24576) return "high"
  return "max"
}

/** Effort asked for by the request: X-Magpie-Effort, reasoning_effort, reasoning.effort, thinking. */
export function askedEffort(body, headerEffort) {
  let e = String(headerEffort ?? "").trim().toLowerCase()
  if (!e) e = String(body?.reasoning_effort ?? body?.reasoning?.effort ?? "").trim().toLowerCase()
  if (!e && body?.thinking && typeof body.thinking === "object") {
    const t = body.thinking
    e = t.type === "disabled" ? "none" : t.type === "enabled" ? budgetEffort(t.budget_tokens) : ""
  }
  if (e === "auto" || e === "default") e = ""
  if (e === "xhigh") e = "max"
  if (e === "minimal") e = "low+off"
  return e || undefined
}

/**
 * thinkingEnabled / effort for the execute body (undefined = omit), as comatecli does:
 * thinkingEnabled only when thinkingConfig.switchable is true; effort only when effortConfig
 * has levels (asked clamped, else defaultLevel); nothing for auto / unknown models.
 */
export function resolveThinking(profile, asked) {
  if (!profile || !profile.id || profile.auto || !profile.thinking) return {}
  const off = asked === "none" || asked === "low+off"
  const want = asked === "low+off" ? "low" : asked
  const out = {}
  if (profile.switchable) out.thinkingEnabled = asked ? !off : true
  if (profile.levels.length) out.effort = (want && !off && clampLevel(want, profile.levels)) || profile.defaultLevel
  return out
}

export function thinkingFor(body, rawModel, effortHeader) {
  if (!rawModel) return {}
  return resolveThinking(profileOf(rawModel), askedEffort(body, effortHeader))
}

/** Copy an existing tag, clipped to 16 UTF-16 units without splitting a surrogate pair. */
export function clipTag(value, max = TAG_MAX_LENGTH) {
  const text = String(value ?? "").trim()
  if (text.length <= max) return text
  let out = ""
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}…`
}

/** Merge an existing tag under the context K tag ("259K · Free"); total ≤ 16 units. */
export function mergeModelTag(contextTag, existingTag) {
  const context = String(contextTag ?? "").trim()
  const base = String(existingTag ?? "").trim()
  if (!context) return clipTag(base)
  if (!base || base === context) return clipTag(context)
  const full = `${context} · ${base}`
  return full.length <= TAG_MAX_LENGTH ? full : clipTag(full)
}

/** Whether a raw catalog entry looks usable for this account. Unknown values are kept. */
const BAD_HEALTH = new Set(["UNAVAILABLE", "DISABLED", "OFFLINE", "DEPRECATED", "BANNED"])
export function isUsable(raw) {
  if (!raw || typeof raw !== "object") return false
  const id = String(raw.modelId ?? raw.id ?? "").trim()
  if (!id) return false
  if (isDroppedModel(raw)) return false
  if (raw.enabled === false) return false
  if (raw.disabled === true || raw.available === false) return false
  const health = String(raw.health ?? "").trim().toUpperCase()
  if (health && BAD_HEALTH.has(health)) return false
  if (raw.requestType === "COMATE_DEFAULT_MODE") return false
  return true
}

/** Filter the account's catalog; only when the filter empties it fall back to the raw list. */
export function filterUsable(list) {
  const rows = Array.isArray(list) ? list : []
  const usable = rows.filter(isUsable)
  return usable.length ? usable : rows
}

/** Turn one raw catalog entry into a magpie/OpenCode model entry. */
export function modelEntry(raw, { baseUrl = BASE } = {}) {
  const p = profileOf(raw)
  if (!p.id) return undefined
  const efforts = effortsOf(p)
  const inputs = p.image ? ["text", "image"] : ["text"]
  const limit = p.contextLimit > 0 ? { context: p.contextLimit } : undefined
  const tag = mergeModelTag(p.contextTag, raw?.tag)
  return {
    id: p.publicId,
    name: p.name,
    apiId: p.rawId,
    api: { id: p.rawId, url: baseUrl, npm: SDK },
    status: "active",
    ...(p.rate > 0 ? { rate: p.rate } : {}),
    free: false,
    ...(limit ? { limit } : {}),
    ...(tag ? { tag } : {}),
    tool_call: true,
    toolcall: true,
    attachment: p.image,
    reasoning: p.thinking,
    modalities: { input: [...inputs], output: ["text"] },
    ...(efforts.length
      ? { variants: Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }])) }
      : {}),
    capabilities: {
      temperature: false,
      reasoning: p.thinking,
      toolcall: true,
      attachment: p.image,
      efforts: [...efforts],
      input: { text: true, image: p.image, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  }
}

/** Make public ids unique across one catalog (collisions fall back to the raw base). */
export function entriesOf(rawList, opts = {}) {
  const out = {}
  const used = new Set()
  const rows = Array.isArray(rawList) ? rawList : []
  for (const raw of rows) {
    if (isDroppedModel(raw)) continue
    const p = profileOf(raw)
    if (!p.id) continue
    let id = p.publicId
    const entry = modelEntry(raw, opts)
    if (!entry) continue
    if (used.has(id)) {
      const alt = rawBase(p.id).replace(/[^a-z0-9._-]/gu, "")
      id = alt && !used.has(alt) ? alt : `${id}-2`
      while (used.has(id)) id = `${id}-2`
    }
    used.add(id)
    entry.id = id
    if (!alnumOf(entry.name).includes(alnumOf(id))) entry.name = `${p.name} ${id}`
    out[id] = entry
  }
  return out
}

/** Find the raw entry a request's model string refers to (public id, raw id, or raw base). */
export function findRawModel(rawList, requested) {
  const req = String(requested ?? "").trim().toLowerCase()
  if (!req) return undefined
  const rows = Array.isArray(rawList) ? rawList : []
  for (const raw of rows) {
    if (isDroppedModel(raw)) continue
    const id = String(raw?.modelId ?? raw?.id ?? "").trim()
    if (!id) continue
    if (id.toLowerCase() === req) return raw
    if (profileOf(raw).publicId === req) return raw
  }
  for (const raw of rows) {
    if (isDroppedModel(raw)) continue
    const id = String(raw?.modelId ?? raw?.id ?? "").trim()
    if (id && rawBase(id).toLowerCase() === req) return raw
  }
  return undefined
}

// Snapshot 2026-12-18 of the 18 models this account's /api/v2/api/models/available returned.
// Only used before login / when the live catalog cannot be read; live always wins.
// 2026-12-24 live catalog: ernie-5.5-flash-preview reports supportImage=false (aligned below).
export const STATIC_MODELS_RAW = Object.freeze([
  { modelId: "deepseek-v4-flash_a8668ea86c3d40e7ad1f8ee45715d447", displayName: "Deepseek V4 Flash", maxContextWindow: 1024, ratio: "0.3x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "deepseek-v4-pro_4ba5277b630243be9eeb19fe48f853fa", displayName: "Deepseek V4 Pro", maxContextWindow: 1024, ratio: "1x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066", displayName: "Deepseek V4.1 Flash", maxContextWindow: 1000, ratio: "0.3x", supportImage: true, supportThinking: true, thinkingConfig: { switchable: false }, effortConfig: { defaultLevel: "max", levels: [{ value: "low" }, { value: "high" }, { value: "max" }] } },
  { modelId: "ernie-5.5-flash-preview_996d9d76bb7c45ecbff286216aaeeab2", displayName: "ERNIE 5.5 Flash Preview", maxContextWindow: 1000, ratio: "0.1x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7", displayName: "GLM-4.7", maxContextWindow: 200, ratio: "0.5x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-5-turbo-fc_6748c832242b4bcb8f715c7c7902d1ad", displayName: "GLM-5-Turbo", maxContextWindow: 200, ratio: "1x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-5.1_a231cc317baf4eaaa0b5afdd4de5f1d9", displayName: "GLM-5.1", maxContextWindow: 256, ratio: "1x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-5.2_50c584482e9d47edbbe47938a88b56b1", displayName: "GLM-5.2", maxContextWindow: 1000, ratio: "1x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-5.3_37c550fc6d5b4fb2825abc2c1c88a6b3", displayName: "GLM-5.3", maxContextWindow: 1000, ratio: "1x", supportImage: false, supportThinking: true, thinkingConfig: { switchable: false }, effortConfig: { defaultLevel: "max", levels: [{ value: "low" }, { value: "high" }, { value: "max" }] } },
  { modelId: "glm-5.3-flash_805131a9381a4940ba0f2d90cad0e7eb", displayName: "GLM-5.3-Flash", maxContextWindow: 1000, ratio: "0.3x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: { defaultLevel: "max", levels: [{ value: "low" }, { value: "high" }, { value: "max" }] } },
  { modelId: "glm-5.4_a98255ca4eed435a88ef4a68bcec930d", displayName: "GLM-5.4", maxContextWindow: 1000, ratio: "1x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "glm-5v-turbo_ea9e4f222f0a40b281953ebcb6981dda", displayName: "GLM-5v-Turbo", maxContextWindow: 200, ratio: "0.3x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "kimi-k3_a1ab5c73f64c4cc883e4b1353a89f3a7", displayName: "Kimi K3", maxContextWindow: 1000, ratio: "1x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "kimi-k3.1-pro_3f83358aecd64aebad6c726562514a19", displayName: "Kimi K3.1 Pro", maxContextWindow: 1000, ratio: "1x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "kimi-k2.6-oneapi_123e4567e89b12d3a456426614174000", displayName: "Kimi-K2.6", maxContextWindow: 256, ratio: "1x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "minimax-m2.5-fc_c99ea14f526548a8bc28717d4e854123", displayName: "MiniMax M2.5", maxContextWindow: 200, ratio: "0.3x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "minimax-m3_a8f465fbedb942efadace88370ad7ff1", displayName: "MiniMax M3", maxContextWindow: 512, ratio: "0.3x", supportImage: true, supportThinking: true, thinkingConfig: null, effortConfig: null },
  { modelId: "minimax-m2.7-fc_047f123f661c414bb253c05b605c391e", displayName: "MiniMax-M2.7", maxContextWindow: 200, ratio: "0.3x", supportImage: false, supportThinking: true, thinkingConfig: null, effortConfig: null },
])

export function staticModels() {
  return entriesOf(STATIC_MODELS_RAW)
}
