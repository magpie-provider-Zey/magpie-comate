import test from "node:test"
import assert from "node:assert/strict"

import { createToolCallSplitter, resolveToolName } from "../../src/toolcalls.mjs"

const TOOLS = [
  {
    name: "bash",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  },
  {
    name: "read_file",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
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
