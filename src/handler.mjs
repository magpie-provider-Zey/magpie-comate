// OpenAI Chat Completions handler for one Comate account.
//
// Steps: catalog lookup (public id ↔ raw upstream id) → account cooldown gate → pacing
// slot → Comate agent turn (conversation reuse, XML/MCP tool bridge, images) → normalized
// OpenAI response (stream or JSON). The response `model` is always the request's public id.

import { ComateError, createClient, errorFromUpstream } from "./comate.mjs"
import { profileOf, findRawModel } from "./models.mjs"
import {
  normalizeTools,
  buildSystemReminder,
  buildQuery,
  thinkingFor,
  mapNativeCall,
  createXmlSplitter,
  createNativeCollector,
  textOf,
  MCP_SERVER,
  mcpSkillInfos,
  mcpServerToolText,
  TOOL_TAG,
  droppedNote,
  collectImages,
  maskImages,
  modelTakesImages,
  normToolName,
} from "./translate.mjs"
import {
  chainHashes,
  sessionScope,
  findContinuation,
  buildDelta,
  extendHash,
  replyMessage,
} from "./sessions.mjs"
import { CODES, errorResponse, errorFrame } from "./errors.mjs"
import { addUsage, toOpenAIUsage, withDualReasoning } from "./echo.mjs"
import { accountKeyOf } from "./auth.mjs"
import { redactText } from "./redact.mjs"
import { NONSTREAM_TOTAL_TIMEOUT_MS } from "./constants.mjs"

const MAX_NATIVE_ROUNDS = 3
const RETRY_CUT_CALL = `Your last tool call was cut off before it was complete, so it was not run. Output the complete tool call again now: the full <${TOOL_TAG} id="call_<unique>" name="<tool_name>"> block with <arguments> JSON, closed with </${TOOL_TAG}>. No other text.`
const SHORT_REMINDER_TOOLS = `Reminder: your built-in IDE tools are disabled. Call tools only with the full XML block from the start of this conversation: <${TOOL_TAG} id="call_<unique>" name="<tool_name>"><arguments>{JSON}</arguments></${TOOL_TAG}>, always closed, never in a code fence, no other format.`
const SHORT_REMINDER_MCP = `Reminder: your built-in IDE tools are disabled. Call tools only through use_mcp_tool with server_name "${MCP_SERVER}" (tools listed at the start of this conversation).`
const SHORT_REMINDER_NO_TOOLS = "Reminder: no tools are available; answer in text."

function toComateError(err, license) {
  if (err instanceof ComateError) return err
  if (err?.name === "AbortError") return new ComateError("Comate 请求已取消", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "aborted" })
  return new ComateError(`插件内部错误：${redactText(err?.message ?? String(err), [license])}`, {
    status: 502,
    code: CODES.INTERNAL_ERROR,
    kind: "internal",
  })
}

function errorResponseOf(err, license, modelInfo = {}) {
  const e = toComateError(err, license)
  const headers = {}
  if (e.status === 429) {
    const secs = e.retryAfterMs > 0 ? Math.max(1, Math.ceil(e.retryAfterMs / 1000)) : 0
    if (secs) headers["retry-after"] = String(secs)
  }
  if (e.status === 403 || e.status === 402) headers["x-magpie-sign-in"] = "kept"
  return errorResponse(e.status, e.code, e.message, {
    headers,
    hint: e.hint,
    secrets: [license],
    model: modelInfo.model ?? e.model,
    upstreamModel: modelInfo.upstreamModel ?? e.upstreamModel,
  })
}

function noteCooldownFailure(cooldown, accountKey, err) {
  if (!(err instanceof ComateError)) return
  const status = err.upstreamStatus || err.status
  cooldown.noteFailure(accountKey, { status, retryAfterMs: err.retryAfterMs, kind: err.kind })
}

/** Upload this turn's images → IMAGE context; failures drop the image rather than the turn. */
async function uploadImageContexts(client, images, signal) {
  const done = []
  for (const img of images) {
    try {
      const { id, url } = await client.uploadFile(img, signal)
      done.push({ id, name: img.name, url })
    } catch {
      // an image that cannot be uploaded is dropped
    }
  }
  return done.length ? [{ type: "IMAGE", imageIds: done.map((d) => d.id), images: done }] : []
}

/** Rounds of /execute on one session, answering internal native calls we don't have. */
async function* runRounds({ client, session, first, tools, toolMode, modelKey, thinkingEnabled, effort, signal, state }) {
  const mcp = toolMode === "mcp" && tools.length > 0
  let exec = first
  let retried = false
  for (let round = 0; round < MAX_NATIVE_ROUNDS; round++) {
    const body = client.buildExecuteBody({ session, modelKey, thinkingEnabled, effort, hasMcp: mcp, ...exec })
    const splitter = createXmlSplitter({ tools })
    const native = createNativeCollector()
    let roundCalls = 0
    for await (const ev of client.execute(body, { signal })) {
      const type = ev?.content?.type
      const detail = ev?.content?.detail
      if (type === "EXCEPTION") {
        throw new ComateError(`Comate 执行异常：${String(detail?.exceptionMsg ?? "未知异常")}`, { status: 502, code: CODES.UPSTREAM_ERROR, kind: "upstream" })
      }
      if (type === "QUOTA_EXCEED" || type === "DOWNGRADE") {
        throw new ComateError(`Comate 额度不足：${redactText(JSON.stringify(detail ?? {}).slice(0, 200), [client.license])}`, {
          status: 429,
          code: CODES.RATE_LIMITED,
          kind: "quota",
        })
      }
      if (type === "NEED_RETRY_EXCEPTION") {
        throw new ComateError(`Comate 要求重试：${String(detail?.exceptionMsg ?? "")}`.trim(), { status: 503, code: CODES.UPSTREAM_UNAVAILABLE, kind: "unavailable" })
      }
      if (!detail) continue
      if (type === "TOKEN_USAGE") {
        if (detail.usage) yield { type: "usage", usage: detail.usage }
        continue
      }
      if (type === "NOTIFICATION") continue
      if (typeof detail.reasoningDelta === "string" && detail.reasoningDelta) yield { type: "reasoning", text: detail.reasoningDelta }
      if (typeof detail.delta === "string" && detail.delta) {
        const { text, calls } = splitter.push(detail.delta)
        if (text) yield { type: "text", text }
        for (const call of calls) {
          roundCalls++
          yield { type: "tool_call", ...call }
        }
      }
      native.onEvent(ev)
    }
    const tail = splitter.end()
    if (tail.text) yield { type: "text", text: tail.text }
    for (const call of tail.calls) {
      roundCalls++
      yield { type: "tool_call", ...call }
    }
    const nativeCalls = native.result()
    if (tail.dropped.length && !roundCalls && !nativeCalls.length && tools.length) {
      if (!retried && round + 1 < MAX_NATIVE_ROUNDS) {
        retried = true
        exec = { query: RETRY_CUT_CALL, systemReminder: "", toolUseResults: [], isUserQuery: true, isFirstQuery: false }
        continue
      }
      yield { type: "text", text: droppedNote(tail.dropped) }
      break
    }
    if (tail.dropped.length) yield { type: "text", text: droppedNote(tail.dropped) }

    const internal = []
    for (const n of nativeCalls) {
      const mapped = mapNativeCall(n, tools)
      if (mapped) {
        state.pendingNative[n.id] = { name: n.name, params: n.params ?? {} }
        yield { type: "tool_call", id: n.id, name: mapped.tool.name, arguments: JSON.stringify(mapped.args ?? {}) }
      } else if (
        mcp &&
        normToolName(n.name) === "skill" &&
        (normToolName(n.params?.name) === normToolName(MCP_SERVER) || normToolName(n.params?.skill) === normToolName(MCP_SERVER))
      ) {
        internal.push({ id: n.id, name: n.name, success: true, params: n.params ?? {}, message: mcpServerToolText(tools) })
      } else {
        const how = mcp ? `use_mcp_tool with server_name "${MCP_SERVER}" and one of: ${tools.map((x) => x.name).join(", ")}` : `only the XML tools listed in the system reminder (${tools.map((x) => x.name).join(", ")})`
        internal.push({
          id: n.id,
          name: n.name,
          success: false,
          params: n.params ?? {},
          message: tools.length
            ? `Tool "${n.name}" is not available in this environment. Use ${how}, or answer in text.`
            : `Tool "${n.name}" is not available. No tools exist in this conversation; answer directly in text.`,
        })
      }
    }
    if (!internal.length) break
    if (state.calls.length > 0) {
      state.carryResults.push(...internal)
      break
    }
    exec = { query: "", systemReminder: "", toolUseResults: internal, isUserQuery: false, isFirstQuery: false }
  }
}

/** One chat turn → normalized {type:'text'|'reasoning'|'tool_call'|'usage'|'meta'} events. */
async function* runTurn({ client, body, modelRaw, publicId, modelKey, license, toolMode = "xml", sessions, effortHeader, signal }) {
  const tools = body.tool_choice === "none" ? [] : normalizeTools(body.tools)
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const images = modelTakesImages(modelRaw) ? collectImages(rawMessages) : []
  const messages = images.length ? maskImages(rawMessages) : rawMessages
  const convo = messages.filter((m) => m.role !== "system" && m.role !== "developer")
  const systemText = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOf(m.content))
    .join("\n\n")
  const { thinkingEnabled, effort } = thinkingFor(body, modelRaw, effortHeader)
  const mcp = toolMode === "mcp" && tools.length > 0
  const common = { tools, toolMode, modelKey, thinkingEnabled, effort, signal }

  let hashes
  let cont
  if (sessions) {
    hashes = chainHashes(sessionScope(license, publicId, `${systemText}\u0000toolMode=${mcp ? "mcp" : "xml"}`, tools), convo)
    cont = findContinuation(sessions, hashes, convo)
  }

  const state = { text: "", calls: [], pendingNative: {}, carryResults: [] }
  const track = (o) => {
    if (o.type === "text") state.text += o.text
    else if (o.type === "tool_call") state.calls.push(o)
    return o
  }

  let session
  let produced = false
  if (cont) {
    session = cont.entry.session
    const contexts = images.length ? await uploadImageContexts(client, images, signal) : []
    const d = buildDelta(cont.delta, cont.entry.pendingNative, cont.entry.callNames, cont.entry.carryResults)
    const first = {
      query: d.query,
      toolUseResults: d.toolUseResults,
      isUserQuery: d.isUserQuery,
      isFirstQuery: false,
      contexts,
      systemReminder: d.isUserQuery ? (mcp ? SHORT_REMINDER_MCP : tools.length ? SHORT_REMINDER_TOOLS : SHORT_REMINDER_NO_TOOLS) : "",
    }
    yield { type: "meta", session, reused: true }
    try {
      for await (const o of runRounds({ client, session, first, state, ...common })) {
        produced = true
        yield track(o)
      }
    } catch (e) {
      // Cached task may be gone server-side: start over with the full transcript, unless
      // output already went out or the failure cannot be helped by a fresh session.
      if (produced || e?.kind === "auth" || e?.kind === "quota" || signal?.aborted) throw e
      session = undefined
      state.text = ""
      state.calls = []
      state.pendingNative = {}
      state.carryResults = []
    }
  }
  if (!session) {
    session = await client.createSession(signal)
    yield { type: "meta", session, reused: false }
    const contexts = images.length ? await uploadImageContexts(client, images, signal) : []
    const shown = contexts.length ? maskImages(messages) : messages
    const first = {
      query: buildQuery(shown),
      systemReminder: buildSystemReminder(shown, tools, body.tool_choice, mcp ? "mcp" : "xml"),
      toolUseResults: [],
      contexts,
      isUserQuery: true,
      isFirstQuery: true,
      ...(mcp ? { skillInfos: mcpSkillInfos(tools) } : {}),
    }
    for await (const o of runRounds({ client, session, first, state, ...common })) yield track(o)
  }

  if (sessions && hashes) {
    const key = extendHash(hashes[convo.length], replyMessage(state.text, state.calls))
    const callNames = Object.fromEntries(state.calls.map((c) => [c.id, c.name]))
    sessions.set(key, { session, pendingNative: state.pendingNative, callNames, carryResults: state.carryResults })
  }
}

/**
 * Build the chat handler shared by one plugin instance.
 * @param {{fetchImpl?:Function, catalog:object, sessions:object, cooldown:object, pacing:object, logger?:object}} deps
 */
export function createChatHandler({ fetchImpl, catalog, sessions, cooldown, pacing, logger } = {}) {
  return async function handleChat({ body, license, signal, effortHeader, toolMode = "xml", sessionReuse = true }) {
    if (!body || typeof body !== "object") return errorResponse(400, CODES.INVALID_REQUEST, "请求体必须是 JSON 对象")
    if (!Array.isArray(body.messages)) return errorResponse(400, CODES.INVALID_REQUEST, "请求体缺少 messages 数组")
    const requested = String(body.model ?? "").trim()
    if (!requested) return errorResponse(400, CODES.INVALID_REQUEST, "请求体缺少 model（用目录里的公开模型 id）")

    let list
    try {
      list = await catalog.read(license, { signal })
    } catch (err) {
      const e = toComateError(err, license)
      const headers = e.status === 403 || e.status === 402 ? { "x-magpie-sign-in": "kept" } : undefined
      return errorResponse(e.status, e.code, e.message, { headers, hint: e.hint, secrets: [license] })
    }
    const raw = findRawModel(list, requested)
    if (!raw) {
      return errorResponse(404, CODES.MODEL_NOT_FOUND, `模型 "${redactText(requested, [license])}" 不在当前账号的 Comate 目录里`, {
        secrets: [license],
        model: requested,
      })
    }
    const profile = profileOf(raw)
    const publicId = profile.publicId
    const modelKey = profile.id // raw upstream modelId (sent as modelKey)
    const modelInfo = { model: publicId, upstreamModel: modelKey }
    const accountKey = accountKeyOf(license)

    const waitMs = cooldown.remaining(accountKey)
    if (waitMs > 0) {
      const secs = Math.max(1, Math.ceil(waitMs / 1000))
      return errorResponse(429, CODES.RATE_LIMITED, `文心快码账号冷却中：约 ${secs} 秒后恢复`, {
        headers: { "retry-after": String(secs) },
        hint: "冷却期不会请求上游；请等 Retry-After 后再试。",
        ...modelInfo,
      })
    }

    let release
    try {
      release = await pacing.acquire(accountKey, { signal })
    } catch {
      return errorResponse(504, CODES.UPSTREAM_TIMEOUT, "请求已取消", { ...modelInfo })
    }

    try {
      const client = createClient({ license, fetchImpl })
      const activeSessions = sessionReuse ? sessions : undefined
      const turnSignal = body.stream || !signal ? signal : AbortSignal.any([signal, AbortSignal.timeout(NONSTREAM_TOTAL_TIMEOUT_MS)])
      const it = runTurn({
        client,
        body,
        modelRaw: raw,
        publicId,
        modelKey,
        license,
        toolMode,
        sessions: activeSessions,
        effortHeader,
        signal: turnSignal,
      })[Symbol.asyncIterator]()

      const pre = []
      let done = false
      let session
      try {
        for (;;) {
          const r = await it.next()
          if (r.done) {
            done = true
            break
          }
          if (r.value?.type === "meta") {
            session = r.value.session
            continue
          }
          pre.push(r.value)
          break
        }
      } catch (err) {
        const e = toComateError(err, license)
        noteCooldownFailure(cooldown, accountKey, e)
        logger?.warn?.(`comate chat failed: ${e.code} ${e.message}`)
        return errorResponseOf(e, license, modelInfo)
      }

      const created = Math.floor(Date.now() / 1000)
      const id = `chatcmpl-comate-${session?.conversationId ?? "x"}-${Date.now().toString(36)}`
      const items = (async function* () {
        yield* pre
        if (done) return
        for (;;) {
          const r = await it.next()
          if (r.done) return
          if (r.value?.type !== "meta") yield r.value
        }
      })()

      if (!body.stream) {
        let text = ""
        let reasoning = ""
        const calls = []
        let usage
        try {
          for await (const o of items) {
            if (o.type === "text") text += o.text
            else if (o.type === "reasoning") reasoning += o.text
            else if (o.type === "tool_call") calls.push({ id: o.id, type: "function", function: { name: o.name, arguments: o.arguments } })
            else if (o.type === "usage") usage = addUsage(usage, o.usage)
          }
        } catch (err) {
          const e = toComateError(err, license)
          noteCooldownFailure(cooldown, accountKey, e)
          logger?.warn?.(`comate chat failed: ${e.code} ${e.message}`)
          return errorResponseOf(e, license, modelInfo)
        }
        cooldown.noteSuccess(accountKey)
        const message = { role: "assistant", content: text || (calls.length ? null : "") }
        if (reasoning) Object.assign(message, withDualReasoning({ reasoning_content: reasoning }))
        if (calls.length) message.tool_calls = calls
        return new Response(
          JSON.stringify({
            id,
            object: "chat.completion",
            created,
            model: publicId,
            choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop" }],
            usage: toOpenAIUsage(usage) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
        )
      }

      const enc = new TextEncoder()
      const includeUsage = !!body.stream_options?.include_usage
      const stream = new ReadableStream({
        async start(controller) {
          const send = (obj) => {
            try {
              controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`))
            } catch {
              // stream already closed by the client
            }
          }
          const chunk = (delta, finish = null) =>
            send({ id, object: "chat.completion.chunk", created, model: publicId, choices: [{ index: 0, delta, finish_reason: finish }] })
          let sentRole = false
          const role = () => {
            if (!sentRole) {
              sentRole = true
              chunk({ role: "assistant", content: "" })
            }
          }
          let toolIndex = 0
          let usage
          try {
            role()
            for await (const o of items) {
              if (o.type === "text") {
                role()
                chunk({ content: o.text })
              } else if (o.type === "reasoning") {
                role()
                chunk(withDualReasoning({ reasoning_content: o.text }))
              } else if (o.type === "tool_call") {
                role()
                chunk({ tool_calls: [{ index: toolIndex++, id: o.id, type: "function", function: { name: o.name, arguments: o.arguments } }] })
              } else if (o.type === "usage") {
                usage = addUsage(usage, o.usage)
              }
            }
            cooldown.noteSuccess(accountKey)
            chunk({}, toolIndex > 0 ? "tool_calls" : "stop")
            if (includeUsage) {
              send({
                id,
                object: "chat.completion.chunk",
                created,
                model: publicId,
                choices: [],
                usage: toOpenAIUsage(usage) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
              })
            }
            try {
              controller.enqueue(enc.encode("data: [DONE]\n\n"))
            } catch {
              // ignore
            }
          } catch (err) {
            const e = toComateError(err, license)
            noteCooldownFailure(cooldown, accountKey, e)
            send(errorFrame(e, modelInfo))
            try {
              controller.enqueue(enc.encode("data: [DONE]\n\n"))
            } catch {
              // ignore
            }
          } finally {
            try {
              controller.close()
            } catch {
              // ignore
            }
          }
        },
        cancel() {
          try {
            it.return?.()
          } catch {
            // ignore
          }
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      })
    } finally {
      release()
    }
  }
}

export { errorFromUpstream }
