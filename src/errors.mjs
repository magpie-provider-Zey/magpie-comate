// Error vocabulary and HTTP mapping for this provider (ERROR-CODES.md §3 is the source).
// One error must tell the host what to do (status), the program what happened (code) and
// the user what really went wrong (message + hint).

import { redactText } from "./redact.mjs"

export const CODES = Object.freeze({
  SIGN_IN_REQUIRED: "sign_in_required",
  SESSION_EXPIRED: "session_expired",
  AUDIT_BLOCKED: "audit_blocked",
  INVALID_REQUEST: "invalid_request",
  MODEL_NOT_FOUND: "model_not_found",
  CONCURRENCY_CONFLICT: "concurrency_conflict",
  RATE_LIMITED: "rate_limited",
  UPSTREAM_UNAVAILABLE: "upstream_unavailable",
  UPSTREAM_TIMEOUT: "upstream_timeout",
  UPSTREAM_ERROR: "upstream_error",
  INTERNAL_ERROR: "internal_error",
  NOT_IMPLEMENTED: "not_implemented",
})

// status → default type + Chinese hint. Hints explain what the user/agent can do next.
const HINTS = Object.freeze({
  [CODES.SIGN_IN_REQUIRED]: "还没有登录文心快码 Comate：请在供应商卡片里点「浏览器一键登录（推荐，自动带 Cookie 与积分）」。",
  [CODES.SESSION_EXPIRED]: "文心快码登录态失效：请重新登录该账号（License 可能已被重置或吊销）。",
  [CODES.AUDIT_BLOCKED]: "请求内容被上游内容审核拦截，可改写提示词后重试。",
  [CODES.INVALID_REQUEST]: "请求参数不被文心快码接受，请检查模型、消息格式或工具定义。",
  [CODES.MODEL_NOT_FOUND]: "这个账号的 Comate 目录里没有该模型，或该模型已下架；请换成目录里可见的模型。",
  [CODES.CONCURRENCY_CONFLICT]: "同一账号并发请求撞车，请稍后重试。",
  [CODES.RATE_LIMITED]: "文心快码限流或额度冷却中：稍后按 Retry-After 再试，期间不要换号重试。",
  [CODES.UPSTREAM_UNAVAILABLE]: "文心快码服务暂时不可用（5xx），稍后重试会换号或换模型。",
  [CODES.UPSTREAM_TIMEOUT]: "等文心快码响应超时：可重试，或缩短输入后重试。",
  [CODES.UPSTREAM_ERROR]: "文心快码返回了业务错误，原文已保留，可稍后重试。",
  [CODES.INTERNAL_ERROR]: "插件自身出错（不是上游问题）：请带上这条信息反馈插件作者。",
  [CODES.NOT_IMPLEMENTED]: "文心快码 Comate 插件不支持该端点或能力。",
})

export function hintFor(code) {
  return HINTS[code] ?? ""
}

const ERROR_TYPES = Object.freeze({
  [CODES.SIGN_IN_REQUIRED]: "authentication_error",
  [CODES.SESSION_EXPIRED]: "authentication_error",
  [CODES.AUDIT_BLOCKED]: "invalid_request_error",
  [CODES.INVALID_REQUEST]: "invalid_request_error",
  [CODES.MODEL_NOT_FOUND]: "invalid_request_error",
  [CODES.CONCURRENCY_CONFLICT]: "rate_limit_error",
  [CODES.RATE_LIMITED]: "rate_limit_error",
  [CODES.UPSTREAM_UNAVAILABLE]: "api_error",
  [CODES.UPSTREAM_TIMEOUT]: "api_error",
  [CODES.UPSTREAM_ERROR]: "api_error",
  [CODES.INTERNAL_ERROR]: "api_error",
  [CODES.NOT_IMPLEMENTED]: "invalid_request_error",
})

export function errorTypeOf(code) {
  return ERROR_TYPES[code] ?? "api_error"
}

export function errorBody({ message, code, status, type, hint, model, upstreamModel }) {
  const safeMessage = redactText(message || "Comate 请求失败")
  const safeHint = hint ?? hintFor(code)
  return {
    error: {
      message: safeMessage,
      type: type || errorTypeOf(code),
      code,
      status,
      ...(model ? { model: String(model) } : {}),
      ...(upstreamModel ? { upstreamModel: String(upstreamModel) } : {}),
      ...(safeHint ? { hint: safeHint } : {}),
    },
  }
}

/**
 * Build an OpenAI-compatible error Response.
 * @param {number} status
 * @param {string} code one of CODES
 * @param {string} message user-facing (upstream text kept intact)
 * @param {{type?:string, hint?:string, headers?:Record<string,string>, secrets?:string[], model?:string, upstreamModel?:string}} [opts]
 */
export function errorResponse(status, code, message, opts = {}) {
  const body = errorBody({
    message,
    code,
    status,
    type: opts.type,
    hint: opts.hint,
    model: opts.model,
    upstreamModel: opts.upstreamModel,
  })
  if (opts.secrets?.length) body.error.message = redactText(body.error.message, opts.secrets)
  const headers = { "content-type": "application/json; charset=utf-8", ...(opts.headers ?? {}) }
  const modelHeader = opts.upstreamModel || opts.model
  if (modelHeader && !Object.keys(headers).some((key) => key.toLowerCase() === "x-magpie-error-model")) {
    headers["x-magpie-error-model"] = String(modelHeader)
  }
  return new Response(JSON.stringify(body), { status, headers })
}

/** Parse Retry-After (seconds or HTTP date) into ms; 0 when missing/unparsable. */
export function retryAfterMsOf(headers, now = () => Date.now()) {
  if (!headers) return 0
  let raw = ""
  if (typeof headers.get === "function") raw = headers.get("retry-after") ?? headers.get("Retry-After") ?? ""
  if (!raw && typeof headers === "object") raw = headers["retry-after"] ?? headers["Retry-After"] ?? ""
  const text = String(raw ?? "").trim()
  if (!text) return 0
  if (/^\d+(?:\.\d+)?$/u.test(text)) {
    const seconds = Number(text)
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0
  }
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return 0
  return Math.max(0, at - now())
}

const AUDIT_RE = /(audit|内容审核|敏感|违规|sensitive|content[_ ]?filter|审核未通过)/iu
const RISK_RE = /(risk|风控|访问频繁|操作频繁|频率过高|abnormal|restricted|临时限制)/iu
const MODEL_MISSING_RE = /(invalid_model|model[_ ]not[_ ]found|模型不存在|模型不存在或已下线|不支持该模型|no such model)/iu
const CONCURRENCY_RE = /(concurrent|并发|conflict|冲突|busy)/iu
const RATE_RE = /(rate[_ ]?limit|too many requests|频率|频繁|限流|qps|请求过多)/iu

/**
 * Map an upstream failure (HTTP status + Comate business code + message) onto the frozen
 * vocabulary. `kind` is a coarse bucket used by handler/tests ("auth" | "quota" | ...).
 */
export function classifyUpstream({ status = 502, upstreamCode = 0, message = "" } = {}) {
  const msg = String(message ?? "")
  const up = Number(upstreamCode) || 0
  if (up === 401 || status === 401) {
    return { status: 401, code: CODES.SESSION_EXPIRED, kind: "auth" }
  }
  if (up === 404 || status === 404 || MODEL_MISSING_RE.test(msg)) {
    return { status: 404, code: CODES.MODEL_NOT_FOUND, kind: "model" }
  }
  if (status === 402) {
    return { status: 402, code: CODES.INVALID_REQUEST, kind: "quota", type: "insufficient_quota" }
  }
  if (status === 403 || up === 403) {
    // 403 is its own family: content audit, risk control (even with "频繁" wording), or permission.
    if (AUDIT_RE.test(msg)) return { status: 400, code: CODES.AUDIT_BLOCKED, kind: "audit" }
    if (RISK_RE.test(msg) || RATE_RE.test(msg)) return { status: 403, code: CODES.RATE_LIMITED, kind: "risk" }
    return { status: 403, code: CODES.INVALID_REQUEST, kind: "permission" }
  }
  if (up === 429 || status === 429 || RATE_RE.test(msg)) {
    return { status: 429, code: CODES.RATE_LIMITED, kind: "quota" }
  }
  if (status === 409 || up === 409 || CONCURRENCY_RE.test(msg)) {
    return { status: 409, code: CODES.CONCURRENCY_CONFLICT, kind: "conflict" }
  }
  if (status === 400 || up === 400) {
    if (AUDIT_RE.test(msg)) return { status: 400, code: CODES.AUDIT_BLOCKED, kind: "audit" }
    return { status: 400, code: CODES.INVALID_REQUEST, kind: "invalid" }
  }
  if (status === 408 || status === 504) {
    return { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "timeout" }
  }
  if (status >= 500) {
    return { status: 503, code: CODES.UPSTREAM_UNAVAILABLE, kind: "unavailable" }
  }
  return { status: 502, code: CODES.UPSTREAM_ERROR, kind: "upstream" }
}

/** The same shape a streaming error frame carries. */
export function errorFrame(errLike, modelInfo = {}) {
  const e = errLike ?? {}
  const code = e.code && Object.values(CODES).includes(e.code) ? e.code : CODES.UPSTREAM_ERROR
  const status = Number(e.status) || 502
  const message = redactText(e.message ?? String(e), e.secrets ?? [])
  const model = modelInfo.model ?? e.model
  const upstreamModel = modelInfo.upstreamModel ?? e.upstreamModel
  return {
    error: {
      message,
      type: errorTypeOf(code),
      code,
      status,
      ...(model ? { model: String(model) } : {}),
      ...(upstreamModel ? { upstreamModel: String(upstreamModel) } : {}),
      hint: e.hint ?? hintFor(code),
    },
  }
}
