import test from "node:test"
import assert from "node:assert/strict"

import { coerceArgs, coerceValue, createToolCallSplitter, resolveToolName } from "../../src/toolcalls.mjs"

const TOOLS = [
  {
    name: "bash",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  },
  {
    name: "read_file",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "mcp__shevery-mcp__load_tools",
    parameters: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" } } },
      required: ["tools"],
    },
  },
  {
    name: "mcp__phone__android_shell",
    parameters: {
      type: "object",
      properties: { command: { type: "string" }, timeout_ms: { type: "integer" } },
      required: ["command"],
    },
  },
]

test("createXmlSplitter：解析单段完整调用，保留前文文本", () => {
  const splitter = createToolCallSplitter({ tools: TOOLS })
  const out = splitter.push(
    'hello <tool_call_call id="call_1" name="bash">\n<arguments>\n{"command":"ls"}\n</arguments>\n</tool_call_call>',
  )
  assert.equal(out.text, "hello ")
  assert.deepEqual(out.calls, [{ id: "call_1", name: "bash", arguments: '{"command":"ls"}' }])
  assert.deepEqual(out.dropped, [])
  const tail = splitter.end()
  assert.equal(tail.text, "")
  assert.deepEqual(tail.calls, [])
  assert.deepEqual(tail.dropped, [])
})

test("createXmlSplitter：跨 chunk 拆分的标签与参数正确拼接", () => {
  const splitter = createToolCallSplitter({ tools: TOOLS })
  const chunks = [
    "先看目录 <tool_",
    'call_call id="c2" name="ba',
    'sh"><argum',
    'ents>{"command":"pwd"}',
    "</arguments>",
    "</tool_call_call>",
    " 完成",
  ]
  let text = ""
  const calls = []
  for (const chunk of chunks) {
    const out = splitter.push(chunk)
    text += out.text
    calls.push(...out.calls)
  }
  const tail = splitter.end()
  text += tail.text
  calls.push(...tail.calls)
  assert.deepEqual(calls, [{ id: "c2", name: "bash", arguments: '{"command":"pwd"}' }])
  assert.ok(text.includes("先看目录"))
  assert.ok(text.endsWith("完成"))
  assert.equal(text.includes("<tool_"), false)
})

test("resolveToolName：精确 / 大小写 / 别名", () => {
  assert.equal(resolveToolName("bash", TOOLS)?.name, "bash")
  assert.equal(resolveToolName("BASH", TOOLS)?.name, "bash")
  assert.equal(resolveToolName("read-file", TOOLS)?.name, "read_file")
  assert.equal(resolveToolName("shell", TOOLS)?.name, "bash")
  assert.equal(resolveToolName("unknown_tool", TOOLS), undefined)
  assert.equal(resolveToolName("bash", []), undefined)
})

test("createXmlSplitter：<arguments> 中被写成字符串的数组 / 整数按 schema 还原", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<tool_call_call id="c1" name="mcp__shevery-mcp__load_tools">\n<arguments>\n{"tools":"[\\"shell\\"]"}\n</arguments>\n</tool_call_call>',
  )
  assert.equal(out1.calls.length, 1)
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { tools: ["shell"] })
  assert.deepEqual(s1.end().calls, [])

  const s2 = createToolCallSplitter({ tools: TOOLS })
  const out2 = s2.push(
    '<tool_call_call id="c2" name="mcp__phone__android_shell"><arguments>{"timeout_ms":"15000","command":"echo hi"}</arguments></tool_call_call>',
  )
  assert.equal(out2.calls.length, 1)
  const args2 = JSON.parse(out2.calls[0].arguments)
  assert.deepEqual(args2, { timeout_ms: 15000, command: "echo hi" })
  assert.equal(Number.isInteger(args2.timeout_ms), true)
})

test("createXmlSplitter：字符串字段即使像 JSON 也保持原字符串", () => {
  for (const command of ["123", "true", '["shell"]', '{"a":1}']) {
    const splitter = createToolCallSplitter({ tools: TOOLS })
    const out = splitter.push(
      `<tool_call_call id="c" name="bash"><arguments>${JSON.stringify({ command })}</arguments></tool_call_call>`,
    )
    assert.equal(out.calls.length, 1)
    const args = JSON.parse(out.calls[0].arguments)
    assert.equal(args.command, command)
    assert.equal(typeof args.command, "string")
  }
})

test("coerceValue：严格按声明类型纠偏，坏 JSON 或类型不符保持原样", () => {
  assert.equal(coerceValue("true", { type: "boolean" }), true)
  assert.equal(coerceValue("1.5", { type: "number" }), 1.5)
  assert.equal(coerceValue("15000", { type: "integer" }), 15000)
  assert.equal(coerceValue(" 15000 ", { type: "integer" }), 15000)
  assert.equal(coerceValue("9007199254740993", { type: "integer" }), "9007199254740993")
  assert.equal(coerceValue("1234567890123456789", { type: "integer" }), "1234567890123456789")
  assert.equal(coerceValue("1.5", { type: "integer" }), "1.5")
  assert.equal(coerceValue("true", { type: "integer" }), "true")
  assert.deepEqual(coerceValue('{"a":1}', { type: "object" }), { a: 1 })
  assert.equal(coerceValue("{oops", { type: "object" }), "{oops")
  assert.equal(coerceValue("not json", { type: "array" }), "not json")
  assert.equal(coerceValue('"quoted"', { type: "integer" }), '"quoted"')
  assert.equal(coerceValue("", { type: "integer" }), "")
  assert.equal(coerceValue(42, { type: "string" }), 42)
  assert.equal(coerceValue("1", { type: "integer" }, 9), "1")
})

test("coerceValue：嵌套递归、联合类型、无 type 不猜、null 与 key 保留", () => {
  const schema = {
    type: "object",
    properties: {
      items: { type: "array", items: { type: "object", properties: { n: { type: "integer" } } } },
      id: { type: ["integer", "null"] },
      mode: { enum: [1, 2] },
      maybe: { type: ["string", "null"] },
      flag: { type: "boolean" },
    },
  }
  const args = {
    items: ['{"n":"7"}', { n: "8" }],
    id: "3",
    mode: "1",
    maybe: "123",
    flag: "true",
    extra: '["keep"]',
  }
  const out = coerceValue(args, schema)
  assert.deepEqual(out, {
    items: [{ n: 7 }, { n: 8 }],
    id: 3,
    mode: "1",
    maybe: "123",
    flag: true,
    extra: '["keep"]',
  })
  assert.deepEqual(Object.keys(out), Object.keys(args))

  assert.equal(coerceValue(null, { type: "array" }), null)
  assert.equal(coerceValue(null, { type: ["integer", "null"] }), null)
  assert.equal(coerceValue("null", { type: ["integer", "null"] }), null)
  assert.equal(coerceValue("5", { type: ["integer", "null"] }), 5)
  assert.equal(coerceValue("1", { enum: [1, 2] }), "1")
  assert.equal(coerceValue("1", {}), "1")
  assert.equal(coerceValue("1", null), "1")
  assert.equal(coerceValue("1", "integer"), "1")
})

test("coerceArgs：非普通对象或缺失 schema 时原样返回", () => {
  const schema = TOOLS.find((t) => t.name === "mcp__shevery-mcp__load_tools").parameters
  assert.deepEqual(coerceArgs({ tools: '["shell"]' }, schema), { tools: ["shell"] })

  const arr = ["a"]
  assert.equal(coerceArgs(arr, schema), arr)
  assert.equal(coerceArgs("x", schema), "x")
  assert.equal(coerceArgs(null, schema), null)
  const raw = { tools: '["shell"]' }
  assert.equal(coerceArgs(raw, undefined), raw)
  assert.equal(coerceArgs(raw, { type: "object" }), raw)
  assert.deepEqual(coerceArgs({ ...raw, other: "1" }, schema), { tools: ["shell"], other: "1" })
})

test("createXmlSplitter：纯 JSON body / function_calls 包装器也纠偏", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<tool_call_call id="c1" name="mcp__phone__android_shell">{"command":"echo hi","timeout_ms":"15000"}</tool_call_call>',
  )
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { command: "echo hi", timeout_ms: 15000 })

  const s2 = createToolCallSplitter({ tools: TOOLS })
  const out2 = s2.push(
    '<tool_call>{"name":"mcp__shevery-mcp__load_tools","arguments":{"tools":"[\\"shell\\"]"}}</tool_call>',
  )
  assert.equal(out2.calls.length, 1)
  assert.equal(out2.calls[0].name, "mcp__shevery-mcp__load_tools")
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { tools: ["shell"] })

  const s3 = createToolCallSplitter({ tools: TOOLS })
  const out3 = s3.push(
    '<function_calls><invoke name="mcp__phone__android_shell"><arguments>{"command":"echo hi","timeout_ms":"15000"}</arguments></invoke></function_calls>',
  )
  assert.equal(out3.calls.length, 1)
  assert.deepEqual(JSON.parse(out3.calls[0].arguments), { command: "echo hi", timeout_ms: 15000 })
})

test("createXmlSplitter：DeepSeek 特殊 token 与 ```json 围栏也纠偏", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>mcp__phone__android_shell<｜tool▁sep｜>{"command":"echo hi","timeout_ms":"15000"}<｜tool▁call▁end｜><｜tool▁calls▁end｜>',
  )
  assert.equal(out1.calls.length, 1)
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { command: "echo hi", timeout_ms: 15000 })

  const s2 = createToolCallSplitter({ tools: TOOLS })
  const out2 = s2.push('```json\n{"name":"mcp__shevery-mcp__load_tools","arguments":{"tools":"[\\"shell\\"]"}}\n```')
  assert.equal(out2.calls.length, 1)
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { tools: ["shell"] })
})

test("回归：<parameter> 字符串参数与 DSML string 属性保持原行为", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<tool_call_call id="c1" name="bash"><parameters><parameter name="command">echo "hi"</parameter></parameters></tool_call_call>',
  )
  assert.equal(out1.calls.length, 1)
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { command: 'echo "hi"' })

  const s2 = createToolCallSplitter({ tools: TOOLS })
  const out2 = s2.push(
    '<｜DSML｜function_calls><｜DSML｜invoke name="mcp__phone__android_shell"><｜DSML｜parameter name="command" string="true">echo "hi"</｜DSML｜parameter><｜DSML｜parameter name="timeout_ms" string="false">15000</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
  )
  assert.equal(out2.calls.length, 1)
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { command: 'echo "hi"', timeout_ms: 15000 })

  // 工具声明优先：DSML string="true" 但 schema 期望数组时也还原
  const s3 = createToolCallSplitter({ tools: TOOLS })
  const out3 = s3.push(
    '<｜DSML｜function_calls><｜DSML｜invoke name="mcp__shevery-mcp__load_tools"><｜DSML｜parameter name="tools" string="true">["shell"]</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
  )
  assert.equal(out3.calls.length, 1)
  assert.deepEqual(JSON.parse(out3.calls[0].arguments), { tools: ["shell"] })
})

test("纠偏用解析后的工具 schema：别名 / 大小写 / 标点命中后仍纠偏", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<tool_call_call id="c1" name="mcp-phone-android-shell"><arguments>{"command":"echo hi","timeout_ms":"15000"}</arguments></tool_call_call>',
  )
  assert.equal(out1.calls.length, 1)
  assert.equal(out1.calls[0].name, "mcp__phone__android_shell")
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { command: "echo hi", timeout_ms: 15000 })

  const s2 = createToolCallSplitter({ tools: TOOLS })
  const out2 = s2.push(
    '<tool_call_call id="c2" name="MCP__SHEVERY-MCP__LOAD_TOOLS"><arguments>{"tools":"[\\"shell\\"]"}</arguments></tool_call_call>',
  )
  assert.equal(out2.calls[0].name, "mcp__shevery-mcp__load_tools")
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { tools: ["shell"] })

  const s3 = createToolCallSplitter({ tools: TOOLS })
  const out3 = s3.push('<tool_call_call id="c3" name="shell"><arguments>{"command":"123"}</arguments></tool_call_call>')
  assert.equal(out3.calls[0].name, "bash")
  assert.deepEqual(JSON.parse(out3.calls[0].arguments), { command: "123" })
})

test("createXmlSplitter：长属性 opener 在任意位置切片都不泄漏半截标记为正文", () => {
  const block =
    `<tool_call id="call_${"x".repeat(80)}" name="bash"><arguments>{"command":"ls"}</arguments></tool_call>`
  const text = `前言 ${block} 后记`

  // 每个切分位置拆成两段 + 逐字符切片
  for (let i = 1; i < text.length; i++) {
    const s = createToolCallSplitter({ tools: TOOLS })
    const a = s.push(text.slice(0, i))
    const b = s.push(text.slice(i))
    const e = s.end()
    const out = a.text + b.text + e.text
    const calls = [...a.calls, ...b.calls, ...e.calls]
    assert.equal(out, "前言  后记", `切分点 ${i} 泄漏了标记`)
    assert.equal(calls.length, 1, `切分点 ${i} 调用数不对`)
    assert.equal(calls[0].name, "bash")
  }
  const s = createToolCallSplitter({ tools: TOOLS })
  let textOut = ""
  const calls = []
  for (const ch of text) {
    const r = s.push(ch)
    textOut += r.text
    calls.push(...r.calls)
  }
  const tail = s.end()
  textOut += tail.text
  calls.push(...tail.calls)
  assert.equal(textOut, "前言  后记")
  assert.deepEqual(calls, [{ id: `call_${"x".repeat(80)}`, name: "bash", arguments: '{"command":"ls"}' }])

  // 流结束时仍未闭合的半截 opener 全部放出为正文
  const sPartial = createToolCallSplitter({ tools: TOOLS })
  assert.equal(sPartial.push('前言 <tool_call id="call_').text, "前言 ")
  assert.equal(sPartial.end().text, '<tool_call id="call_')
})

test("未知工具或未声明工具：参数原样，不纠偏", () => {
  const s1 = createToolCallSplitter({ tools: TOOLS })
  const out1 = s1.push(
    '<tool_call_call id="c1" name="no_such_tool"><arguments>{"timeout_ms":"15000","tools":"[\\"shell\\"]"}</arguments></tool_call_call>',
  )
  assert.equal(out1.calls.length, 1)
  assert.equal(out1.calls[0].name, "no_such_tool")
  assert.deepEqual(JSON.parse(out1.calls[0].arguments), { timeout_ms: "15000", tools: '["shell"]' })

  const s2 = createToolCallSplitter({ tools: [] })
  const out2 = s2.push(
    '<tool_call_call id="c2" name="mcp__phone__android_shell"><arguments>{"timeout_ms":"15000"}</arguments></tool_call_call>',
  )
  assert.equal(out2.calls.length, 1)
  assert.equal(out2.calls[0].name, "mcp__phone__android_shell")
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { timeout_ms: "15000" })
})
