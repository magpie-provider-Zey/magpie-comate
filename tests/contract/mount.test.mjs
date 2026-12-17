import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import * as pluginModule from "../../index.mjs"
import { PLUGIN_OPTIONS } from "../../src/options.mjs"
import { LICENSE } from "../helpers.mjs"

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))

function makePlugin() {
  const fetchCalls = []
  const fetchImpl = async (...args) => {
    fetchCalls.push(args)
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  const ctx = { magpie: { option: () => undefined } }
  return {
    fetchCalls,
    pluginPromise: pluginModule.ComateAuthPlugin(ctx, { fetch: fetchImpl }),
  }
}

test("index.mjs 导出恰好 1 个函数 ComateAuthPlugin", () => {
  const exportedFunctions = Object.entries(pluginModule).filter(([, value]) => typeof value === "function")
  assert.deepEqual(exportedFunctions.map(([name]) => name), ["ComateAuthPlugin"])
})

test("挂载返回 config/auth/provider；config 后 cfg.provider.comate.models 非空", async () => {
  const { pluginPromise, fetchCalls } = makePlugin()
  const plugin = await pluginPromise
  assert.equal(typeof plugin.config, "function")
  assert.equal(typeof plugin.auth, "object")
  assert.equal(typeof plugin.provider, "object")

  const cfg = {}
  await plugin.config(cfg)
  const provider = cfg.provider?.comate
  assert.ok(provider)
  assert.equal(provider.name, "文心快码 Comate")
  assert.equal(provider.npm, "@ai-sdk/openai-compatible")
  assert.equal(provider.api, "https://comate.baidu.com/magpie-comate/v1")
  assert.ok(provider.models && typeof provider.models === "object")
  assert.equal(Object.keys(provider.models).length, 16)
  assert.ok("deepseek-v4.1-flash-1214" in provider.models)
  assert.equal(fetchCalls.length, 0)

  const custom = { provider: { comate: { name: "自定义" } } }
  await plugin.config(custom)
  assert.equal(custom.provider.comate.name, "自定义")
  assert.ok(Object.keys(custom.provider.comate.models).length >= 16)
  assert.equal(fetchCalls.length, 0)
})

test("auth.provider === comate；只保留 1 个浏览器一键登录；不访问网络", async () => {
  const { pluginPromise, fetchCalls } = makePlugin()
  const plugin = await pluginPromise
  assert.equal(plugin.auth.provider, "comate")
  assert.equal(plugin.auth.maxConcurrency, 2)
  assert.ok(Array.isArray(plugin.auth.methods))
  assert.equal(plugin.auth.methods.length, 1)
  assert.match(plugin.auth.methods[0].label, /浏览器一键登录/u)

  const browserFlow = await plugin.auth.methods[0].authorize()
  assert.ok(browserFlow && typeof browserFlow === "object")
  assert.equal(typeof browserFlow.url, "string")
  const burl = new URL(browserFlow.url)
  assert.equal(burl.origin, "https://login.bce.baidu.com")
  assert.equal(burl.searchParams.get("redirect"), "https://comate.baidu.com/zh/user")
  assert.equal(burl.searchParams.get("from"), null)
  assert.equal(browserFlow.opened, true)
  assert.equal(typeof browserFlow.callback, "function")
  assert.equal(fetchCalls.length, 0)
})

test("loader 无 auth → 401 sign_in_required；未知路径 → 501 not_implemented", async () => {
  const { pluginPromise, fetchCalls } = makePlugin()
  const plugin = await pluginPromise
  const loader = await plugin.auth.loader(async () => ({}))
  assert.equal(loader.baseURL, "https://comate.baidu.com/magpie-comate/v1")
  assert.equal(typeof loader.fetch, "function")

  const chatUrl = `${loader.baseURL}/chat/completions`
  const r401 = await loader.fetch(chatUrl, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(r401.status, 401)
  const b401 = await r401.json()
  assert.equal(b401.error.code, "sign_in_required")
  assert.equal(b401.error.status, 401)
  assert.ok(b401.error.hint.length > 0)

  const loaderThrow = await plugin.auth.loader(async () => {
    throw new Error("no auth")
  })
  const rThrow = await loaderThrow.fetch(chatUrl, { method: "POST", body: "{}" })
  assert.equal(rThrow.status, 401)
  assert.equal((await rThrow.json()).error.code, "sign_in_required")

  const authed = await plugin.auth.loader(async () => ({ access: LICENSE }))
  const r501 = await authed.fetch(`${authed.baseURL}/embeddings`, { method: "POST", body: "{}" })
  assert.equal(r501.status, 501)
  const b501 = await r501.json()
  assert.equal(b501.error.code, "not_implemented")
  assert.equal(b501.error.status, 501)
  assert.ok(b501.error.hint.length > 0)
  assert.equal(fetchCalls.length, 0)
})

test("auth.options 与 package.json magpie.providers.comate.options 一一对应", async () => {
  const { pluginPromise } = makePlugin()
  const plugin = await pluginPromise
  const declared = pkg.magpie.providers.comate.options
  assert.ok(Array.isArray(declared) && declared.length > 0)
  assert.deepEqual(
    plugin.auth.options.map((option) => option.key),
    declared.map((option) => option.key),
  )
  assert.deepEqual(
    plugin.auth.options.map((option) => option.key),
    PLUGIN_OPTIONS.map((option) => option.key),
  )
  for (const option of declared) {
    const local = plugin.auth.options.find((item) => item.key === option.key)
    assert.ok(local, option.key)
    assert.equal(local.label, option.label)
    assert.equal(local.description, option.description)
    assert.equal(local.default, option.default)
  }
})

test("provider.models 无 auth 返回静态表，不访问网络", async () => {
  const { pluginPromise, fetchCalls } = makePlugin()
  const plugin = await pluginPromise
  const models = await plugin.provider.models(undefined, {})
  assert.equal(Object.keys(models).length, 16)
  assert.ok("deepseek-v4.1-flash-1214" in models)
  assert.ok("glm-5.4" in models)

  const viaFn = await plugin.provider.models(undefined, { auth: async () => undefined })
  assert.deepEqual(Object.keys(viaFn), Object.keys(models))
  const viaEmpty = await plugin.provider.models(undefined, { auth: async () => ({}) })
  assert.equal(Object.keys(viaEmpty).length, 16)
  assert.equal(fetchCalls.length, 0)
})
