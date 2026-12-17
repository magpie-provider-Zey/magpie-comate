import test from "node:test"
import assert from "node:assert/strict"

import {
  SESSION_DEFAULTS,
  buildDelta,
  canonMessage,
  chainHashes,
  createSessionStore,
  extendHash,
  findContinuation,
  licenseHash,
  replyMessage,
  sessionScope,
} from "../../src/sessions.mjs"
import { LICENSE, PUBLIC_FLASH, sha256 } from "../helpers.mjs"

test("chainHashes：h[0]=scope，后续每步哈希上一条与规范化消息；参数变化即换链", () => {
  assert.equal(SESSION_DEFAULTS.ttlMs > 0, true)
  assert.ok(SESSION_DEFAULTS.max > 0)

  const scope = sessionScope(LICENSE, PUBLIC_FLASH, "you are helpful", [{ name: "bash" }])
  assert.match(scope, /^[0-9a-f]{64}$/u)
  assert.equal(scope.includes(LICENSE), false)
  assert.match(licenseHash(LICENSE), /^[0-9a-f]{64}$/u)
  assert.equal(licenseHash(LICENSE).includes(LICENSE), false)

  const messages = [
    { role: "user", content: "hi there" },
    { role: "assistant", content: "hello", tool_calls: [{ id: "c1", function: { name: "bash" } }] },
    { role: "tool", tool_call_id: "c1", content: "done" },
    { role: "user", content: [{ type: "text", text: "next" }] },
  ]
  const hashes = chainHashes(scope, messages)
  assert.equal(hashes.length, messages.length + 1)
  assert.equal(hashes[0], scope)
  for (let i = 1; i < hashes.length; i++) {
    assert.equal(hashes[i], sha256(`${hashes[i - 1]}\n${canonMessage(messages[i - 1])}`))
  }
  assert.equal(hashes[1], sha256(`${scope}\nuser|hi there`))
  assert.equal(canonMessage(messages[1]), "assistant|hello|c1:bash")
  assert.equal(canonMessage(messages[2]), "tool|c1|done")
  assert.equal(canonMessage(messages[3]), "user|next")
  assert.equal(extendHash(hashes[hashes.length - 1], { role: "user", content: "x" }), sha256(`${hashes[hashes.length - 1]}\nuser|x`))

  assert.deepEqual(chainHashes(scope, messages), hashes)
  assert.notEqual(chainHashes("other-scope", messages)[1], hashes[1])
  assert.notEqual(sessionScope(LICENSE, PUBLIC_FLASH, "sys", []), sessionScope(LICENSE, PUBLIC_FLASH, "sys2", []))
  assert.notEqual(sessionScope(LICENSE, PUBLIC_FLASH, "sys", []), sessionScope("other-license", PUBLIC_FLASH, "sys", []))
})

test("findContinuation：命中后取走即删；delta 含 assistant 时拒绝且不取走", () => {
  const store = createSessionStore()
  const scope = sessionScope(LICENSE, PUBLIC_FLASH, "sys", [])
  const first = [{ role: "user", content: "你好" }]
  const hashesFirst = chainHashes(scope, first)
  const assistantReply = replyMessage("答复", [])
  const key = extendHash(hashesFirst[1], assistantReply)
  const entry = { session: { conversationId: "c1", taskId: "t1" }, pendingNative: {}, callNames: {}, carryResults: [] }
  store.set(key, entry)

  const full = [...first, assistantReply, { role: "user", content: "继续" }]
  const hashes = chainHashes(scope, full)
  assert.equal(hashes[2], key)
  const cont = findContinuation(store, hashes, full)
  assert.ok(cont)
  assert.equal(cont.index, 2)
  assert.deepEqual(cont.delta, [{ role: "user", content: "继续" }])
  assert.equal(cont.entry, entry)
  assert.equal(store.has(key), false)
  assert.equal(findContinuation(store, hashes, full), undefined)

  // delta 里有 assistant：不合法续聊，返回 undefined 且条目保留
  const store2 = createSessionStore()
  store2.set(key, entry)
  const fullWithAssistant = [...first, assistantReply, { role: "user", content: "继续" }, { role: "assistant", content: "再答复" }]
  const hashes2 = chainHashes(scope, fullWithAssistant)
  assert.equal(findContinuation(store2, hashes2, fullWithAssistant), undefined)
  assert.equal(store2.has(key), true)

  const store3 = createSessionStore()
  assert.equal(findContinuation(store3, hashes, full), undefined)
})

test("createSessionStore：TTL 过期与 take 语义", () => {
  let clock = 0
  const store = createSessionStore({ ttlMs: 100, now: () => clock })
  store.set("k", { session: { conversationId: "c" } })
  assert.equal(store.has("k"), true)
  assert.equal(store.size, 1)
  clock = 50
  assert.deepEqual(store.take("k"), { session: { conversationId: "c" } })
  assert.equal(store.take("k"), undefined)
  store.set("expired", { session: {} })
  clock = 151
  assert.equal(store.has("expired"), false)
  assert.equal(store.size, 0)
})

test("buildDelta：新用户消息、pendingNative 工具结果、普通工具结果与 carryResults", () => {
  const onlyUser = buildDelta([{ role: "user", content: "继续" }])
  assert.equal(onlyUser.query, "继续")
  assert.deepEqual(onlyUser.toolUseResults, [])
  assert.equal(onlyUser.isUserQuery, true)

  const pending = { call_1: { name: "bash", params: { cmd: "ls" } } }
  const mixed = buildDelta(
    [
      { role: "tool", tool_call_id: "call_1", content: "out" },
      { role: "tool", tool_call_id: "call_2", content: "other" },
      { role: "user", content: "然后" },
    ],
    pending,
    { call_2: "read" },
  )
  assert.deepEqual(mixed.toolUseResults, [
    { id: "call_1", name: "bash", success: true, params: { cmd: "ls" }, message: "out" },
  ])
  assert.ok(mixed.query.includes('<tool_result id="call_2" name="read">\nother\n</tool_result>'))
  assert.ok(mixed.query.includes("然后"))
  assert.equal(mixed.isUserQuery, true)

  const carry = [{ id: "old", name: "x", success: true, params: {}, message: "m" }]
  const onlyTool = buildDelta([{ role: "tool", tool_call_id: "t9", content: "res" }], {}, {}, carry)
  assert.equal(onlyTool.toolUseResults[0].id, "old")
  assert.equal(onlyTool.toolUseResults.length, 1)
  assert.ok(onlyTool.query.includes('<tool_result id="t9" name="">\nres\n</tool_result>'))
  assert.ok(onlyTool.query.includes("Continue: use the tool results above to proceed with the task."))
  assert.equal(onlyTool.isUserQuery, true)

  const fnResult = buildDelta([{ role: "function", name: "fn", content: "ret" }])
  assert.ok(fnResult.query.includes('<tool_result id="" name="fn">\nret\n</tool_result>'))

  const empty = buildDelta([], {}, {}, carry)
  assert.deepEqual(empty, { query: "", toolUseResults: carry, isUserQuery: false })
})
