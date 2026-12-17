// Plugin option declarations and live reads (options must be read at the point of use:
// magpie pulls the model list again after a toggle and does not re-run the factory).

import { PROVIDER } from "./constants.mjs"

export const OPTION_DEFAULTS = Object.freeze({
  session_reuse: true, // reuse one Comate conversation across turns
  mcp_tool_mode: false, // expose client tools as a virtual MCP server
  auto_tasks: true, // DuMate daily zero-cost tasks + draws (same defaults as magpie-dumate-plus)
  auto_draw: true, // DuMate daily free draws
  risk_beacon: true, // official DuMate risk heartbeat while the daily pipeline runs
  device_mode: false, // false = per-account virtual device (default), true = machine
})

export const PLUGIN_OPTIONS = Object.freeze([
  {
    key: "session_reuse",
    type: "boolean",
    label: "多轮会话复用",
    description: "同一对话的后续轮次复用 Comate 会话，只发送新增消息与工具结果，省上游上下文。",
    default: true,
  },
  {
    key: "mcp_tool_mode",
    type: "boolean",
    label: "MCP 工具桥接（实验）",
    description: "开启后把客户端工具暴露为一个虚拟 MCP 服务器（默认关闭，使用 XML 文本约定）。",
    default: false,
  },
  {
    key: "auto_tasks",
    type: "boolean",
    label: "自动任务",
    description: "领搭子每日积分时顺手完成零成本任务并领奖（不消耗积分）。",
    default: true,
  },
  {
    key: "auto_draw",
    type: "boolean",
    label: "自动抽奖",
    description: "领搭子每日积分时顺手抽掉当日可用的免费抽奖次数。",
    default: true,
  },
  {
    key: "risk_beacon",
    type: "boolean",
    label: "风控心跳",
    description: "按官方客户端节奏发送 banti/sofire 风控心跳，保持设备指纹活跃。",
    default: true,
  },
  {
    key: "device_mode",
    type: "boolean",
    label: "与本机同设备",
    description: "关闭（默认）：每账号独立虚拟设备指纹；开启：machine 模式，与本机官方客户端同设备。",
    default: false,
  },
])

/** Read one boolean option live; undefined → declared default. */
export function optionBool(ctx, key, fallback = OPTION_DEFAULTS[key]) {
  try {
    const value = ctx?.magpie?.option?.(PROVIDER, key)
    if (typeof value === "boolean") return value
  } catch {
    // ignore a host without magpie.option
  }
  return fallback === true
}

/** Read a string option live (plain value), else undefined. */
export function optionRaw(ctx, key) {
  try {
    return ctx?.magpie?.option?.(PROVIDER, key)
  } catch {
    return undefined
  }
}
