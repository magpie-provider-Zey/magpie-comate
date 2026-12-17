import { createHash } from "node:crypto"

export const LICENSE = "test-license-1234"
export const LICENSE_B = "test-license-5678"

export const PUBLIC_FLASH = "deepseek-v4.1-flash-1214"
export const OLD_FLASH_ALIAS = "deepseek-v4.1-flash"
export const PUBLIC_GLM = "glm-5.4"
export const RAW_FLASH = "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066"
export const RAW_GLM = "glm-5.4_a98255ca4eed435a88ef4a68bcec930d"

export const RAW_MODELS = [
  {
    modelId: RAW_FLASH,
    displayName: "Deepseek V4.1 Flash",
    maxContextWindow: 1000,
    ratio: "0.3x",
    supportImage: true,
    supportThinking: true,
    thinkingConfig: { switchable: false },
    effortConfig: { defaultLevel: "max", levels: [{ value: "low" }, { value: "high" }, { value: "max" }] },
  },
  {
    modelId: RAW_GLM,
    displayName: "GLM-5.4",
    maxContextWindow: 1000,
    ratio: "1x",
    supportImage: true,
    supportThinking: true,
    thinkingConfig: null,
    effortConfig: null,
  },
]

export const encoder = new TextEncoder()

export function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
}

export function sseResponse(chunks, { status = 200, headers = {} } = {}) {
  return new Response(streamOf(chunks), {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8", ...headers },
  })
}

export function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

export function jsonFrame(ev) {
  return `data: ${JSON.stringify(ev)}\n\n`
}

export function parseClientSse(text) {
  const frames = []
  let sawDone = false
  for (const block of String(text ?? "").split("\n\n")) {
    const trimmed = block.trim()
    if (!trimmed || !trimmed.startsWith("data:")) continue
    const payload = trimmed.slice("data:".length).trim()
    if (payload === "[DONE]") {
      sawDone = true
      continue
    }
    frames.push(JSON.parse(payload))
  }
  return { frames, sawDone }
}

export function makeChatFetch({ executeEvents = [], executeResponse, onCall } = {}) {
  const calls = []
  let conversations = 0
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    const parsed = new URL(href)
    const path = parsed.pathname
    const call = {
      href,
      path,
      method: init.method,
      headers: new Headers(init.headers ?? {}),
      body: init.body ? JSON.parse(init.body) : undefined,
      init,
    }
    calls.push(call)
    if (onCall) {
      const custom = await onCall({ path, init, parsed, calls, call })
      if (custom !== undefined) return custom
    }
    if (path.endsWith("/v2/conversation")) {
      conversations += 1
      return jsonResponse({ code: 200, message: "OK", data: { id: `conv-${conversations}` } })
    }
    if (path.endsWith("/v2/task")) {
      return jsonResponse({ code: 200, message: "OK", data: { taskId: `task-${conversations}` } })
    }
    if (path.endsWith("/v2/execute")) {
      if (executeResponse) return executeResponse({ init, calls, call })
      const frames = executeEvents.map(jsonFrame)
      frames.push("data: [DONE]\n\n")
      return sseResponse(frames)
    }
    if (path.endsWith("/api/v2/models/available")) {
      return jsonResponse({ code: 200, data: RAW_MODELS })
    }
    return jsonResponse({})
  }
  return {
    fetchImpl,
    calls,
    conversationCalls: () => calls.filter((call) => call.path.endsWith("/v2/conversation")),
    taskCalls: () => calls.filter((call) => call.path.endsWith("/v2/task")),
    executeCalls: () => calls.filter((call) => call.path.endsWith("/v2/execute")),
  }
}

export const fakeCatalog = {
  read: async () => RAW_MODELS,
  peek: () => RAW_MODELS,
  findModel: (license, requested) => RAW_MODELS.find((m) => m.modelId === requested),
  clear: () => {},
  size: RAW_MODELS.length,
  inflightSize: 0,
}

export function fakePacing() {
  return {
    acquire: async () => () => {},
    run: async (_key, fn) => fn(),
    reset: () => {},
    snapshot: () => ({ activeTotal: 0, activeByKey: {}, waiting: 0, keys: [] }),
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex")
}

export function asyncChunks(parts) {
  return (async function* () {
    for (const part of parts) yield part
  })()
}
