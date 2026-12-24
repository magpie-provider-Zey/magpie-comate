import test from "node:test"
import assert from "node:assert/strict"

import { CODES, classifyUpstream, errorFrame, errorResponse, hintFor, retryAfterMsOf } from "../../src/errors.mjs"
import { clipText, redactText, secretsFromCookies } from "../../src/redact.mjs"

test("classifyUpstream 映射表：401/404/429/403/402/400/5xx/408/504", () => {
  assert.deepEqual(classifyUpstream({ status: 401 }), { status: 401, code: CODES.SESSION_EXPIRED, kind: "auth" })
  assert.equal(classifyUpstream({ status: 200, upstreamCode: 401 }).code, CODES.SESSION_EXPIRED)
  assert.equal(classifyUpstream({ status: 401 }).code, "session_expired")

  assert.equal(classifyUpstream({ status: 404 }).code, CODES.MODEL_NOT_FOUND)
  assert.equal(classifyUpstream({ status: 404 }).status, 404)
  assert.equal(classifyUpstream({ status: 400, message: "model_not_found" }).code, CODES.MODEL_NOT_FOUND)
  assert.equal(classifyUpstream({ status: 400, message: "模型不存在" }).code, CODES.MODEL_NOT_FOUND)

  const limited = classifyUpstream({ status: 429 })
  assert.equal(limited.status, 429)
  assert.equal(limited.code, CODES.RATE_LIMITED)
  assert.equal(limited.kind, "quota")
  assert.equal(classifyUpstream({ status: 200, upstreamCode: 429 }).code, CODES.RATE_LIMITED)

  const risk = classifyUpstream({ status: 403, message: "触发风控，临时限制" })
  assert.equal(risk.status, 403)
  assert.equal(risk.kind, "risk")
  assert.equal(risk.code, CODES.RATE_LIMITED)

  // 403 带「频繁」措辞仍归风控家族，不能被 429/quota 抢走
  const risk2 = classifyUpstream({ status: 403, message: "访问频繁，触发风控" })
  assert.equal(risk2.status, 403)
  assert.equal(risk2.kind, "risk")
  assert.equal(risk2.code, CODES.RATE_LIMITED)

  const audit = classifyUpstream({ status: 403, message: "内容审核未通过" })
  assert.equal(audit.status, 400)
  assert.equal(audit.kind, "audit")
  assert.equal(audit.code, CODES.AUDIT_BLOCKED)

  const quota = classifyUpstream({ status: 402, message: "余额不足" })
  assert.equal(quota.status, 402)
  assert.equal(quota.code, CODES.INVALID_REQUEST)
  assert.equal(quota.kind, "quota")
  assert.equal(quota.type, "insufficient_quota")

  const invalid = classifyUpstream({ status: 400, message: "bad parameter" })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.code, CODES.INVALID_REQUEST)
  assert.equal(invalid.kind, "invalid")

  for (const status of [500, 502, 503]) {
    const out = classifyUpstream({ status, message: "boom" })
    assert.equal(out.status, 503)
    assert.equal(out.code, CODES.UPSTREAM_UNAVAILABLE)
    assert.equal(out.kind, "unavailable")
  }
  const timeout408 = classifyUpstream({ status: 408 })
  assert.equal(timeout408.status, 504)
  assert.equal(timeout408.code, CODES.UPSTREAM_TIMEOUT)
  assert.equal(timeout408.kind, "timeout")
  const timeout504 = classifyUpstream({ status: 504 })
  assert.equal(timeout504.status, 504)
  assert.equal(timeout504.code, CODES.UPSTREAM_TIMEOUT)
  assert.equal(classifyUpstream({ status: 409 }).code, CODES.CONCURRENCY_CONFLICT)
  assert.equal(classifyUpstream({ status: 418 }).status, 502)
})

test("errorResponse 形状 {error:{message,type,code,status,hint}} 且消息脱敏", async () => {
  const license = "test-license-1234"
  const res = errorResponse(429, CODES.RATE_LIMITED, `限流 Bearer secret123456 license ${license}`, {
    headers: { "retry-after": "7" },
    secrets: [license],
  })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8")
  assert.equal(res.headers.get("retry-after"), "7")
  const body = await res.json()
  assert.deepEqual(Object.keys(body), ["error"])
  assert.deepEqual(Object.keys(body.error).sort(), ["code", "hint", "message", "status", "type"])
  assert.equal(body.error.code, "rate_limited")
  assert.equal(body.error.status, 429)
  assert.equal(body.error.type, "rate_limit_error")
  assert.equal(body.error.hint, hintFor(CODES.RATE_LIMITED))
  assert.ok(body.error.hint.length > 0)
  assert.equal(body.error.message.includes("secret123456"), false)
  assert.equal(body.error.message.includes(license), false)
  assert.match(body.error.message, /\*\*\*/u)

  const frame = errorFrame({ code: CODES.UPSTREAM_TIMEOUT, status: 504, message: "timeout" })
  assert.equal(frame.error.code, "upstream_timeout")
  assert.equal(frame.error.status, 504)
  assert.equal(frame.error.type, "api_error")
  assert.equal(frame.error.hint, hintFor(CODES.UPSTREAM_TIMEOUT))
})

test("errorResponse / errorFrame 带模型归属：model、upstreamModel 与 x-magpie-error-model 头", async () => {
  const upstream = "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066"
  const res = errorResponse(429, CODES.RATE_LIMITED, "限流", {
    headers: { "retry-after": "7" },
    model: "deepseek-v4.1-flash-1214",
    upstreamModel: upstream,
  })
  assert.equal(res.headers.get("x-magpie-error-model"), upstream)
  const body = await res.json()
  assert.equal(body.error.model, "deepseek-v4.1-flash-1214")
  assert.equal(body.error.upstreamModel, upstream)
  assert.equal(body.error.code, "rate_limited")

  const onlyModel = await errorResponse(404, CODES.MODEL_NOT_FOUND, "missing", { model: "no-such-model" }).json()
  assert.equal(onlyModel.error.model, "no-such-model")
  assert.equal("upstreamModel" in onlyModel.error, false)

  const frame = errorFrame(
    { code: CODES.RATE_LIMITED, status: 429, message: "限流" },
    { model: "deepseek-v4.1-flash-1214", upstreamModel: upstream },
  )
  assert.equal(frame.error.model, "deepseek-v4.1-flash-1214")
  assert.equal(frame.error.upstreamModel, upstream)
  const plain = errorFrame({ code: CODES.UPSTREAM_ERROR, status: 502, message: "x" })
  assert.equal("model" in plain.error, false)
  assert.equal("upstreamModel" in plain.error, false)
})

test("redactText 掩蔽 Bearer / JWT / query key / Cookie / license 精确值 / 手机号", () => {
  const license = "test-license-1234"
  assert.equal(redactText("Authorization: Bearer secret123456"), "Authorization: Bearer ***")
  assert.equal(redactText("Bearer abc.def.ghi123456").includes("abc.def.ghi123456"), false)
  const fakeJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abcdef1234"].join(".")
  assert.equal(redactText(fakeJwt), "***")
  assert.equal(redactText("https://x/y?key=mysecret123&a=1"), "https://x/y?key=***&a=1")
  assert.equal(redactText("https://x/y?access_token=tok999&b=2"), "https://x/y?access_token=***&b=2")
  assert.equal(redactText("Cookie: BDUSS=abc; STOKEN=xyz"), "Cookie: ***")
  assert.equal(redactText("Set-Cookie: BDUSS=abc; Path=/"), "Set-Cookie: ***")
  assert.equal(redactText(`my license is ${license} ok`, [license]), "my license is *** ok")
  assert.equal(redactText("license=some-value-here"), "license=***")
  assert.equal(redactText("call 13800138000 now"), "call ***8000 now")
  assert.equal(redactText("+86 138-1234-5678"), "***5678")
  assert.equal(redactText("order 12345 untouched"), "order 12345 untouched")
  assert.equal(redactText("a\u0000b c"), "a b c")
  assert.equal(redactText(undefined), "")
  assert.equal(clipText("abcdefghij", 5), "abcd…")
  assert.equal(clipText("abc", 10), "abc")
  assert.deepEqual(secretsFromCookies([{ name: "BDUSS", value: "v1" }, { value: "v2" }, null]), ["v1", "v2"])
})

test("retryAfterMsOf 解析秒与 HTTP 日期", () => {
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "30" })), 30_000)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "1.5" })), 1_500)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "0" })), 0)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "soon" })), 0)
  assert.equal(retryAfterMsOf(new Headers({})), 0)
  assert.equal(retryAfterMsOf(null), 0)
  const now = () => Date.parse("2026-12-17T00:00:00Z")
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "Thu, 17 Dec 2026 00:01:00 GMT" }), now), 60_000)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "Thu, 17 Dec 2026 00:00:00 GMT" }), now), 0)
  assert.equal(retryAfterMsOf({ "Retry-After": "12" }), 12_000)
})
