// Response-side normalization: reasoning dual-write and OpenAI usage shape.
// The echo model field is always set to the request's public model id by the handler;
// these helpers keep the two reasoning keys (reasoning_content ↔ reasoning) consistent.

export function withDualReasoning(delta) {
  const out = { ...delta }
  if (typeof out.reasoning_content === "string" && out.reasoning_content && !out.reasoning) {
    out.reasoning = out.reasoning_content
  } else if (typeof out.reasoning === "string" && out.reasoning && !out.reasoning_content) {
    out.reasoning_content = out.reasoning
  }
  return out
}

export function addUsage(acc, u) {
  const base = acc ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  base.inputTokens += Number(u?.inputTokens) || 0
  base.cachedInputTokens += Number(u?.cachedInputTokens) || 0
  base.outputTokens += Number(u?.outputTokens) || 0
  return base
}

/** Comate usage {inputTokens, cachedInputTokens, outputTokens} → OpenAI usage. */
export function toOpenAIUsage(u) {
  if (!u) return undefined
  const prompt = (Number(u.inputTokens) || 0) + (Number(u.cachedInputTokens) || 0)
  const completion = Number(u.outputTokens) || 0
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    ...(u.cachedInputTokens ? { prompt_tokens_details: { cached_tokens: Number(u.cachedInputTokens) || 0 } } : {}),
  }
}
