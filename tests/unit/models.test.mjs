import test from "node:test"
import assert from "node:assert/strict"

import {
  DEFAULT_PUBLIC_ID,
  STATIC_MODELS_RAW,
  clipTag,
  contextTokens,
  entriesOf,
  filterUsable,
  findRawModel,
  isDroppedModel,
  isUsable,
  mergeModelTag,
  modelEntry,
  profileOf,
  rawBase,
  slugOf,
  staticModels,
} from "../../src/models.mjs"
import { CONTEXT_NORMALIZED_LIMIT, TAG_MAX_LENGTH } from "../../src/constants.mjs"

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

test("displayName → 公开 slug：lower-case、空格转连字符、去掉非法字符", () => {
  assert.equal(slugOf("Deepseek V4.1 Flash"), "deepseek-v4.1-flash")
  assert.equal(slugOf("Deepseek V4 Flash"), "deepseek-v4-flash")
  assert.equal(slugOf("ERNIE 5.5 Flash Preview"), "ernie-5.5-flash-preview")
  assert.equal(slugOf("GLM-4.7"), "glm-4.7")
  assert.equal(slugOf("GLM-5-Turbo"), "glm-5-turbo")
  assert.equal(slugOf("Kimi K3.1 Pro"), "kimi-k3.1-pro")
  assert.equal(slugOf("MiniMax-M2.7"), "minimax-m2.7")
  assert.equal(slugOf("  A / B : C  "), "a-b-c")
  assert.equal(slugOf(""), "")
  assert.equal(rawBase("deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066"), "deepseek-v4.1-flash")
  assert.equal(rawBase("glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7"), "glm-4.7-fc")
  assert.equal(rawBase("plain-model"), "plain-model")
})

test("上下文：>=1,000,000 归一为 1_000_000 且无 K tag；<1M 保留原值并写 K tag", () => {
  assert.equal(contextTokens(1024), 1_024_000)
  assert.equal(contextTokens(1000), 1_000_000)
  assert.equal(contextTokens(200), 200_000)
  assert.equal(contextTokens("0.5"), 500)

  const over = modelEntry({ modelId: "m-over_0123456789abcdef", displayName: "M Over", maxContextWindow: 1024 })
  assert.equal(over.limit.context, CONTEXT_NORMALIZED_LIMIT)
  assert.equal(over.limit.context, 1_000_000)
  assert.equal("tag" in over, false)

  const exact = modelEntry({ modelId: "m-1m_0123456789abcdef", displayName: "M 1M", maxContextWindow: 1000 })
  assert.equal(exact.limit.context, 1_000_000)
  assert.equal("tag" in exact, false)

  for (const [k, tag] of [
    [200, "200K"],
    [256, "256K"],
    [512, "512K"],
  ]) {
    const entry = modelEntry({ modelId: `m-${k}_0123456789abcdef`, displayName: `M ${k}`, maxContextWindow: k })
    assert.equal(entry.limit.context, k * 1000)
    assert.equal(entry.tag, tag)
    assert.ok(entry.tag.length <= TAG_MAX_LENGTH)
  }
})

test("tag 16 字截断且不劈代理对", () => {
  const plain = clipTag("超长标签一二三四五六七八九十甲乙丙", TAG_MAX_LENGTH)
  assert.ok(plain.length <= TAG_MAX_LENGTH)
  assert.ok(plain.endsWith("…"))
  assert.equal(hasLoneSurrogate(plain), false)

  const asciiBoundary = clipTag("abcdefghijklmno😀", 16)
  assert.equal(asciiBoundary, "abcdefghijklmno…")
  assert.equal(asciiBoundary.length, 16)
  assert.equal(hasLoneSurrogate(asciiBoundary), false)

  const emojiMid = clipTag("abc😀defghijklmnop", 16)
  assert.ok(emojiMid.length <= 16)
  assert.ok(emojiMid.includes("😀"))
  assert.equal(hasLoneSurrogate(emojiMid), false)
  assert.ok(emojiMid.endsWith("…"))

  const merged = mergeModelTag("200K", "😀😀😀😀😀😀😀😀")
  assert.ok(merged.length <= TAG_MAX_LENGTH)
  assert.ok(merged.startsWith("200K · "))
  assert.equal(hasLoneSurrogate(merged), false)
  assert.equal(mergeModelTag("200K", "200K"), "200K")
  assert.equal(mergeModelTag("", "Free"), "Free")
  assert.equal(mergeModelTag("200K", ""), "200K")
})

test("modelEntry：api.id/apiId/free/capabilities/modalities/reasoning/toolcall/attachment", () => {
  const raw = {
    modelId: "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066",
    displayName: "Deepseek V4.1 Flash",
    maxContextWindow: 1000,
    ratio: "0.3x",
    supportImage: true,
    supportThinking: true,
    thinkingConfig: { switchable: false },
    effortConfig: { defaultLevel: "max", levels: [{ value: "low" }, { value: "high" }, { value: "max" }] },
  }
  const entry = modelEntry(raw)
  // 指纹核对后 public id 与显示名对齐到真实模型 deepseek-v4.1-flash-1214
  assert.equal(entry.id, "deepseek-v4.1-flash-1214")
  assert.equal(entry.name, "DeepSeek V4.1 Flash 1214")
  assert.equal(entry.api.id, raw.modelId)
  assert.equal(entry.apiId, raw.modelId)
  assert.equal(entry.api.npm, "@ai-sdk/openai-compatible")
  assert.equal(entry.free, false)
  assert.equal(typeof entry.capabilities.input.image, "boolean")
  assert.equal(entry.capabilities.input.image, true)
  assert.equal(entry.capabilities.input.text, true)
  assert.ok(Array.isArray(entry.capabilities.efforts))
  assert.deepEqual(entry.capabilities.efforts, ["low", "high", "max"])
  assert.deepEqual(entry.modalities, { input: ["text", "image"], output: ["text"] })
  assert.equal(entry.reasoning, true)
  assert.equal(entry.toolcall, true)
  assert.equal(entry.attachment, true)
  assert.deepEqual(Object.keys(entry.variants), ["low", "high", "max"])

  const noImage = modelEntry({ modelId: "glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7", displayName: "GLM-4.7", maxContextWindow: 200, supportImage: false, supportThinking: false })
  assert.equal(noImage.id, "glm-4.7")
  assert.equal(noImage.api.id, "glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7")
  assert.equal(noImage.apiId, "glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7")
  assert.equal(noImage.free, false)
  assert.equal(noImage.capabilities.input.image, false)
  assert.ok(Array.isArray(noImage.capabilities.efforts))
  assert.deepEqual(noImage.capabilities.efforts, [])
  assert.equal(noImage.reasoning, false)
  assert.equal(noImage.toolcall, true)
  assert.equal(noImage.attachment, false)
  assert.deepEqual(noImage.modalities.input, ["text"])

  // 没有 raw id 时 modelEntry 返回 undefined；slug 为空时回退到 rawBase 或默认 id
  assert.equal(modelEntry({ displayName: "No Id" }), undefined)
  assert.equal(profileOf({ modelId: "x_0123456789abcdef", displayName: "!!!" }).publicId, "x")
  assert.equal(profileOf({ modelId: "!!!", displayName: "???" }).publicId, DEFAULT_PUBLIC_ID)
})

test("findRawModel 认公开 id、raw modelId、raw 不带 hash 的 base（大小写不敏感）；被合并掉的重复行不再解析", () => {
  const list = STATIC_MODELS_RAW
  const byPublic = findRawModel(list, "deepseek-v4.1-flash-1214")
  assert.equal(byPublic?.modelId, "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066")

  // 旧公开 id（= 上游 raw base）仍能解析到同一条目
  const byOldAlias = findRawModel(list, "deepseek-v4.1-flash")
  assert.equal(byOldAlias?.modelId, "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066")

  const byRaw = findRawModel(list, "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066")
  assert.equal(byRaw?.displayName, "Deepseek V4.1 Flash")

  // 指纹判定与 canonical 行同底模的两条上游行已从列表移除，按任何旧名都 404
  for (const dropped of ["deepseek-v4-flash", "deepseek-v4-pro", "deepseek-v4-flash_a8668ea86c3d40e7ad1f8ee45715d447", "deepseek-v4-pro_4ba5277b630243be9eeb19fe48f853fa"]) {
    assert.equal(findRawModel(list, dropped), undefined, dropped)
  }

  // public id 是 glm-4.7，raw base 是 glm-4.7-fc：只有 base 匹配能命中
  const byBase = findRawModel(list, "glm-4.7-fc")
  assert.equal(byBase?.displayName, "GLM-4.7")
  const byBaseUpper = findRawModel(list, "GLM-4.7-FC")
  assert.equal(byBaseUpper?.displayName, "GLM-4.7")

  assert.equal(findRawModel(list, "missing-model"), undefined)
  assert.equal(findRawModel(list, ""), undefined)
  assert.equal(findRawModel(null, "glm-5.4"), undefined)
})

test("VERIFIED_MODELS / DROPPED_MODELS：三条 DeepSeek 上游行指纹都是 deepseek-v4.1-flash-1214，只保留最便宜的 canonical 一条", () => {
  const models = staticModels()
  const canonicalRaw = STATIC_MODELS_RAW.find((r) => r.modelId === "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066")
  const p = profileOf(canonicalRaw)
  assert.equal(p.publicId, "deepseek-v4.1-flash-1214")
  assert.equal(p.name, "DeepSeek V4.1 Flash 1214")
  assert.equal(p.verified, true)
  assert.equal(p.rawId, canonicalRaw.modelId)
  assert.ok(p.upstreamName.startsWith("Deepseek"))
  assert.equal(models["deepseek-v4.1-flash-1214"].id, "deepseek-v4.1-flash-1214")
  assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  assert.equal(models["deepseek-v4.1-flash-1214"].api.id, canonicalRaw.modelId)
  assert.equal(models["deepseek-v4.1-flash-1214"].apiId, canonicalRaw.modelId)
  assert.equal(models["deepseek-v4.1-flash-1214"].rate, 0.3)

  // 重复的两条（V4 Flash 0.3x / V4 Pro 1x）被隐藏：不可用、不导出、不解析
  for (const droppedId of [
    "deepseek-v4-flash_a8668ea86c3d40e7ad1f8ee45715d447",
    "deepseek-v4-pro_4ba5277b630243be9eeb19fe48f853fa",
  ]) {
    const raw = STATIC_MODELS_RAW.find((r) => r.modelId === droppedId)
    assert.equal(isUsable(raw), false)
    assert.equal(isDroppedModel(raw), true)
    assert.equal(Object.values(models).some((m) => m.apiId === droppedId), false)
  }

  // 非指纹覆盖的模型保持上游原始显示名
  const glm = profileOf(STATIC_MODELS_RAW.find((r) => r.modelId.startsWith("glm-5.4_")))
  assert.equal(glm.verified, false)
  assert.equal(glm.publicId, "glm-5.4")
  assert.equal(glm.name, "GLM-5.4")
  // 未知部署（哈希不在指纹表）不会被误标
  const unknown = profileOf({ modelId: "deepseek-v4.1-flash_ffffffffffffffff", displayName: "Deepseek V4.1 Flash" })
  assert.equal(unknown.verified, false)
  assert.equal(unknown.publicId, "deepseek-v4.1-flash")
})

test("filterUsable 过滤 enabled:false 与 BAD health；过滤空才回退原列表", () => {
  const rows = [
    { modelId: "a_0123456789abcdef", enabled: false },
    { modelId: "b_0123456789abcdef", health: "OFFLINE" },
    { modelId: "c_0123456789abcdef", health: "UNAVAILABLE" },
    { modelId: "d_0123456789abcdef", disabled: true },
    { modelId: "e_0123456789abcdef", available: false },
    { modelId: "f_0123456789abcdef", requestType: "COMATE_DEFAULT_MODE" },
    { modelId: "g_0123456789abcdef", health: "OK" },
    { modelId: "h_0123456789abcdef" },
  ]
  assert.deepEqual(filterUsable(rows).map((r) => r.modelId), ["g_0123456789abcdef", "h_0123456789abcdef"])
  assert.equal(isUsable({ modelId: "x_0123456789abcdef", health: "deprecated" }), false)
  assert.equal(isUsable({ modelId: "x_0123456789abcdef", health: "weird-unknown" }), true)

  const allBad = [{ modelId: "a", enabled: false }, { modelId: "b", health: "BANNED" }]
  assert.deepEqual(filterUsable(allBad), allBad)
  assert.deepEqual(filterUsable(null), [])
})

test("staticModels 16 条（18 条上游行走掉 2 条指纹重复）且公开 id 唯一", () => {
  const models = staticModels()
  assert.equal(STATIC_MODELS_RAW.length, 18)
  const ids = Object.keys(models)
  assert.equal(ids.length, 16)
  assert.equal(new Set(ids).size, 16)
  assert.ok("deepseek-v4.1-flash-1214" in models)
  assert.equal("deepseek-v4.1-flash" in models, false)
  assert.equal("deepseek-v4-flash" in models, false)
  assert.equal("deepseek-v4-pro" in models, false)
  assert.ok("glm-5.4" in models)
  assert.ok("kimi-k3.1-pro" in models)
  assert.equal(models["glm-4.7"].api.id, "glm-4.7-fc_0b87452a03394418b5c8d5468deff6c7")
  // 2026-12-24 实时目录：ernie-5.5-flash-preview supportImage=false，静态兜底已对齐
  assert.equal(models["ernie-5.5-flash-preview"].capabilities.input.image, false)
  assert.equal(models["ernie-5.5-flash-preview"].attachment, false)
  for (const [id, model] of Object.entries(models)) {
    assert.equal(model.id, id)
    assert.equal(model.free, false)
    assert.equal(model.toolcall, true)
    assert.ok(Array.isArray(model.capabilities.efforts))
    assert.equal(typeof model.capabilities.input.image, "boolean")
    assert.equal("tag" in model && model.tag.length > TAG_MAX_LENGTH, false)
  }
})

test("entriesOf 处理公开 id 冲突（回退到 raw base）", () => {
  const rows = [
    { modelId: "same-name_1111111111111111", displayName: "Same Name", maxContextWindow: 200 },
    { modelId: "other-base_2222222222222222", displayName: "Same Name", maxContextWindow: 200 },
  ]
  const entries = entriesOf(rows)
  assert.deepEqual(Object.keys(entries).sort(), ["other-base", "same-name"])
  assert.equal(entries["other-base"].id, "other-base")
})
