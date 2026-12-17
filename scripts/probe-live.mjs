#!/usr/bin/env node
// magpie-comate 真机探针（只走 3426 shim，不读 3425，不读凭据文件）
//
//   node scripts/probe-live.mjs                      # 默认 dry-run：只打印请求计划，不发网络请求
//   node scripts/probe-live.mjs --live               # GET http://127.0.0.1:3426/v1/models
//   node scripts/probe-live.mjs --live --chat <model>  # 额外 POST /v1/chat/completions（stream:false）
//
// 退出码：dry-run 恒为 0；--live 请求失败 / 非 200 为 1。

const BASE = "http://127.0.0.1:3426"
const MODELS_URL = `${BASE}/v1/models`
const CHAT_URL = `${BASE}/v1/chat/completions`
const TIMEOUT_MS = 10_000
const CHAT_MAX_TOKENS = 16

const args = process.argv.slice(2)
const live = args.includes("--live")
const chatIndex = args.indexOf("--chat")
const hasChat = chatIndex >= 0
const chatModel = hasChat ? String(args[chatIndex + 1] ?? "").trim() : ""
if (hasChat && (!chatModel || chatModel.startsWith("--"))) {
  console.error("用法错误：--chat 需要跟一个模型 id")
  process.exit(2)
}

const out = (line) => console.log(line)

if (!live) {
  out("probe-live（dry-run）：不发任何网络请求")
  out(`  计划请求：GET ${MODELS_URL}`)
  if (hasChat) {
    out(`  计划请求：POST ${CHAT_URL}  model=${chatModel}  stream=false  max_tokens=${CHAT_MAX_TOKENS}`)
  } else {
    out("  未指定 --chat：不会发送 POST /v1/chat/completions")
  }
  out("  加 --live 才真正发送（只走 3426，超时 10s）。")
  process.exit(0)
}

const timeout = () => AbortSignal.timeout(TIMEOUT_MS)

try {
  const res = await fetch(MODELS_URL, {
    method: "GET",
    headers: { accept: "application/json" },
    signal: timeout(),
  })
  const text = await res.text()
  out(`GET ${MODELS_URL} -> HTTP ${res.status}`)
  if (res.status !== 200) {
    out(`响应：${text.slice(0, 200)}`)
    process.exit(1)
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    console.error("响应不是合法 JSON")
    process.exit(1)
  }
  const ids = Array.isArray(payload?.data)
    ? payload.data.map((item) => String(item?.id ?? "")).filter(Boolean)
    : []
  const comateIds = ids.filter((id) => id.startsWith("comate/"))
  out(`包含 comate 模型：${comateIds.length > 0 ? "是" : "否"}（${comateIds.length} 个 / 共 ${ids.length} 个）`)
  if (comateIds.length) out(comateIds.join(", "))

  if (hasChat) {
    const body = {
      model: chatModel,
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      stream: false,
      max_tokens: CHAT_MAX_TOKENS,
    }
    const chatRes = await fetch(CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: timeout(),
    })
    const chatText = await chatRes.text()
    out(`POST ${CHAT_URL} -> HTTP ${chatRes.status}`)
    let parsed = null
    try {
      parsed = JSON.parse(chatText)
    } catch {
      parsed = null
    }
    const model = String(parsed?.model ?? "")
    const content = String(parsed?.choices?.[0]?.message?.content ?? parsed?.error?.message ?? "")
    out(`model: ${model || "?"}`)
    out(`content: ${content.slice(0, 200)}`)
    if (chatRes.status !== 200) process.exit(1)
    if (!parsed) {
      console.error("chat 响应不是合法 JSON")
      process.exit(1)
    }
  }
} catch (error) {
  console.error(`请求失败：${error?.message ?? error}`)
  process.exit(1)
}
