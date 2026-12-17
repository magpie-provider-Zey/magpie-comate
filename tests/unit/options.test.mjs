import test from "node:test"
import assert from "node:assert/strict"

import { OPTION_DEFAULTS, PLUGIN_OPTIONS, optionBool, optionRaw } from "../../src/options.mjs"

test("OPTION_DEFAULTS 默认值：session_reuse true、mcp_tool_mode false 等", () => {
  assert.deepEqual(OPTION_DEFAULTS, {
    session_reuse: true,
    mcp_tool_mode: false,
    auto_tasks: true,
    auto_draw: true,
    risk_beacon: true,
    device_mode: false,
  })
  const keys = PLUGIN_OPTIONS.map((option) => option.key)
  assert.deepEqual(keys, [
    "session_reuse",
    "mcp_tool_mode",
    "auto_tasks",
    "auto_draw",
    "risk_beacon",
    "device_mode",
  ])
  for (const option of PLUGIN_OPTIONS) {
    assert.equal(option.type, "boolean")
    assert.equal(option.default, OPTION_DEFAULTS[option.key])
    assert.ok(option.label.trim().length > 0)
    assert.ok(option.description.trim().length > 0)
  }
})

test("optionBool 实时读 host magpie.option，缺失/非布尔时回退默认值", () => {
  const host = (value) => ({
    magpie: { option: (provider, key) => (provider === "comate" && key === "session_reuse" ? value : undefined) },
  })
  assert.equal(optionBool(host(false), "session_reuse"), false)
  assert.equal(optionBool(host(true), "session_reuse"), true)
  assert.equal(optionBool(host("yes"), "session_reuse"), true)
  assert.equal(optionBool(host(undefined), "session_reuse"), true)
  assert.equal(optionBool(host(undefined), "mcp_tool_mode"), false)
  assert.equal(optionBool(host(undefined), "auto_tasks"), true)
  assert.equal(optionBool(host(undefined), "auto_draw"), true)
  assert.equal(optionBool(host(undefined), "device_mode"), false)
  assert.equal(optionBool({}, "mcp_tool_mode"), false)
  assert.equal(optionBool(undefined, "session_reuse"), true)
  assert.equal(
    optionBool(
      {
        magpie: {
          option: () => {
            throw new Error("boom")
          },
        },
      },
      "session_reuse",
    ),
    true,
  )

  // 使用点实时读：开关变化立即生效
  let flag = false
  const liveCtx = { magpie: { option: () => flag } }
  assert.equal(optionBool(liveCtx, "session_reuse"), false)
  flag = true
  assert.equal(optionBool(liveCtx, "session_reuse"), true)
})

test("optionRaw 返回原值，缺失或抛错时 undefined", () => {
  assert.equal(optionRaw({ magpie: { option: () => "machine" } }, "device_mode"), "machine")
  assert.equal(optionRaw({}, "device_mode"), undefined)
  assert.equal(
    optionRaw(
      {
        magpie: {
          option: () => {
            throw new Error("boom")
          },
        },
      },
      "device_mode",
    ),
    undefined,
  )
})
