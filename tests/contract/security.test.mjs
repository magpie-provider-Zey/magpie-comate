import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { OPTION_DEFAULTS, PLUGIN_OPTIONS, optionBool } from "../../src/options.mjs"

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))

test("安全默认：mcp_tool_mode 默认 false", () => {
  assert.equal(OPTION_DEFAULTS.mcp_tool_mode, false)
  const declared = pkg.magpie.providers.comate.options.find((option) => option.key === "mcp_tool_mode")
  assert.ok(declared)
  assert.equal(declared.default, false)
  assert.equal(PLUGIN_OPTIONS.find((option) => option.key === "mcp_tool_mode").default, false)
  assert.equal(optionBool({ magpie: { option: () => undefined } }, "mcp_tool_mode"), false)
})

test("options 全默认清单与 package.json 一致", () => {
  const declared = pkg.magpie.providers.comate.options
  assert.deepEqual(
    declared.map((option) => option.key),
    Object.keys(OPTION_DEFAULTS),
  )
  assert.deepEqual(
    PLUGIN_OPTIONS.map((option) => option.key),
    declared.map((option) => option.key),
  )
  assert.deepEqual(OPTION_DEFAULTS, {
    session_reuse: true,
    mcp_tool_mode: false,
    auto_tasks: true,
    auto_draw: true,
    risk_beacon: true,
    device_mode: false,
  })
  for (const option of declared) {
    assert.equal(OPTION_DEFAULTS[option.key], option.default, option.key)
    const local = PLUGIN_OPTIONS.find((item) => item.key === option.key)
    assert.equal(local.default, option.default)
    assert.equal(local.label, option.label)
    assert.equal(local.description, option.description)
  }
})

test("没有自动签到/验证码代解之类开关；只有 auto_tasks/auto_draw 默认 true", () => {
  const keys = pkg.magpie.providers.comate.options.map((option) => option.key).sort()
  assert.deepEqual(keys, [
    "auto_draw",
    "auto_tasks",
    "device_mode",
    "mcp_tool_mode",
    "risk_beacon",
    "session_reuse",
  ])
  for (const key of keys) assert.doesNotMatch(key, /captcha|verify|ocr|solver|slider|checkin|sign/i)

  const text = JSON.stringify(pkg.magpie.providers.comate.options) + JSON.stringify(PLUGIN_OPTIONS)
  assert.doesNotMatch(text, /验证码代解|自动打码|captcha/i)

  const byKey = Object.fromEntries(pkg.magpie.providers.comate.options.map((option) => [option.key, option]))
  assert.equal(byKey.auto_tasks.default, true)
  assert.equal(byKey.auto_draw.default, true)
  assert.equal(byKey.session_reuse.default, true)
  assert.equal(byKey.risk_beacon.default, true)
  assert.equal(byKey.device_mode.default, false)
  // 邀请码固定为作者本人的码，不做成开关
  assert.equal(byKey.invite_mode, undefined)
  assert.equal(byKey.cross_invite, undefined)
})
