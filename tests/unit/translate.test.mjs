import test from "node:test"
import assert from "node:assert/strict"

import {
  MCP_SERVER,
  TOOL_TAG,
  buildQuery,
  buildSystemReminder,
  collectImages,
  createNativeCollector,
  imagePart,
  mapNativeCall,
  maskImages,
  normalizeTools,
  textOf,
} from "../../src/translate.mjs"

const TOOL = {
  name: "bash",
  description: "Run shell",
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
}

const LOAD_TOOLS = {
  name: "mcp__shevery-mcp__load_tools",
  description: "Load tool schemas",
  parameters: {
    type: "object",
    properties: { tools: { type: "array", items: { type: "string" } } },
    required: ["tools"],
  },
}

const ANDROID_SHELL = {
  name: "mcp__phone__android_shell",
  description: "Run shell on phone",
  parameters: {
    type: "object",
    properties: { command: { type: "string" }, timeout_ms: { type: "integer" } },
    required: ["command"],
  },
}

test("buildSystemReminder：XML 约定与 MCP 模式", () => {
  const xml = buildSystemReminder(
    [
      { role: "system", content: "你是助手" },
      { role: "user", content: "hi" },
    ],
    [TOOL],
    "auto",
    "xml",
  )
  assert.ok(xml.includes("# Operating mode (highest priority)"))
  assert.ok(xml.includes("Caller instructions"))
  assert.ok(xml.includes("你是助手"))
  assert.ok(xml.includes("# Available tools (XML calling convention)"))
  assert.ok(xml.includes(`<${TOOL_TAG} id="call_<unique>" name="<tool_name>">`))
  assert.ok(xml.includes("[Tool 1] bash"))
  assert.ok(xml.includes("Run shell"))

  const mcp = buildSystemReminder([{ role: "system", content: "你是助手" }], [TOOL], "required", "mcp")
  assert.ok(mcp.includes(`MCP server "${MCP_SERVER}"`))
  assert.ok(mcp.includes("use_mcp_tool"))
  assert.ok(mcp.includes("[Tool 1] bash"))
  assert.ok(mcp.includes("You MUST call at least one tool"))
  assert.ok(mcp.includes("Only use_mcp_tool works"))

  const forced = buildSystemReminder([], [TOOL], { type: "function", function: { name: "bash" } }, "xml")
  assert.ok(forced.includes('You MUST call the tool "bash"'))

  const forbid = buildSystemReminder([], [TOOL], "none", "xml")
  assert.ok(forbid.includes("Do NOT call any tool"))

  const none = buildSystemReminder([{ role: "user", content: "hi" }], [], undefined, "xml")
  assert.ok(none.includes("No tools are available"))
})

test("normalizeTools 保留 function 工具并补默认 parameters", () => {
  const tools = normalizeTools([
    { type: "function", function: { name: "bash", description: "shell", parameters: TOOL.parameters } },
    { function: { name: "noType" } },
    { type: "function", function: {} },
    { type: "other" },
    null,
  ])
  assert.deepEqual(tools, [
    { name: "bash", description: "shell", parameters: TOOL.parameters },
    { name: "noType", description: "", parameters: { type: "object", properties: {} } },
  ])
})

test("buildQuery：单轮直出；多轮 transcript 含系统外消息、工具调用与工具结果", () => {
  assert.equal(buildQuery([{ role: "system", content: "sys" }, { role: "user", content: "你好" }]), "你好")
  assert.equal(buildQuery([]), "")
  assert.equal(textOf([{ type: "text", text: "a" }, { type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } }, "b"]), "a[image]b")

  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "第一问" },
    {
      role: "assistant",
      content: "回答",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "bash", arguments: '{"command":"ls"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "ok" },
    { role: "user", content: "第二问" },
  ]
  const q = buildQuery(messages)
  assert.ok(q.startsWith("<conversation_history>"))
  assert.ok(q.includes("<user>\n第一问\n</user>"))
  assert.ok(q.includes("<assistant>"))
  assert.ok(q.includes('tool_call_call id="call_1" name="bash"'))
  assert.ok(q.includes('{"command":"ls"}'))
  assert.ok(q.includes('<tool_result id="call_1" name="bash">\nok\n</tool_result>'))
  assert.ok(q.includes("<current_turn>\n第二问\n</current_turn>"))
  assert.equal(q.includes("sys"), false)

  const endsWithAssistant = buildQuery([
    { role: "user", content: "q" },
    { role: "assistant", content: "a" },
  ])
  assert.ok(endsWithAssistant.includes("<current_turn>\nContinue.\n</current_turn>"))

  const endsWithTool = buildQuery([{ role: "tool", tool_call_id: "t1", content: "res" }])
  assert.ok(endsWithTool.includes("<current_turn>\nContinue: use the tool results above to proceed with the task.\n</current_turn>"))

  const thinkingOnly = buildQuery([
    { role: "assistant", reasoning_content: "think" },
    { role: "user", content: "q" },
  ])
  assert.ok(thinkingOnly.includes("<assistant>\n(thinking only)\n</assistant>"))
})

test("imagePart / collectImages：data-url 图片收集与 maskImages", () => {
  assert.deepEqual(imagePart({ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }), {
    mime: "image/png",
    base64: "QUJD",
  })
  assert.equal(imagePart({ type: "image_url", image_url: { url: "data:text/plain;base64,QQ==" } }), undefined)
  assert.equal(imagePart({ type: "text", text: "hi" }), undefined)
  assert.equal(imagePart(null), undefined)

  const messages = [
    { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,OLD" } }] },
    {
      role: "user",
      content: [
        { type: "text", text: "看图" },
        { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
        { type: "image_url", image_url: { url: "data:text/plain;base64,QQ==" } },
        { type: "input_image", image_url: "data:image/jpeg;base64,REVG" },
        { type: "image", source: { type: "base64", media_type: "image/webp", data: "R0hJ" } },
      ],
    },
  ]
  const images = collectImages(messages)
  assert.deepEqual(
    images.map((img) => [img.mime, img.base64, img.name]),
    [
      ["image/png", "QUJD", "image-1.png"],
      ["image/jpeg", "REVG", "image-2.jpeg"],
      ["image/webp", "R0hJ", "image-3.webp"],
    ],
  )
  assert.deepEqual(collectImages([{ role: "user", content: "plain text" }]), [])

  const masked = maskImages(messages)
  assert.deepEqual(masked[1].content[0], { type: "text", text: "看图" })
  assert.deepEqual(masked[1].content[3], { type: "text", text: "[image]" })
  assert.equal(masked[1].content[2].type, "image_url")
})

test("createNativeCollector：累积字符串参数与对象参数", () => {
  const collector = createNativeCollector()
  assert.equal(collector.size(), 0)
  collector.onEvent({ content: { type: "FUNCTION_CALL_START", detail: { toolUse: [{ id: "call_1", name: "bash", input: {} }] } } })
  collector.onEvent({ content: { type: "FUNCTION_CALL_PARAMS_APPEND", detail: { toolUse: [{ id: "call_1", input: '{"command":' }] } } })
  collector.onEvent({ content: { type: "FUNCTION_CALL_PARAMS_APPEND", detail: { toolUse: [{ id: "call_1", input: '"ls"}' }] } } })
  collector.onEvent({ content: { type: "ANSWER", detail: { toolUse: [{ id: "call_2", name: "read", input: { path: "a.txt" } }] } } })
  collector.onEvent({ content: { type: "ANSWER", detail: { toolUse: [{ id: "call_2", input: { limit: 5 } }] } } })
  collector.onEvent({ content: { type: "FUNCTION_CALL_PARAMS_APPEND", detail: { toolUse: [{ id: "call_3", name: "write", input: { file: "a." } }] } } })
  collector.onEvent({ content: { type: "FUNCTION_CALL_PARAMS_APPEND", detail: { toolUse: [{ id: "call_3", input: { file: "txt" } }] } } })
  collector.onEvent({ content: { type: "ANSWER" } })
  collector.onEvent({ content: { type: "ANSWER", detail: { toolUse: [{ name: "no-id", input: "x" }] } } })
  assert.equal(collector.size(), 3)
  assert.deepEqual(collector.result(), [
    { id: "call_1", name: "bash", params: { command: "ls" } },
    { id: "call_2", name: "read", params: { path: "a.txt", limit: 5 } },
    { id: "call_3", name: "write", params: { file: "a.txt" } },
  ])
})

test("mapNativeCall：use_mcp_tool 与直接命中两路都按 schema 纠偏", () => {
  const tools = [TOOL, LOAD_TOOLS, ANDROID_SHELL]

  const viaMcp = mapNativeCall(
    {
      name: "use_mcp_tool",
      params: {
        server_name: "client_tools",
        tool_name: "mcp__shevery-mcp__load_tools",
        arguments: '{"tools":"[\\"shell\\"]"}',
      },
    },
    tools,
  )
  assert.equal(viaMcp.tool.name, "mcp__shevery-mcp__load_tools")
  assert.deepEqual(viaMcp.args, { tools: ["shell"] })

  const viaMcpInt = mapNativeCall(
    {
      name: "use_mcp_tool",
      params: { tool_name: "mcp__phone__android_shell", arguments: '{"command":"echo hi","timeout_ms":"15000"}' },
    },
    tools,
  )
  assert.deepEqual(viaMcpInt.args, { command: "echo hi", timeout_ms: 15000 })

  const direct = mapNativeCall(
    { name: "mcp__phone__android_shell", params: { command: "echo hi", timeout_ms: "15000" } },
    tools,
  )
  assert.equal(direct.tool.name, "mcp__phone__android_shell")
  assert.deepEqual(direct.args, { command: "echo hi", timeout_ms: 15000 })

  const directStr = mapNativeCall({ name: "bash", params: { command: "123" } }, tools)
  assert.deepEqual(directStr.args, { command: "123" })

  // 工具名大小写 / 标点变体走 matchClientTool 后仍纠偏
  const loose = mapNativeCall({ name: "mcp-phone-android-shell", params: { timeout_ms: "15000" } }, tools)
  assert.equal(loose.tool.name, "mcp__phone__android_shell")
  assert.deepEqual(loose.args, { timeout_ms: 15000 })
})

test("mapNativeCall：use_mcp_tool 名称放宽大小写与标点（UseMcpTool / use-mcp-tool）", () => {
  const tools = [TOOL, LOAD_TOOLS, ANDROID_SHELL]
  for (const name of ["use_mcp_tool", "UseMcpTool", "use-mcp-tool", "USE_MCP_TOOL"]) {
    const mapped = mapNativeCall(
      {
        name,
        params: {
          server_name: "client_tools",
          tool_name: "mcp__shevery-mcp__load_tools",
          arguments: '{"tools":"[\\"shell\\"]"}',
        },
      },
      tools,
    )
    assert.ok(mapped, `${name} 应识别为 use_mcp_tool`)
    assert.equal(mapped.tool.name, "mcp__shevery-mcp__load_tools")
    assert.deepEqual(mapped.args, { tools: ["shell"] })
  }

  // use_mcp_tool 的 tool_name 仍走宽松匹配
  const looseTarget = mapNativeCall(
    { name: "UseMcpTool", params: { tool_name: "mcp-phone-android-shell", arguments: '{"command":"echo hi","timeout_ms":"15000"}' } },
    tools,
  )
  assert.equal(looseTarget.tool.name, "mcp__phone__android_shell")
  assert.deepEqual(looseTarget.args, { command: "echo hi", timeout_ms: 15000 })

  // 缺 tool_name 时不按 use_mcp_tool 映射，也不误绑到别的工具
  assert.equal(mapNativeCall({ name: "UseMcpTool", params: { arguments: '{"command":"ls"}' } }, tools), undefined)
})
