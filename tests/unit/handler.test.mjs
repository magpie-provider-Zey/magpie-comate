import test from "node:test"
import assert from "node:assert/strict"

import { createChatHandler } from "../../src/handler.mjs"
import { createSessionStore } from "../../src/sessions.mjs"
import { createCooldownGate } from "../../src/cooldown.mjs"
import {
  fakeCatalog,
  fakePacing,
  jsonFrame,
  jsonResponse,
  makeChatFetch,
  parseClientSse,
  sseResponse,
  LICENSE,
  LICENSE_B,
  PUBLIC_FLASH,
  OLD_FLASH_ALIAS,
  PUBLIC_GLM,
  RAW_FLASH,
  RAW_GLM,
} from "../helpers.mjs"

const TEXT_EVENTS = [
  { content: { type: "ANSWER", detail: { reasoningDelta: "先想想" } } },
  { content: { type: "ANSWER", detail: { delta: "你好" } } },
  { content: { type: "QUESTION", detail: { delta: "世界" } } },
  { content: { type: "TOKEN_USAGE", detail: { usage: { inputTokens: 10, cachedInputTokens: 5, outputTokens: 7 } } } },
]

function setup({ executeEvents, executeResponse, onCall, sessions, cooldown, pacing } = {}) {
  const mock = makeChatFetch({ executeEvents: executeEvents ?? TEXT_EVENTS, executeResponse, onCall })
  const handler = createChatHandler({
    fetchImpl: mock.fetchImpl,
    catalog: fakeCatalog,
    sessions: sessions ?? createSessionStore(),
    cooldown: cooldown ?? createCooldownGate(),
    pacing: pacing ?? fakePacing(),
  })
  return { mock, handler }
}

async function call(handler, body, extra = {}) {
  return handler({ body, license: LICENSE, ...extra })
}

test("非流式：请求 raw modelId 或公开 id 都回显公开 id；content/usage/finish_reason/reasoning 正确", async () => {
  for (const requested of [RAW_FLASH, PUBLIC_FLASH, OLD_FLASH_ALIAS]) {
    const { mock, handler } = setup()
    const res = await call(handler, { model: requested, messages: [{ role: "user", content: "你好" }], stream: false })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8")
    const body = await res.json()
    assert.equal(body.object, "chat.completion")
    assert.equal(body.model, PUBLIC_FLASH)
    assert.equal(body.choices.length, 1)
    assert.equal(body.choices[0].index, 0)
    assert.equal(body.choices[0].message.role, "assistant")
    assert.equal(body.choices[0].message.content, "你好世界")
    assert.equal(body.choices[0].message.reasoning_content, "先想想")
    assert.equal(body.choices[0].message.reasoning, "先想想")
    assert.equal(body.choices[0].message.reasoning_content, body.choices[0].message.reasoning)
    assert.equal(body.choices[0].finish_reason, "stop")
    assert.deepEqual(body.usage, {
      prompt_tokens: 15,
      completion_tokens: 7,
      total_tokens: 22,
      prompt_tokens_details: { cached_tokens: 5 },
    })
    assert.equal(mock.executeCalls().length, 1)
    assert.equal(mock.executeCalls()[0].body.modelKey, RAW_FLASH)
  }
})

test("流式：每个 data chunk 的 model 都是公开 id；reasoning 双写；include_usage 有 usage 帧；结尾 [DONE]", async () => {
  const { mock, handler } = setup()
  const res = await call(handler, {
    model: PUBLIC_FLASH,
    messages: [{ role: "user", content: "你好" }],
    stream: true,
    stream_options: { include_usage: true },
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /text\/event-stream/u)
  const text = await res.text()
  const { frames, sawDone } = parseClientSse(text)
  assert.equal(sawDone, true)
  assert.ok(text.trimEnd().endsWith("data: [DONE]"))
  assert.ok(frames.length > 0)
  for (const frame of frames) assert.equal(frame.model, PUBLIC_FLASH)

  const reasoning = frames.find((frame) => frame.choices?.[0]?.delta?.reasoning_content)
  assert.ok(reasoning)
  assert.equal(reasoning.choices[0].delta.reasoning_content, "先想想")
  assert.equal(reasoning.choices[0].delta.reasoning, "先想想")

  const content = frames
    .filter((frame) => frame.choices?.[0]?.delta?.content)
    .map((frame) => frame.choices[0].delta.content)
    .join("")
  assert.equal(content, "你好世界")

  const finish = frames.find((frame) => frame.choices?.[0]?.finish_reason)
  assert.equal(finish.choices[0].finish_reason, "stop")

  const usageFrame = frames.find((frame) => frame.usage)
  assert.ok(usageFrame)
  assert.deepEqual(usageFrame.choices, [])
  assert.equal(usageFrame.model, PUBLIC_FLASH)
  assert.equal(usageFrame.usage.prompt_tokens, 15)
  assert.equal(usageFrame.usage.completion_tokens, 7)
  assert.equal(usageFrame.usage.total_tokens, 22)
  assert.equal(mock.executeCalls().length, 1)
})

test("流式：未开 stream_options.include_usage 时不发 usage 帧", async () => {
  const { handler } = setup()
  const res = await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }], stream: true })
  const { frames, sawDone } = parseClientSse(await res.text())
  assert.equal(sawDone, true)
  assert.equal(frames.some((frame) => frame.usage), false)
  assert.equal(frames.every((frame) => frame.model === PUBLIC_FLASH), true)
})

test("execute 首包前 504/429：给出正确 HTTP 状态、error.code 与 hint", async () => {
  const { handler: h504 } = setup({
    executeResponse: () => jsonResponse({ code: 504, message: "执行超时" }, { status: 200 }),
  })
  const r504 = await call(h504, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(r504.status, 504)
  const b504 = await r504.json()
  assert.equal(b504.error.code, "upstream_timeout")
  assert.equal(b504.error.status, 504)
  assert.ok(b504.error.hint.length > 0)

  const { handler: h429 } = setup({
    executeResponse: () =>
      jsonResponse({ code: 429, message: "限流" }, { status: 200, headers: { "retry-after": "7" } }),
  })
  const r429 = await call(h429, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(r429.status, 429)
  assert.equal(r429.headers.get("retry-after"), "7")
  const b429 = await r429.json()
  assert.equal(b429.error.code, "rate_limited")
  assert.equal(b429.error.status, 429)
  assert.ok(b429.error.hint.includes("Retry-After"))
})

test("报错带模型归属：未知模型 404、上游 429、本地冷却 429、流式错误帧都带模型 id", async () => {
  const { handler } = setup()
  const unknown = await call(handler, { model: "no-such-model", messages: [{ role: "user", content: "hi" }] })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.headers.get("x-magpie-error-model"), "no-such-model")
  assert.equal((await unknown.json()).error.model, "no-such-model")

  let clock = 1_000_000
  const cooldown = createCooldownGate({ now: () => clock })
  const { handler: h429 } = setup({
    cooldown,
    executeResponse: () => jsonResponse({ code: 429, message: "限流" }, { status: 200, headers: { "retry-after": "30" } }),
  })
  const r429 = await call(h429, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(r429.status, 429)
  assert.equal(r429.headers.get("x-magpie-error-model"), RAW_FLASH)
  const b429 = await r429.json()
  assert.equal(b429.error.model, PUBLIC_FLASH)
  assert.equal(b429.error.upstreamModel, RAW_FLASH)

  const cooled = await call(h429, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(cooled.status, 429)
  assert.equal(cooled.headers.get("x-magpie-error-model"), RAW_FLASH)
  const cooledBody = await cooled.json()
  assert.equal(cooledBody.error.model, PUBLIC_FLASH)
  assert.equal(cooledBody.error.upstreamModel, RAW_FLASH)

  const { handler: streamErr } = setup({
    executeEvents: [
      { content: { type: "ANSWER", detail: { delta: "先" } } },
      { content: { type: "EXCEPTION", detail: { exceptionMsg: "boom" } } },
    ],
  })
  const res = await call(streamErr, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }], stream: true })
  const { frames } = parseClientSse(await res.text())
  const errFrame = frames.find((frame) => frame.error)
  assert.equal(errFrame.error.model, PUBLIC_FLASH)
  assert.equal(errFrame.error.upstreamModel, RAW_FLASH)
})

test("流式请求在首包前出错：返回对应 HTTP 状态的 JSON 错误", async () => {
  const { handler } = setup({
    executeResponse: () => jsonResponse({ code: 504, message: "执行超时" }, { status: 200 }),
  })
  const res = await call(handler, {
    model: PUBLIC_FLASH,
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })
  assert.equal(res.status, 504)
  assert.match(res.headers.get("content-type"), /application\/json/u)
  const body = await res.json()
  assert.equal(body.error.code, "upstream_timeout")
  assert.ok(body.error.hint.length > 0)
})

test("流中错误：200 SSE 里给 error 帧并以 [DONE] 结束", async () => {
  const { handler } = setup({
    executeEvents: [
      { content: { type: "ANSWER", detail: { delta: "先" } } },
      { content: { type: "EXCEPTION", detail: { exceptionMsg: "boom" } } },
    ],
  })
  const res = await call(handler, {
    model: PUBLIC_FLASH,
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /text\/event-stream/u)
  const text = await res.text()
  const { frames, sawDone } = parseClientSse(text)
  assert.equal(sawDone, true)
  assert.ok(text.endsWith("data: [DONE]\n\n"))
  const errorFrame = frames.find((frame) => frame.error)
  assert.ok(errorFrame)
  assert.equal(errorFrame.error.code, "upstream_error")
  assert.equal(errorFrame.error.status, 502)
  assert.match(errorFrame.error.message, /boom/u)
  assert.ok(errorFrame.error.hint.length > 0)
  const content = frames
    .filter((frame) => frame.choices?.[0]?.delta?.content)
    .map((frame) => frame.choices[0].delta.content)
    .join("")
  assert.equal(content, "先")
})

test("未知模型 → 404 model_not_found；缺 messages/model/非法 body → 400 invalid_request", async () => {
  const { mock, handler } = setup()
  const unknown = await call(handler, { model: "no-such-model", messages: [{ role: "user", content: "hi" }] })
  assert.equal(unknown.status, 404)
  const ub = await unknown.json()
  assert.equal(ub.error.code, "model_not_found")
  assert.equal(ub.error.status, 404)
  assert.ok(ub.error.hint.length > 0)
  assert.equal(mock.executeCalls().length, 0)

  const missing = await call(handler, { model: PUBLIC_FLASH })
  assert.equal(missing.status, 400)
  const mb = await missing.json()
  assert.equal(mb.error.code, "invalid_request")
  assert.equal(mb.error.status, 400)
  assert.ok(mb.error.hint.length > 0)

  const missingModel = await call(handler, { messages: [{ role: "user", content: "hi" }] })
  assert.equal(missingModel.status, 400)
  assert.equal((await missingModel.json()).error.code, "invalid_request")

  const badBody = await handler({ body: null, license: LICENSE })
  assert.equal(badBody.status, 400)
  assert.equal((await badBody.json()).error.code, "invalid_request")
})

test("会话续聊：第二次复用同一 conversationId，只发新消息且 /v2/conversation 只 1 次", async () => {
  const { mock, handler } = setup()
  const first = await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "你好" }] })
  assert.equal(first.status, 200)
  assert.equal((await first.json()).choices[0].message.content, "你好世界")

  const second = await call(handler, {
    model: PUBLIC_FLASH,
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好世界" },
      { role: "user", content: "继续" },
    ],
  })
  assert.equal(second.status, 200)
  await second.json()

  assert.equal(mock.conversationCalls().length, 1)
  assert.equal(mock.taskCalls().length, 1)
  assert.equal(mock.executeCalls().length, 2)
  const [exec1, exec2] = mock.executeCalls()
  assert.equal(exec1.body.conversationId, "conv-1")
  assert.equal(exec1.body.taskId, "task-1")
  assert.equal(exec1.body.query, "你好")
  assert.equal(exec1.body.isFirstQuery, true)
  assert.equal(exec1.body.modelKey, RAW_FLASH)
  assert.equal(exec2.body.conversationId, "conv-1")
  assert.equal(exec2.body.taskId, "task-1")
  assert.equal(exec2.body.query, "继续")
  assert.equal(exec2.body.query.includes("你好"), false)
  assert.equal(exec2.body.isUserQuery, true)
  assert.equal("isFirstQuery" in exec2.body, false)
  assert.equal(exec2.body.systemReminder, "Reminder: no tools are available; answer in text.")
})

test("会话不跨账号、不跨模型共享", async () => {
  const { mock, handler } = setup()
  await (await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "你好" }] })).json()

  await (
    await call(
      handler,
      { model: PUBLIC_FLASH, messages: [{ role: "user", content: "你好" }] },
      { license: LICENSE_B },
    )
  ).json()
  assert.equal(mock.conversationCalls().length, 2)
  assert.equal(mock.executeCalls().length, 2)
  assert.equal(mock.executeCalls()[1].body.conversationId, "conv-2")
  assert.equal(mock.executeCalls()[1].body.query, "你好")

  await (
    await call(handler, {
      model: PUBLIC_GLM,
      messages: [
        { role: "user", content: "你好" },
        { role: "assistant", content: "你好世界" },
        { role: "user", content: "继续" },
      ],
    })
  ).json()
  assert.equal(mock.conversationCalls().length, 3)
  assert.equal(mock.executeCalls().length, 3)
  const thirdExec = mock.executeCalls()[2].body
  assert.equal(thirdExec.conversationId, "conv-3")
  assert.equal(thirdExec.modelKey, RAW_GLM)
  assert.ok(thirdExec.query.includes("你好"))
  assert.ok(thirdExec.query.includes("继续"))
})

test("工具调用参数端到端纠偏：XML 调用里的字符串数组 / 整数按客户端 schema 还原", async () => {
  const tools = [
    {
      type: "function",
      function: {
        name: "mcp__phone__android_shell",
        description: "Run shell on phone",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, timeout_ms: { type: "integer" } },
          required: ["command"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "mcp__shevery-mcp__load_tools",
        description: "Load tool schemas",
        parameters: {
          type: "object",
          properties: { tools: { type: "array", items: { type: "string" } } },
          required: ["tools"],
        },
      },
    },
  ]
  const events = [
    {
      content: {
        type: "ANSWER",
        detail: {
          delta:
            '<tool_call_call id="call_a" name="mcp__phone__android_shell"><arguments>{"command":"echo hi","timeout_ms":"15000"}</arguments></tool_call_call>' +
            '<tool_call_call id="call_b" name="mcp__shevery-mcp__load_tools"><arguments>{"tools":"[\\"shell\\"]"}</arguments></tool_call_call>',
        },
      },
    },
  ]
  const { handler } = setup({ executeEvents: events })
  const res = await call(handler, {
    model: PUBLIC_FLASH,
    messages: [{ role: "user", content: "跑一下" }],
    tools,
    stream: false,
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.choices[0].finish_reason, "tool_calls")
  const calls = body.choices[0].message.tool_calls
  assert.equal(calls.length, 2)
  assert.equal(calls[0].id, "call_a")
  assert.equal(calls[0].function.name, "mcp__phone__android_shell")
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { command: "echo hi", timeout_ms: 15000 })
  assert.equal(calls[1].id, "call_b")
  assert.equal(calls[1].function.name, "mcp__shevery-mcp__load_tools")
  assert.deepEqual(JSON.parse(calls[1].function.arguments), { tools: ["shell"] })
})

test("MCP 模式：skill 名称放宽大小写与标点，Client-Tools / SKILL 返回工具清单文本", async () => {
  const tools = [
    {
      type: "function",
      function: {
        name: "bash",
        description: "Run shell",
        parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      },
    },
  ]
  for (const [skillName, serverName] of [
    ["skill", "client_tools"],
    ["Skill", "Client_Tools"],
    ["skill", "client-tools"],
  ]) {
    let round = 0
    const { mock, handler } = setup({
      executeResponse: () => {
        round += 1
        const ev =
          round === 1
            ? { content: { type: "ANSWER", detail: { toolUse: [{ id: "call_skill_1", name: skillName, input: { name: serverName } }] } } }
            : { content: { type: "ANSWER", detail: { delta: "工具已列出" } } }
        return sseResponse([jsonFrame(ev), "data: [DONE]\n\n"])
      },
    })
    const res = await call(
      handler,
      { model: PUBLIC_FLASH, messages: [{ role: "user", content: "列工具" }], tools, stream: false },
      { toolMode: "mcp" },
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.choices[0].message.content, "工具已列出")
    assert.equal(mock.executeCalls().length, 2)
    const results = mock.executeCalls()[1].body.toolUseResults
    assert.equal(results.length, 1)
    assert.equal(results[0].id, "call_skill_1")
    assert.equal(results[0].success, true)
    assert.ok(results[0].message.includes('<server_tool name="bash">'))
  }
})

test("MCP 模式：原生 UseMcpTool 名称变体映射为客户端工具调用并按 schema 纠偏", async () => {
  const tools = [
    {
      type: "function",
      function: {
        name: "mcp__phone__android_shell",
        description: "Run shell on phone",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, timeout_ms: { type: "integer" } },
          required: ["command"],
        },
      },
    },
  ]
  for (const name of ["use_mcp_tool", "UseMcpTool", "use-mcp-tool"]) {
    const { handler } = setup({
      executeEvents: [
        {
          content: {
            type: "ANSWER",
            detail: {
              toolUse: [
                {
                  id: "call_mcp_1",
                  name,
                  input: {
                    server_name: "client_tools",
                    tool_name: "mcp__phone__android_shell",
                    arguments: '{"command":"echo hi","timeout_ms":"15000"}',
                  },
                },
              ],
            },
          },
        },
      ],
    })
    const res = await call(
      handler,
      { model: PUBLIC_FLASH, messages: [{ role: "user", content: "跑一下" }], tools, stream: false },
      { toolMode: "mcp" },
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.choices[0].finish_reason, "tool_calls")
    const calls = body.choices[0].message.tool_calls
    assert.equal(calls.length, 1)
    assert.equal(calls[0].id, "call_mcp_1")
    assert.equal(calls[0].function.name, "mcp__phone__android_shell")
    assert.deepEqual(JSON.parse(calls[0].function.arguments), { command: "echo hi", timeout_ms: 15000 })
  }
})

test("冷却：第一次 execute 429 后，第二次调用不进上游直接 429 且带 retry-after", async () => {
  let clock = 1_000_000
  const cooldown = createCooldownGate({ now: () => clock })
  const { mock, handler } = setup({
    cooldown,
    executeResponse: () =>
      jsonResponse({ code: 429, message: "限流" }, { status: 200, headers: { "retry-after": "30" } }),
  })
  const first = await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(first.status, 429)
  assert.equal((await first.json()).error.code, "rate_limited")
  const callsAfterFirst = mock.calls.length

  const second = await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(second.status, 429)
  assert.equal(Number(second.headers.get("retry-after")), 30)
  const body = await second.json()
  assert.equal(body.error.code, "rate_limited")
  assert.match(body.error.message, /冷却/u)
  assert.match(body.error.hint, /Retry-After|冷却/u)
  assert.equal(mock.calls.length, callsAfterFirst)

  clock += 30_000
  const third = await call(handler, { model: PUBLIC_FLASH, messages: [{ role: "user", content: "hi" }] })
  assert.equal(third.status, 429)
  assert.ok(mock.calls.length > callsAfterFirst)
  await third.json()
})
