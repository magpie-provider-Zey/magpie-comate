import test from "node:test"
import assert from "node:assert/strict"

import { ComateError, createClient, parseSSE } from "../../src/comate.mjs"
import { CLIENT, HOST, USER_AGENT } from "../../src/constants.mjs"
import { asyncChunks, encoder, jsonResponse, LICENSE, RAW_FLASH, sseResponse } from "../helpers.mjs"

async function collect(iterable) {
  const out = []
  for await (const item of iterable) out.push(item)
  return out
}

async function executeFailure(fetchImpl, opts = {}) {
  const client = createClient({ license: LICENSE, fetchImpl })
  let caught
  try {
    for await (const _ of client.execute({}, opts)) {
      // drain
    }
  } catch (err) {
    caught = err
  }
  return caught
}

test("parseSSE：跨 chunk 拆分、CRLF、注释行、多行 data、缺失 [DONE] 都正确解析", async () => {
  const events = await collect(
    parseSSE(
      asyncChunks([
        ":heartbeat\n\n",
        'data: {"n":',
        '1}\r\n\r\n',
        'data: {"m":\ndata: 2}\n\n',
        "data: [DONE]\n\n",
      ]),
    ),
  )
  assert.deepEqual(events, [{ n: 1 }, { m: 2 }])

  const withoutDone = await collect(parseSSE(asyncChunks(['data: {"a":1}\n\n', 'data: {"b":2}\n\n'])))
  assert.deepEqual(withoutDone, [{ a: 1 }, { b: 2 }])

  const lastFrame = await collect(parseSSE(asyncChunks(['data: {"last":3}'])))
  assert.deepEqual(lastFrame, [{ last: 3 }])

  const skipped = await collect(parseSSE(asyncChunks([":heartbeat\n", "event: ping\n", "id: 1\n", "retry: 1000\n", "\n"])))
  assert.deepEqual(skipped, [])
})

test("parseSSE：非 JSON 帧抛 ComateError(502 upstream_error)，并按 secrets 脱敏", async () => {
  let caught
  try {
    await collect(parseSSE(asyncChunks([`data: {"bad": ${LICENSE} oops\n\n`]), { secrets: [LICENSE] }))
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof ComateError)
  assert.equal(caught.status, 502)
  assert.equal(caught.code, "upstream_error")
  assert.equal(caught.message.includes(LICENSE), false)
})

test("createClient 缺少 license 立即抛 401 sign_in_required", () => {
  assert.throws(
    () => createClient({}),
    (err) => err instanceof ComateError && err.status === 401 && err.code === "sign_in_required",
  )
})

test("client.execute：发请求头含 CLI 身份字段，UA 不是 magpie/", async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return sseResponse(['data: {"ok":true}\n\n'])
  }
  const client = createClient({ license: LICENSE, fetchImpl })
  const body = client.buildExecuteBody({
    session: { conversationId: "conv-1", taskId: "task-1" },
    query: "hi",
    modelKey: RAW_FLASH,
  })
  const events = await collect(client.execute(body))
  assert.deepEqual(events, [{ ok: true }])
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]
  assert.equal(url, `${HOST}/api/aidevops/autocomate/rest/autowork/v2/execute`)
  assert.equal(init.method, "POST")
  const headers = new Headers(init.headers)
  assert.equal(headers.get("login-name"), encodeURIComponent(LICENSE))
  assert.equal(headers.get("uuap-login-name"), encodeURIComponent(LICENSE))
  assert.equal(headers.get("x-source"), "COMATE")
  assert.equal(headers.get("plugin-version"), `${CLIENT.ide}-${CLIENT.pluginVersion}`)
  assert.equal(headers.get("x-skip-fcnap"), "yes")
  assert.equal(headers.get("user-agent"), USER_AGENT)
  assert.match(headers.get("user-agent"), /Mozilla\/5\.0/u)
  assert.equal(/magpie/iu.test(headers.get("user-agent")), false)
  assert.equal(headers.get("content-type"), "application/json")
  assert.equal(headers.get("accept"), "text/event-stream")
  assert.ok(headers.get("x-trace-id"))
  assert.equal(JSON.parse(init.body).query, "hi")
})

test("buildExecuteBody：modelKey / isFirstQuery / skillInfos 等字段", () => {
  const client = createClient({ license: LICENSE, fetchImpl: async () => sseResponse([]) })
  const session = { conversationId: "conv-1", taskId: "task-1" }
  const skillInfos = [{ name: "client_tools", type: "mcp" }]
  const body = client.buildExecuteBody({
    session,
    query: "hello",
    modelKey: RAW_FLASH,
    systemReminder: "sys",
    toolUseResults: [{ id: "t1", name: "bash", success: true, params: {}, message: "ok" }],
    contexts: [{ type: "IMAGE", imageIds: ["img-1"] }],
    isUserQuery: true,
    isFirstQuery: true,
    thinkingEnabled: true,
    effort: "high",
    hasMcp: true,
    skillInfos,
  })
  assert.equal(body.conversationId, "conv-1")
  assert.equal(body.taskId, "task-1")
  assert.equal(body.query, "hello")
  assert.equal(body.modelKey, RAW_FLASH)
  assert.equal(body.systemReminder, "sys")
  assert.equal(body.isUserQuery, true)
  assert.equal(body.isFirstQuery, true)
  assert.equal(body.thinkingEnabled, true)
  assert.equal(body.effort, "high")
  assert.equal(body.hasMcp, true)
  assert.deepEqual(body.skillInfos, skillInfos)
  assert.deepEqual(body.contexts, [{ type: "IMAGE", imageIds: ["img-1"] }])
  assert.equal(body.toolUseResults.length, 1)
  assert.equal(body.uploadBaseInfo.license, LICENSE)
  assert.equal(body.uploadBaseInfo.extName, CLIENT.ide)
  assert.equal(body.agentId, "1")
  assert.equal(body.agentVersion, 12)
  assert.equal(body.agentInfo.agentName, "Zulu")
  assert.equal(body.username, LICENSE)
  assert.equal(body.sendMode, "normal")
  assert.equal(body.isMockQuery, false)

  const minimal = client.buildExecuteBody({ session, query: "q", modelKey: RAW_FLASH, isFirstQuery: false })
  assert.equal("thinkingEnabled" in minimal, false)
  assert.equal("effort" in minimal, false)
  assert.equal("skillInfos" in minimal, false)
  assert.equal("isFirstQuery" in minimal, false)
  assert.equal(minimal.hasMcp, false)
  assert.equal(minimal.systemReminder, "")
  assert.deepEqual(minimal.toolUseResults, [])
  assert.deepEqual(minimal.contexts, [])
})

test("client.execute：解析分段 SSE（跨 chunk、UTF-8 拆字节、CRLF、注释、多行 data、无 [DONE]）", async () => {
  const head = encoder.encode(
    'data: {"first":1}\r\n\r\n:heartbeat\n\ndata: {"multi":\ndata: true}\n\ndata: {"text":"',
  )
  const ni = encoder.encode("你")
  const hao = encoder.encode("好")
  const tail = encoder.encode('"}\n\ndata: {"n":2}\n\n')
  const chunks = [head.slice(0, 10), head.slice(10), ni.slice(0, 1), ni.slice(1), hao, tail]
  const fetchImpl = async () => sseResponse(chunks)
  const client = createClient({ license: LICENSE, fetchImpl })
  const events = await collect(client.execute({}))
  assert.deepEqual(events, [{ first: 1 }, { multi: true }, { text: "你好" }, { n: 2 }])
})

test("header 超时 → 504 upstream_timeout", async () => {
  const fetchImpl = (_url, init = {}) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        "abort",
        () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        { once: true },
      )
    })
  const err = await executeFailure(fetchImpl, { headerTimeoutMs: 10 })
  assert.ok(err instanceof ComateError)
  assert.equal(err.status, 504)
  assert.equal(err.code, "upstream_timeout")
})

test("idle 超时 → 504 upstream_timeout", async () => {
  const fetchImpl = async (_url, init = {}) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"first":1}\n\n'))
        init.signal.addEventListener(
          "abort",
          () => {
            try {
              controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }))
            } catch {
              // stream already closed
            }
          },
          { once: true },
        )
      },
    })
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
  }
  const client = createClient({ license: LICENSE, fetchImpl })
  const seen = []
  let caught
  try {
    for await (const ev of client.execute({}, { headerTimeoutMs: 500, idleTimeoutMs: 20 })) seen.push(ev)
  } catch (err) {
    caught = err
  }
  assert.deepEqual(seen, [{ first: 1 }])
  assert.ok(caught instanceof ComateError)
  assert.equal(caught.status, 504)
  assert.equal(caught.code, "upstream_timeout")
})

test("非 SSE JSON 信封：code 401 → 401 session_expired；code 429 → 429 rate_limited", async () => {
  const err401 = await executeFailure(async () =>
    jsonResponse({ code: 401, message: "session expired" }, { status: 200 }),
  )
  assert.ok(err401 instanceof ComateError)
  assert.equal(err401.status, 401)
  assert.equal(err401.code, "session_expired")

  const err429 = await executeFailure(async () =>
    jsonResponse({ code: 429, message: "too many requests" }, { status: 200, headers: { "retry-after": "5" } }),
  )
  assert.ok(err429 instanceof ComateError)
  assert.equal(err429.status, 429)
  assert.equal(err429.code, "rate_limited")
  assert.equal(err429.kind, "quota")
  assert.equal(err429.retryAfterMs, 5_000)
})

test("HTTP 503 → 503 upstream_unavailable（JSON 与纯文本都识别）", async () => {
  const jsonErr = await executeFailure(async () => jsonResponse({ message: "down" }, { status: 503 }))
  assert.ok(jsonErr instanceof ComateError)
  assert.equal(jsonErr.status, 503)
  assert.equal(jsonErr.code, "upstream_unavailable")

  const textErr = await executeFailure(
    async () => new Response("service unavailable", { status: 503, headers: { "content-type": "text/plain" } }),
  )
  assert.ok(textErr instanceof ComateError)
  assert.equal(textErr.status, 503)
  assert.equal(textErr.code, "upstream_unavailable")

  const nonStream = await executeFailure(async () => jsonResponse({ code: 200, message: "OK", data: {} }))
  assert.ok(nonStream instanceof ComateError)
  assert.equal(nonStream.status, 502)
  assert.equal(nonStream.code, "upstream_error")
})

test("validate：FORBIDDEN 返回 false，data true 返回 true", async () => {
  const forbidden = createClient({
    license: LICENSE,
    fetchImpl: async () => jsonResponse({ status: "FORBIDDEN", data: false }),
  })
  assert.equal(await forbidden.validate(), false)
  const ok = createClient({
    license: LICENSE,
    fetchImpl: async () => jsonResponse({ status: "OK", data: true }),
  })
  assert.equal(await ok.validate(), true)
})
