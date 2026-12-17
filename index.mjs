// magpie-comate —— 百度文心快码 Comate 的 magpie / OpenCode 供应商插件。
//
// 入口只做钩子装配，实现都在 src/：
//   ① config(cfg)                     provider.comate + 静态兜底模型表
//   ② auth.methods[]                  浏览器一键登录（百度登录页直开，自动带 Cookie 与积分）
//   ③ auth.loader(getAuth)            baseURL / apiKey / fetch（拦截 /models 与 /chat/completions）
//   ④ auth.usage(getAuth)             积分卡片（/api/user/agent/balance，需百度 Cookie）
//   ⑤ auth.checkin(getAuth)           搭子每天领积分（签到/任务/抽奖，随百度 Cookie 可用）
//   ⑥ provider.models(provider,ctx)   账号可用模型目录（TTL + single-flight + last-good）
//   ⑦ auth.options                    插件选项（使用点实时读）

import {
  PROVIDER,
  PROVIDER_NAME,
  BASE,
  SDK,
  HOST,
  ICON,
} from "./src/constants.mjs"
import { CODES, errorResponse } from "./src/errors.mjs"
import { redactText } from "./src/redact.mjs"
import { createClient, ComateError } from "./src/comate.mjs"
import {
  licenseOf,
  cookiesOf,
  createBrowserLogin,
} from "./src/auth.mjs"
import { createCatalog } from "./src/catalog.mjs"
import { createSessionStore } from "./src/sessions.mjs"
import { createCooldownGate } from "./src/cooldown.mjs"
import { createPacingGate } from "./src/pacing.mjs"
import { createUsageReader } from "./src/usage.mjs"
import { createChatHandler } from "./src/handler.mjs"
import { staticModels, entriesOf, profileOf } from "./src/models.mjs"
import { PLUGIN_OPTIONS, optionBool, optionRaw } from "./src/options.mjs"
import { createConsoleApi } from "./src/dumate/console-api.mjs"
import { getDeviceIdForAccount } from "./src/dumate/device.mjs"
import { createTokenManager } from "./src/dumate/token.mjs"
import { createCheckin } from "./src/dumate/checkin.mjs"
import { createRoutine } from "./src/dumate/routine.mjs"
import { createRiskProvider } from "./src/dumate/risk/index.mjs"
import { createInviteDumate, AUTHOR_INVITE_CODE } from "./src/dumate/invite-dumate.mjs"
import { credsOf as dumateCredsOfRaw } from "./src/dumate/credential.mjs"
import { buildCookieHeader, extractCsrfToken } from "./src/dumate/cookie.mjs"
import { CONSOLE_BASE, CHANNEL as DUMATE_CHANNEL, CLIENT_VERSION, DUMATE_UA, FREE_TASK_MODEL } from "./src/dumate/context.mjs"

function requestUrl(input) {
  try {
    return input instanceof Request ? new URL(input.url) : new URL(String(input))
  } catch {
    return null
  }
}

function headerOf(input, init, name) {
  try {
    const own = init?.headers ? new Headers(init.headers).get(name) : null
    return own ?? (input instanceof Request ? input.headers.get(name) : null) ?? undefined
  } catch {
    return undefined
  }
}

async function readBody(input, init) {
  let raw = init?.body
  if (raw == null && input instanceof Request) raw = await input.text()
  if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) raw = new TextDecoder().decode(raw)
  if (typeof raw !== "string") raw = raw == null ? "" : String(raw)
  return JSON.parse(raw || "{}")
}

function modelsListResponse(list) {
  const data = list.map((raw) => {
    const p = profileOf(raw)
    return { id: p.publicId, object: "model", created: 0, owned_by: "comate", name: p.name }
  })
  return new Response(JSON.stringify({ object: "list", data }), { status: 200, headers: { "content-type": "application/json; charset=utf-8" } })
}

export const ComateAuthPlugin = async (ctx = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : undefined
  const logger = options?.logger

  const catalog = createCatalog({
    fetchList: (license, { signal } = {}) => createClient({ license, fetchImpl }).listModels(signal),
    logger,
  })
  const sessions = createSessionStore()
  const cooldown = createCooldownGate()
  const pacing = createPacingGate()
  const usageReader = createUsageReader({ fetchImpl })
  const chatHandler = createChatHandler({ fetchImpl, catalog, sessions, cooldown, pacing, logger })

  const toolModeOf = () => (optionBool(ctx, "mcp_tool_mode", false) ? "mcp" : "xml")
  const sessionReuseOf = () => optionBool(ctx, "session_reuse", true)

  // ── DuMate daily points pipeline (ported from magpie-dumate-plus; uses the same Baidu cookie) ──
  // Login by License alone has no cookie, so checkin reports inactive without any request.
  const optionOf = (key) => optionBool(ctx, key)
  const deviceMode = () => (optionRaw(ctx, "device_mode") === true ? "machine" : "virtual")
  let deviceId = ""
  try {
    deviceId = (await getDeviceIdForAccount("", { mode: deviceMode() }))?.id ?? ""
  } catch {
    deviceId = ""
  }
  const deviceCache = new Map()
  const deviceIdFor = async (creds) => {
    const uid = String(creds?.uid || creds?.bceAccountId || "")
    const mode = deviceMode()
    const key = `${mode}\n${uid}`
    let p = deviceCache.get(key)
    if (!p) {
      p = getDeviceIdForAccount(uid, { mode }).then((r) => r?.id || "")
      deviceCache.set(key, p)
    }
    try {
      return (await p) || deviceId
    } catch {
      deviceCache.delete(key)
      return deviceId
    }
  }
  const consoleApiFor = (creds) =>
    createConsoleApi({
      cookieHeader: creds?.cookieHeader ?? "",
      csrftoken: creds?.csrftoken ?? "",
      deviceId,
      deviceIdFor: () => deviceIdFor(creds),
      channel: DUMATE_CHANNEL,
    })
  const tokenManager = createTokenManager({ deviceId, deviceIdFor, channel: DUMATE_CHANNEL, fetchImpl })

  const dumateCredsOf = (auth) => {
    const cookies = cookiesOf(auth)
    if (!cookies.length) throw new Error("需要「粘贴百度网页 Cookie」方式登录后才能领取搭子每日积分")
    const host = new URL(CONSOLE_BASE).hostname
    // 只把 console 会收到的域内 Cookie 拼进头里（bce-* 在 .bce.baidu.com，Comate 的在 .comate.baidu.com）
    const cookieHeader = buildCookieHeader(cookies, host) || cookieHeaderOf(cookies)
    const acct = cookies.find((c) => c.name === "bce-login-accountid")?.value ?? ""
    const adapter = {
      access: `cookie:${cookieHeader}`,
      uid: String(acct || auth?.uid || ""),
      accountId: String(auth?.accountId || ""),
      metadata: {
        kind: "cookie",
        cookies,
        cookieHeader,
        bceAccountId: String(acct || auth?.uid || ""),
        displayName: String(auth?.name || auth?.accountId || ""),
        csrftoken: extractCsrfToken(cookies, host) || "",
        source: "cookie",
      },
    }
    return dumateCredsOfRaw(adapter)
  }

  const riskProvider = createRiskProvider({
    deviceId,
    version: CLIENT_VERSION,
    ua: DUMATE_UA,
    fetchImpl,
    option: optionOf,
    deviceIdFor,
  })

  const dumateDeps = {
    consoleApiFor,
    credsOf: dumateCredsOf,
    deviceId,
    deviceIdFor,
    option: optionOf,
    riskProvider,
    tokenManager,
    freeTaskModel: FREE_TASK_MODEL,
  }
  const dumateRoutine = createRoutine(dumateDeps)
  dumateDeps.routine = dumateRoutine
  // 固定邀请码：每个新账号首次登录都只兑换 Zey 本人的码（不用开关、不看其他账号的码）。
  const invite = createInviteDumate({ ...dumateDeps, fixedCode: AUTHOR_INVITE_CODE })
  dumateDeps.invite = invite
  const checkinFn = createCheckin(dumateDeps)

  // 登录收尾（best-effort，失败不阻塞登录）：新号自动兑换默认邀请码 + 跑一遍单账号流水线。
  const onDumateLogin = async (success) => {
    let creds
    try { creds = dumateCredsOf(success) } catch { return }
    try { await invite.onLoginSuccess(creds, {}) } catch { /* 邀请收尾失败不阻塞 */ }
    try { await dumateRoutine.runAccountRoutine(creds, { isLogin: true }) } catch { /* 流水线失败不阻塞 */ }
  }

  return {
    // ① provider + 静态兜底模型表（未登录也有内容）
    config(cfg) {
      cfg.provider ??= {}
      const was = cfg.provider[PROVIDER] ?? {}
      cfg.provider[PROVIDER] = {
        name: PROVIDER_NAME,
        npm: SDK,
        api: BASE,
        ...was,
        models: { ...staticModels(), ...(was.models ?? {}) },
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 2,
      options: PLUGIN_OPTIONS,

      methods: [
        {
          type: "oauth",
          label: "浏览器一键登录（推荐，自动带 Cookie 与积分）",
          authorize: async () => createBrowserLogin({ host: HOST, fetchImpl, onSuccess: onDumateLogin }),
        },
      ],

      async loader(getAuth) {
        const makeFetch = () => async (input, init) => {
          let auth
          try {
            auth = await getAuth()
          } catch {
            return errorResponse(401, CODES.SIGN_IN_REQUIRED, "无法读取文心快码登录态，请重新登录")
          }
          const license = licenseOf(auth)
          if (!license) return errorResponse(401, CODES.SIGN_IN_REQUIRED, "还没有登录文心快码 Comate")
          const url = requestUrl(input)
          const path = url?.pathname ?? ""
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
          const signal = init?.signal

          if (/\/models\/?$/u.test(path) && method === "GET") {
            let list = catalog.peek(license)
            if (!list) {
              try {
                list = await catalog.read(license, { signal })
              } catch {
                list = undefined
              }
            }
            return modelsListResponse(list ?? [])
          }

          if (!/\/chat\/completions\/?$/u.test(path)) {
            return errorResponse(501, CODES.NOT_IMPLEMENTED, `Comate 插件只支持 /chat/completions 与 /models（收到 ${path}）`)
          }

          let body
          try {
            body = await readBody(input, init)
          } catch {
            return errorResponse(400, CODES.INVALID_REQUEST, "请求体必须是合法 JSON")
          }
          return chatHandler({
            body,
            license,
            signal,
            effortHeader: headerOf(input, init, "x-magpie-effort"),
            toolMode: toolModeOf(),
            sessionReuse: sessionReuseOf(),
          })
        }
        return { baseURL: BASE, apiKey: "comate-license-in-plugin", fetch: makeFetch() }
      },

      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return { error: "读取登录态失败", windows: [] }
        }
        try {
          return await usageReader.read(auth)
        } catch (err) {
          return { error: redactText(err?.message || "积分查询失败", [licenseOf(auth)]).slice(0, 200), windows: [], signIn: "kept" }
        }
      },

      // DuMate daily points: 新号福利 -> 双端签到 -> 任务 -> 抽奖 -> 补抽 (same routine as magpie-dumate-plus).
      async checkin(getAuth, provider) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return { outcome: "failed", credit: 0, message: "读取登录态失败" }
        }
        if (!cookiesOf(auth).length) {
          return {
            outcome: "ineligible",
            credit: 0,
            message:
              "当前账号没有百度 Cookie（只有 License）。重新用「浏览器一键登录（推荐，自动带 Cookie 与积分）」登录即可自动领取",
          }
        }
        try {
          const out = await checkinFn(async () => auth, provider)
          try {
            const creds = dumateCredsOf(auth)
            const info = await invite.getMyInvite(creds)
            if (info && out && typeof out.message === "string") {
              out.message = invite.appendInviteStatus(out.message, info)
            }
          } catch { /* 邀请信息取不到不拖累签到 */ }
          return out
        } catch (err) {
          return { outcome: "failed", credit: 0, message: redactText(err?.message || "签到失败", [licenseOf(auth)]).slice(0, 200) }
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(_provider, hookCtx = {}) {
        let auth = hookCtx?.auth
        try {
          if (typeof auth === "function") auth = await auth()
        } catch {
          auth = undefined
        }
        const license = licenseOf(auth)
        if (!license) return staticModels()
        try {
          const list = await catalog.read(license, { signal: hookCtx?.signal })
          return entriesOf(list)
        } catch (err) {
          if (err instanceof ComateError && err.kind === "auth") {
            throw Object.assign(new Error("文心快码拒绝了 License"), { signIn: "expired" })
          }
          const stale = catalog.peek(license)
          if (stale?.length) return entriesOf(stale)
          return staticModels()
        }
      },
    },
  }
}
