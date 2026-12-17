// Fixed literals for the Comate (文心快码) provider: host, client identity, timeouts, TTLs.
// All protocol strings live here so docs/protocol.md and tests can point at one source.

export const PROVIDER = "comate"
export const PROVIDER_NAME = "文心快码 Comate"

export const HOST = "https://comate.baidu.com"
// Requests never reach this address: the loader fetch intercepts them.
export const BASE = "https://comate.baidu.com/magpie-comate/v1"
export const SDK = "@ai-sdk/openai-compatible"

export const LICENSE_PAGE = `${HOST}/zh/user`
export const LOGIN_PAGE = `${HOST}/zh/login?track=COMATE_CLI`

// Official Comate Zulu CLI identity (from @comate/comatecli 2.0.0 / @comate/zulu 1.7.x).
export const CLIENT = Object.freeze({
  ide: "zulucli",
  ideVersion: "1.7.16",
  pluginVersion: "4.13.0",
  agentId: "1",
  agentName: "Zulu",
  agentVersion: 12,
})

// Outbound User-Agent. The Comate web/CLI endpoints accept a browser UA; we never send
// `magpie/...` or a bare runtime UA upstream.
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

// Timeouts (ms). Streaming uses first-byte + idle instead of one wall-clock deadline.
export const REQUEST_TIMEOUT_MS = 30_000
export const STREAM_FIRST_TIMEOUT_MS = 60_000
export const STREAM_IDLE_TIMEOUT_MS = 300_000
export const NONSTREAM_TOTAL_TIMEOUT_MS = 600_000
export const LOGIN_POLL_TIMEOUT_MS = 180_000
export const LOGIN_POLL_INTERVAL_MS = 2_000

// Cache TTLs (ms).
export const CATALOG_TTL_MS = 10 * 60_000
export const CATALOG_LAST_GOOD_MS = 60 * 60_000
export const CATALOG_MAX_ENTRIES = 8
export const USAGE_TTL_MS = 60_000
export const USAGE_FAIL_TTL_MS = 5_000
export const MODEL_INFO_TTL_MS = 10 * 60_000

// Pacing defaults: conservative per-account + global concurrency, small start spacing.
export const PACING = Object.freeze({
  perAccount: 2,
  global: 4,
  minIntervalMs: 500,
  jitterPct: 30,
})

// Cooldowns (ms).
export const COOLDOWN_MIN_MS = 1_000
export const COOLDOWN_MAX_MS = 30 * 60_000
export const COOLDOWN_429_DEFAULT_MS = 60_000
export const COOLDOWN_402_MS = 30 * 60_000
export const COOLDOWN_403_BASE_MS = 30_000
export const COOLDOWN_403_MAX_MS = 10 * 60_000

// A 1M+ context is advertised as exactly 1,000,000 so the UI renders "1M", not "1.0M".
export const CONTEXT_NORMALIZED_LIMIT = 1_000_000
export const TAG_MAX_LENGTH = 16

// Icon (simple flat mark; README uses the same local asset via assets/icon.svg).
export const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' +
  '<rect width="128" height="128" rx="28" fill="#1f6fff"/>' +
  '<path d="M42 44h44M42 64h32M42 84h44" stroke="#fff" stroke-width="10" stroke-linecap="round"/>' +
  '<circle cx="98" cy="84" r="10" fill="#67e8f9"/>' +
  "</svg>"

export const ICON = `data:image/svg+xml;base64,${Buffer.from(ICON_SVG).toString("base64")}`

// Plugin option keys (declared in package.json magpie.providers.comate.options).
export const OPTION_SESSION_REUSE = "session_reuse"
export const OPTION_MCP_TOOL_MODE = "mcp_tool_mode"
