// Comate SaaS backend client (protocol notes in docs/protocol.md).
//
// Auth: the license itself (login-name header, key query). No token exchange, no signing.
// Two endpoint families are used:
//   - web JSON: /api/user, /api/key/valid/{license}, /api/v2/api/models/available, /api/user/agent/balance
//   - Zulu agent: /api/aidevops/autocomate/rest/autowork/v2/{conversation,task,execute} + /v1/file/upload
//
// Streaming uses a response-header timeout plus an idle timeout (never one wall-clock cap).

import {
  HOST,
  CLIENT,
  USER_AGENT,
  REQUEST_TIMEOUT_MS,
  STREAM_FIRST_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
} from "./constants.mjs"
import { CODES, classifyUpstream, hintFor, errorTypeOf, retryAfterMsOf } from "./errors.mjs"
import { redactText } from "./redact.mjs"

export const AUTOWORK = "/api/aidevops/autocomate/rest/autowork"

export class ComateError extends Error {
  constructor(message, { status = 502, code = CODES.UPSTREAM_ERROR, kind = "upstream", upstreamStatus = 0, upstreamCode = 0, retryAfterMs = 0, hint } = {}) {
    super(redactText(message || "Comate 请求失败"))
    this.name = "ComateError"
    this.status = status
    this.code = code
    this.kind = kind
    this.upstreamStatus = upstreamStatus
    this.upstreamCode = upstreamCode
    this.retryAfterMs = retryAfterMs
    this.hint = hint ?? hintFor(code)
    this.type = errorTypeOf(code)
  }
}

export function trimHost(host) {
  return String(host || HOST).replace(/\/+$/u, "").replace(/\/api$/u, "")
}

export function traceId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/** Headers the official Zulu CLI sends (see docs/protocol.md「鉴权」). */
export function userHeaders(license, extra = {}) {
  const enc = encodeURIComponent(String(license ?? ""))
  return {
    "login-name": enc,
    "Uuap-login-name": enc,
    "X-Source": "COMATE",
    "Content-Type": "application/json",
    "plugin-version": `${CLIENT.ide}-${CLIENT.pluginVersion}`,
    "x-skip-fcnap": "yes",
    "Accept-Language": "zh-CN,zh",
    "User-Agent": USER_AGENT,
    ...extra,
  }
}

export function clientInfo(license) {
  return { username: license, ide: CLIENT.ide, ideVersion: CLIENT.ideVersion, pluginVersion: CLIENT.pluginVersion }
}

/** Build a ComateError from an upstream failure triple, keeping the upstream message. */
export function errorFromUpstream({ status = 502, upstreamCode = 0, message = "", retryAfterMs = 0, hint } = {}) {
  const c = classifyUpstream({ status, upstreamCode, message })
  return new ComateError(message || `Comate HTTP ${status}`, {
    status: c.status,
    code: c.code,
    kind: c.kind,
    upstreamStatus: status,
    upstreamCode: Number(upstreamCode) || 0,
    retryAfterMs,
    hint: hint ?? (c.kind === "risk" ? "文心快码触发风控/频率限制：已按账号冷却，稍后再试。" : undefined),
  })
}

function envelopeMessage(json) {
  if (!json || typeof json !== "object") return ""
  return String(json.message ?? json.msg ?? json.error?.message ?? json.error ?? "").trim()
}

/** Read a JSON envelope ({code,message,data}) and return data, throwing a classified error otherwise. */
export function unwrapEnvelope(json, what, { status = 200 } = {}) {
  const code = Number(json?.code)
  if (json && typeof json === "object" && Number.isFinite(code) && code !== 200 && code !== 0) {
    throw errorFromUpstream({ status: code >= 400 ? code : 502, upstreamCode: code, message: envelopeMessage(json) || `Comate ${what} 失败 (code ${code})` })
  }
  return json?.data
}

/**
 * Parse an SSE response body: lines split across chunks, CRLF, comments, multi-line data.
 * Yields the JSON object of each dispatched event. A non-JSON data block throws (no silent drops).
 */
export async function* parseSSE(body, { secrets = [] } = {}) {
  if (!body) return
  const decoder = new TextDecoder()
  let buf = ""
  let dataLines = []
  const flush = () => {
    if (!dataLines.length) return undefined
    const payload = dataLines.join("\n").trim()
    dataLines = []
    if (!payload || payload === "[DONE]") return undefined
    try {
      return JSON.parse(payload)
    } catch {
      throw new ComateError(`Comate SSE 帧不是合法 JSON：${redactText(payload, secrets).slice(0, 120)}`, {
        status: 502,
        code: CODES.UPSTREAM_ERROR,
        kind: "upstream",
      })
    }
  }
  const consumeLine = (line) => {
    line = line.replace(/\r$/u, "")
    if (line === "") return flush()
    if (line.startsWith(":")) return undefined
    if (/^(event|id|retry):/u.test(line)) return undefined
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /u, ""))
    return undefined
  }
  for await (const chunk of body) {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
    let idx
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      const ev = consumeLine(line)
      if (ev) yield ev
    }
  }
  buf += decoder.decode()
  if (buf) {
    const ev = consumeLine(buf)
    if (ev) yield ev
  }
  const last = flush()
  if (last) yield last
}

/**
 * Create a client bound to one license.
 * @param {{license:string, fetchImpl?:Function, host?:string, timeoutMs?:number}} opts
 */
export function createClient({ license, fetchImpl, host = HOST, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (!license || typeof license !== "string") throw new ComateError("缺少 Comate license", { status: 401, code: CODES.SIGN_IN_REQUIRED, kind: "auth" })
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const base = trimHost(host)
  const lic = license.trim()
  const secrets = [lic]

  function timeoutError(what) {
    return new ComateError(`Comate ${what} 超时`, { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "timeout" })
  }

  async function requestJson(path, { method = "GET", body, signal, headers = {}, limitMs = timeoutMs, what = "请求" } = {}) {
    const ctrl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ctrl.abort()
    }, Math.max(1, Number(limitMs) || timeoutMs))
    const onAbort = () => ctrl.abort(signal?.reason)
    if (signal) signal.aborted ? ctrl.abort(signal.reason) : signal.addEventListener("abort", onAbort, { once: true })
    let res
    let text = ""
    try {
      res = await f(base + path, {
        method,
        headers: userHeaders(lic, { "X-Trace-Id": traceId(), ...headers }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      })
      text = await res.text()
    } catch (err) {
      if (timedOut) throw timeoutError(what)
      if (signal?.aborted) throw new ComateError("Comate 请求已取消", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "aborted" })
      throw new ComateError(`Comate 网络错误：${redactText(err?.message ?? String(err), secrets)}`, {
        status: 503,
        code: CODES.UPSTREAM_UNAVAILABLE,
        kind: "unavailable",
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
    }
    const retryAfterMs = retryAfterMsOf(res.headers)
    let json
    try {
      json = text ? JSON.parse(text) : {}
    } catch {
      json = undefined
    }
    if (res.status === 401 || res.status === 403) throw errorFromUpstream({ status: res.status, message: envelopeMessage(json) || `HTTP ${res.status}`, retryAfterMs })
    if (res.status === 429) throw errorFromUpstream({ status: 429, message: envelopeMessage(json) || "HTTP 429", retryAfterMs })
    if (!res.ok) throw errorFromUpstream({ status: res.status, message: envelopeMessage(json) || `HTTP ${res.status}`, retryAfterMs })
    if (json === undefined) throw new ComateError(`Comate ${what} 返回非 JSON 响应：${redactText(text, secrets).slice(0, 120)}`, { status: 502, code: CODES.UPSTREAM_ERROR })
    return { json, headers: res.headers, retryAfterMs }
  }

  return {
    license: lic,
    host: base,

    /** GET /api/key/valid/{license} → boolean (invalid license is HTTP 200 + status FORBIDDEN / data false). */
    async validate(signal) {
      const { json } = await requestJson(`/api/key/valid/${encodeURIComponent(lic)}`, { signal, what: "license 校验" })
      if (String(json?.status ?? "").toUpperCase() === "FORBIDDEN") return false
      return Boolean(json?.data)
    },

    /** GET /api/v2/api/models/available → raw model rows. */
    async listModels(signal) {
      const q = new URLSearchParams({
        key: lic,
        type: "ZULU",
        repoName: "",
        loopVersion: "v2",
        zuluVersion: CLIENT.pluginVersion,
        source: "plugin",
      })
      const { json, retryAfterMs } = await requestJson(`/api/v2/api/models/available?${q}`, { signal, what: "模型列表" })
      if (String(json?.status ?? "").toUpperCase() === "FORBIDDEN") {
        throw new ComateError("Comate 拒绝了 license", { status: 401, code: CODES.SESSION_EXPIRED, kind: "auth" })
      }
      const data = json?.data
      if (Array.isArray(data)) return data
      if (Array.isArray(data?.models)) return data.models
      if (Number.isFinite(Number(json?.code))) {
        throw errorFromUpstream({ status: Number(json.code) || 502, upstreamCode: json.code, message: envelopeMessage(json) || "模型列表失败", retryAfterMs })
      }
      return []
    },

    /** POST …/v2/conversation → data.id */
    async createConversation(signal, { limitMs = timeoutMs } = {}) {
      const { json } = await requestJson(`${AUTOWORK}/v2/conversation`, { method: "POST", body: clientInfo(lic), signal, limitMs, what: "创建会话" })
      const data = unwrapEnvelope(json, "创建会话")
      if (data?.id == null) throw new ComateError("Comate 创建会话没有返回 id", { status: 502, code: CODES.INTERNAL_ERROR, kind: "internal" })
      return data.id
    },

    /** POST …/v2/task → data.taskId */
    async createTask(conversationId, signal) {
      const { json } = await requestJson(`${AUTOWORK}/v2/task`, {
        method: "POST",
        body: {
          conversationId,
          ...clientInfo(lic),
          agentId: CLIENT.agentId,
          agentInfo: { agentId: CLIENT.agentId, agentName: CLIENT.agentName, isProjectAgent: false },
        },
        signal,
        what: "创建任务",
      })
      const data = unwrapEnvelope(json, "创建任务")
      if (data?.taskId == null) throw new ComateError("Comate 创建任务没有返回 taskId", { status: 502, code: CODES.INTERNAL_ERROR, kind: "internal" })
      return data.taskId
    },

    async createSession(signal) {
      const conversationId = await this.createConversation(signal)
      const taskId = await this.createTask(conversationId, signal)
      return { conversationId, taskId }
    },

    /** POST …/v1/file/upload → {id, url} for an IMAGE context. */
    async uploadFile({ name, mime, base64 }, signal) {
      const { json } = await requestJson(`${AUTOWORK}/v1/file/upload`, {
        method: "POST",
        body: { fileName: name, contentType: mime, scene: "Composer", fileData: base64 },
        signal,
        what: "上传图片",
      })
      const data = unwrapEnvelope(json, "上传图片")
      if (data?.id == null) throw new ComateError("Comate 上传图片没有返回 id", { status: 502, code: CODES.INTERNAL_ERROR, kind: "internal" })
      return { id: data.id, url: data.url }
    },

    /** Body for POST …/v2/execute, built as the official client (ParameterCollector.start). */
    buildExecuteBody({
      session,
      query,
      modelKey,
      systemReminder,
      toolUseResults = [],
      contexts = [],
      isUserQuery = true,
      isFirstQuery = true,
      thinkingEnabled,
      effort,
      hasMcp = false,
      skillInfos,
    }) {
      const body = {
        ...clientInfo(lic),
        taskId: session.taskId,
        conversationId: session.conversationId,
        agentId: CLIENT.agentId,
        query: query ?? "",
        modelKey,
        thinkingEnabled,
        effort,
        sendMode: "normal",
        startGoal: false,
        hasMcp: !!hasMcp,
        isUserQuery,
        isMockQuery: false,
        localIndex: false,
        agentVersion: CLIENT.agentVersion,
        systemReminder: systemReminder ?? "",
        uploadBaseInfo: {
          extName: CLIENT.ide,
          extVersion: CLIENT.pluginVersion,
          ideType: CLIENT.ide,
          ideName: CLIENT.ide,
          ideVersion: CLIENT.ideVersion,
          vcsType: "git",
          vcsRepo: "",
          vcsBranchName: "",
          license: lic,
          pluginVersion: CLIENT.pluginVersion,
          triggerSource: "",
        },
        sysInfo: { os: process.platform, defaultShell: "", homeDir: "", installedCommands: [], notInstalledCommands: [], workspacePath: "" },
        contexts,
        toolUseResults,
        subAgents: [],
        extendUserQueryInfo: { commands: [], skills: [], subagents: [], rules: [] },
        extend: { isMultiWorkspace: false, useWorkflow: false },
        agentInfo: { type: "main", agentId: CLIENT.agentId, agentName: CLIENT.agentName, isProjectAgent: false, isCustomAgent: false },
      }
      if (isFirstQuery) body.isFirstQuery = true
      if (Array.isArray(skillInfos)) body.skillInfos = skillInfos
      // undefined fields are dropped by JSON.stringify; keep the object shape honest.
      if (thinkingEnabled === undefined) delete body.thinkingEnabled
      if (effort === undefined) delete body.effort
      return body
    },

    /**
     * POST …/v2/execute (SSE). Yields parsed events; enforces header + idle timeouts.
     * Throws ComateError for upstream errors and terminal exception frames.
     */
    async *execute(body, { signal, headerTimeoutMs = STREAM_FIRST_TIMEOUT_MS, idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS } = {}) {
      const ctrl = new AbortController()
      let failure = null
      const abortWith = (err) => {
        if (!failure) failure = err
        if (!ctrl.signal.aborted) ctrl.abort()
      }
      const onExternal = () => abortWith(new ComateError("Comate 请求已取消", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "aborted" }))
      if (signal) signal.aborted ? onExternal() : signal.addEventListener("abort", onExternal, { once: true })
      let headerTimer = setTimeout(() => abortWith(new ComateError("等文心快码响应头超时", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "timeout" })), Math.max(1, headerTimeoutMs))
      let idleTimer
      let reader
      try {
        const res = await f(`${base}${AUTOWORK}/v2/execute`, {
          method: "POST",
          headers: userHeaders(lic, { "X-Trace-Id": traceId(), Accept: "text/event-stream" }),
          body: JSON.stringify(body),
          signal: ctrl.signal,
        })
        clearTimeout(headerTimer)
        headerTimer = undefined
        const ct = res.headers.get("content-type") || ""
        if (!ct.includes("text/event-stream")) {
          const text = await res.text()
          let json
          try {
            json = JSON.parse(text)
          } catch {
            json = undefined
          }
          const retryAfterMs = retryAfterMsOf(res.headers)
          if (json !== undefined) {
            const code = Number(json?.code)
            if (Number.isFinite(code) && code !== 200 && code !== 0) {
              throw errorFromUpstream({ status: code >= 400 ? code : res.status, upstreamCode: code, message: envelopeMessage(json) || `Comate 执行失败 (code ${code})`, retryAfterMs })
            }
            if (!res.ok) throw errorFromUpstream({ status: res.status, message: envelopeMessage(json) || `HTTP ${res.status}`, retryAfterMs })
            throw new ComateError(`Comate 执行没有返回事件流：${redactText(text, secrets).slice(0, 160)}`, { status: 502, code: CODES.UPSTREAM_ERROR })
          }
          if (!res.ok) throw errorFromUpstream({ status: res.status, message: redactText(text, secrets).slice(0, 300) || `HTTP ${res.status}`, retryAfterMs })
          throw new ComateError(`Comate 执行没有返回事件流：${redactText(text, secrets).slice(0, 160)}`, { status: 502, code: CODES.UPSTREAM_ERROR })
        }
        const kickIdle = () => {
          clearTimeout(idleTimer)
          idleTimer = setTimeout(() => abortWith(new ComateError("文心快码流空闲超时", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "timeout" })), Math.max(1, idleTimeoutMs))
        }
        kickIdle()
        reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ""
        let dataLines = []
        const dispatch = function* () {
          if (!dataLines.length) return
          const payload = dataLines.join("\n").trim()
          dataLines = []
          if (!payload || payload === "[DONE]") return
          let ev
          try {
            ev = JSON.parse(payload)
          } catch {
            throw new ComateError(`Comate SSE 帧不是合法 JSON：${redactText(payload, secrets).slice(0, 120)}`, { status: 502, code: CODES.UPSTREAM_ERROR })
          }
          yield ev
        }
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          kickIdle()
          buf += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, idx).replace(/\r$/u, "")
            buf = buf.slice(idx + 1)
            if (line === "") {
              yield* dispatch()
            } else if (!line.startsWith(":") && !/^(event|id|retry):/u.test(line) && line.startsWith("data:")) {
              dataLines.push(line.slice(5).replace(/^ /u, ""))
            }
          }
        }
        buf += decoder.decode()
        if (buf) {
          const line = buf.replace(/\r$/u, "")
          if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /u, ""))
        }
        yield* dispatch()
        if (failure) throw failure
      } catch (err) {
        if (failure) throw failure
        if (err instanceof ComateError) throw err
        if (signal?.aborted) throw new ComateError("Comate 请求已取消", { status: 504, code: CODES.UPSTREAM_TIMEOUT, kind: "aborted" })
        throw new ComateError(`Comate 流式请求失败：${redactText(err?.message ?? String(err), secrets)}`, {
          status: 503,
          code: CODES.UPSTREAM_UNAVAILABLE,
          kind: "unavailable",
        })
      } finally {
        if (headerTimer) clearTimeout(headerTimer)
        if (idleTimer) clearTimeout(idleTimer)
        signal?.removeEventListener?.("abort", onExternal)
        try {
          await reader?.cancel?.()
        } catch {
          // reader may already be closed/released
        }
      }
    },
  }
}
