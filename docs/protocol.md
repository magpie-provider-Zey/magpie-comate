# 文心快码 Comate 协议事实

来源：社区协议笔记 [httpdone/magpie-comate](https://github.com/httpdone/magpie-comate) 的 `PROTOCOL.md`
（MIT，对公开分发客户端的观察）、[DaBinBinah/baidu-comate-bridge](https://github.com/DaBinBinah/baidu-comate-bridge)
的 `comate-auth.mjs`（MIT）、以及 2026-12-18 本插件账号调用 `/api/v2/api/models/available` 得到的
**16 个模型**目录快照（18 条上游目录行，2 条 DeepSeek 重复行按指纹合并）。所有字面量与 TTL 的唯一来源是 `src/constants.mjs`、`src/models.mjs` 与
`src/comate.mjs`；本文只做说明。

## 1 服务与客户端身份

- 上游主机：`https://comate.baidu.com`（`HOST`）。
- 插件虚拟 base：`https://comate.baidu.com/magpie-comate/v1`（`BASE`）；请求不会真正到达该地址，
  由 `auth.loader` 返回的 `fetch` 拦截 `/models` 与 `/chat/completions`。
- SDK：`@ai-sdk/openai-compatible`。
- provider id：`comate`；显示名 `文心快码 Comate`。
- 官方 Zulu CLI 身份（`src/constants.mjs` 的 `CLIENT`，来自 `@comate/comatecli` 2.0.0 / `@comate/zulu` 1.7.x）：

```
ide = "zulucli"
ideVersion = "1.7.16"
pluginVersion = "4.13.0"
agentId = "1"
agentName = "Zulu"
agentVersion = 12
```

`CLIENT.pluginVersion = 4.13.0` 同时用于请求头 `plugin-version: zulucli-4.13.0`、模型列表查询参数
`zuluVersion=4.13.0`、每次 `execute` 的 `uploadBaseInfo.extVersion` / `pluginVersion`。

出站 `User-Agent` 固定为桌面 Chrome UA（`Chrome/131.0.0.0`），不发 `magpie/...` 或运行时默认 UA。

## 2 鉴权

- SaaS 下 **License 就是凭据**：没有 token 交换、没有签名、没有 refresh 端点。
- 运行时请求头（`userHeaders(license)`）：

| 头 | 值 |
|---|---|
| `login-name` | `encodeURIComponent(license)` |
| `Uuap-login-name` | `encodeURIComponent(license)` |
| `X-Source` | `COMATE` |
| `Content-Type` | `application/json` |
| `plugin-version` | `zulucli-4.13.0`（`${CLIENT.ide}-${CLIENT.pluginVersion}`） |
| `x-skip-fcnap` | `yes` |
| `Accept-Language` | `zh-CN,zh` |
| `User-Agent` | 桌面 Chrome UA（见 `src/constants.mjs`） |
| `X-Trace-Id` | 每次请求一个新 UUID（`traceId()`） |

- 请求体里的客户端信息（`clientInfo(license)`）：
  `{ username: license, ide: "zulucli", ideVersion: "1.7.16", pluginVersion: "4.13.0" }`。
- 登录成功对象（`successOf`）：`access = key = license`，`refresh: ""`，`expires: 0`，
  `uid = "comate-" + sha256("comate-license:" + license).slice(0,16)`，`accountId` / `name` 只取显示名
  或 `"Comate"`，绝不写 License；`metadata.kind` 为 `cookie` 或 `license`，Cookie 登录另存
  `metadata.cookies` 与 `metadata.cookieHeader`。

## 3 端点

| 端点 | 方法 | 凭据 | 用途 |
|---|---|---|---|
| `/api/key/valid/{encodeURIComponent(license)}` | GET | license 路径参数 + 请求头 | License 校验 |
| `/api/user` | GET | 百度 Cookie 头 | Cookie → `{ license, displayName, username }` |
| `/api/v2/api/models/available` | GET | query `key=<license>` + 请求头 | 账号可用模型目录 |
| `/api/aidevops/autocomate/rest/autowork/v2/conversation` | POST | 请求头 + `clientInfo` body | 新建会话 → `data.id` |
| `/api/aidevops/autocomate/rest/autowork/v2/task` | POST | 请求头 + 任务 body | 新建任务 → `data.taskId` |
| `/api/aidevops/autocomate/rest/autowork/v2/execute` | POST（SSE） | 请求头 + execute body | 执行一轮（流式事件） |
| `/api/aidevops/autocomate/rest/autowork/v1/file/upload` | POST | 请求头 + JSON body | 上传图片 → `{ id, url }` |
| `/api/user/agent/balance` | GET | 百度 Cookie 头 | 积分卡片（四桶） |

### 3.1 License 校验

`GET /api/key/valid/{encodeURIComponent(license)}`：

- 有效：`{ "status": "OK", "data": true }` → `validate()` 返回 `true`。
- 无效：HTTP 200 + `{ "status": "FORBIDDEN", "data": false }` → `validate()` 返回 `false`
  （不抛错；粘贴 License / Cookie 登录据此提示无效）。
- 同时接受 `data` 布尔值或 `status` 判断；网络错误按 `upstream_unavailable` 抛出。

无效 License 调 autowork 接口会得到 HTTP 200 + `{ code: 401, message: "当前License信息无效…" }`，
由 `unwrapEnvelope` 按 `upstreamCode=401` 分类为 401 `session_expired`。

### 3.2 模型列表

`GET /api/v2/api/models/available?key=<license>&type=ZULU&repoName=&loopVersion=v2&zuluVersion=4.13.0&source=plugin`

- 响应 `{ status, data }`；`data` 可以是数组或 `{ models: [...] }`。
- `status === "FORBIDDEN"` → 抛 401 `session_expired`（`kind: "auth"`）。
- 数字 `code` 非 200/0 → `classifyUpstream` 分类后抛出。
- 每个原始条目使用的字段：
  - `modelId`（**带部署后缀**，如 `glm-5.3_<hash>`；唯一发送给上游的模型键）
  - `displayName`（显示名，公开 id 的来源）
  - `maxContextWindow`（单位 **K tokens**，乘法 `× 1000`）
  - `ratio`（倍率字符串，如 `"0.3x"`；`num()` 解析为数字写 `rate`）
  - `supportImage`（布尔 → `attachment`、`modalities.input` 含 `image`）
  - `supportThinking`（布尔 → `reasoning`）
  - `thinkingConfig.switchable`（布尔 → 是否发送 `thinkingEnabled`、是否提供 `none` 档）
  - `effortConfig.levels[].value` / `effortConfig.defaultLevel`（思考档）
  - `requestType === "COMATE_DEFAULT_MODE"`（服务端路由的 `auto`，`isUsable` 过滤掉）
  - 可选 `tag`（与上下文 K tag 合并，总长 ≤16 个 UTF-16 单元，按码点截断不拆代理对）
  - 健康 / 启用字段：`enabled === false`、`disabled === true`、`available === false`、
    `health ∈ {UNAVAILABLE, DISABLED, OFFLINE, DEPRECATED, BANNED}` 均判不可用；
    `filterUsable` 只有过滤后为空时才回退原始列表。
- 模型条目的其他字段：`status: "active"`、`tool_call: true`、`toolcall: true`、
  `capabilities.temperature: false`、`toolcall: true`、`cost` 全 0。
- **不写 `limit.output`**：上游未声明输出上限；不发送 `max_tokens` / `temperature` / `top_p`
  （上游 `execute` 没有这些字段）。
- 上下文字段规则：
  - `maxContextWindow × 1000 >= 1,000,000` → `limit.context = 1,000,000`（前端显示 `1M`），
    **不写上下文 tag**；
  - `< 1,000,000` → `limit.context` 保留真实值，并生成 `Math.round(context / 1000) + "K"` 的 tag
    （如 `200K`、`256K`、`512K`），与上游已有 `tag` 合并为 `K值 · 原tag` 且总长 ≤16；超长按码点截断补 `…`。
- 思考档：
  - `supportThinking === true` 且非 `auto` 才 `reasoning: true`；
  - `effortsOf` = 有 `effortConfig.levels` 时取 levels，否则仅在 `switchable === true` 时给 `["high"]`，
    再按 `switchable` 决定是否前置 `"none"`；有 effort 才生成 `variants`；
  - 请求的档位来自 `X-Magpie-Effort` 头、`reasoning_effort`、`reasoning.effort` 或 Anthropic 风格
    `thinking`（`budget_tokens` 映射：≤0 `none`、≤1024 `low`、≤8192 `medium`、≤24576 `high`、更大 `max`；
    `minimal` → `low+off`，`xhigh` → `max`，`auto`/`default` 视为未指定）；
  - `resolveThinking`：`thinkingEnabled` 只在 `switchable` 时发送（未指定则 `true`）；`effort` 只在
    `effortConfig.levels` 非空时发送，请求档位按 `low < medium < high < max` 向下就近截断，否则用 `defaultLevel`；
    `auto` 或 `supportThinking` 为假的模型两者都不发。
- 目录缓存（`src/catalog.mjs`）：账号键是 `sha256("comate:" + license)` 前 24 位十六进制；
  `TTL = 10 分钟`，`last-good = 60 分钟`，最多 8 个账号；请求 single-flight；失败不缓存；
  过期条目先返回旧表并在后台单飞刷新（stale-while-revalidate）；刷新失败且在 last-good 窗口内继续用旧表；
  超过窗口抛错。`config` / `provider.models` / `/models` 共用同一实例；未登录或读取失败回退
  `STATIC_MODELS_RAW` 的 18 条（公开 16 个）。

### 3.3 官网设备授权（三步）

`createDeviceLogin` 与 `@comate/zulu` 使用同一组端点：

1. 生成随机 UUID `clientId`，打开
   `https://comate.baidu.com/zh/login?track=COMATE_CLI&clientId=<uuid>&device=Magpie%20Comate%20(Windows|macOS|Linux)`。
2. 每 `LOGIN_POLL_INTERVAL_MS = 2_000` 毫秒轮询
   `GET /api/client/generate/token?clientId=<uuid>`（`Accept: application/json`，`redirect: "error"`）；
   只接受 HTTP 200 / 400 / 401，其它状态抛错；`status === "OK"` 且 `data` 是非空字符串 token时继续；
   超时 `LOGIN_POLL_TIMEOUT_MS = 180_000` 毫秒。
3. 用头 `token: <token>` 请求 `GET /api/client/key?clientId=<uuid>` →
   `{ status: "OK", data: { key, displayName?, username? } }`；`key` 即 License。
   失败 / 超时 / 取消返回 `{ type: "failed", error }`。

### 3.4 Cookie 登录

- 只接受包含 `BDUSS` 的百度 Cookie 串（`document.cookie` 读不到 httpOnly 的 BDUSS，需从 Network
  请求头复制）；`parseCookieString` 去掉 `Cookie:` 前缀与首尾引号，按 `;` 拆分并赋 `domain: ".baidu.com"`。
- `GET /api/user`（`Cookie`、`Referer: https://comate.baidu.com/zh/user`、Chrome UA、
  `redirect: "manual"`）：
  - 401 / 403 / 3xx / `status === "FORBIDDEN"` → 401 `session_expired`；
  - 返回 `data.license` / `data.displayName` / `data.username`；缺 license 时按非 JSON 或未开通报错；
  - 换到 License 后再走 `verifyLicense`（`/api/key/valid/{license}`），通过才保存账号。
- 该 License 用于聊天；Cookie 另外用于积分卡片和搭子每日积分（见 §6、§7）。

### 3.5 会话与任务

- `POST …/v2/conversation`，body = `clientInfo(license)` → 信封 `{ code: 200, data: { id } }`；
  `data.id` 缺失抛 502 `internal_error`。
- `POST …/v2/task`，body：

```json
{
  "conversationId": "<id>",
  "username": "<license>",
  "ide": "zulucli",
  "ideVersion": "1.7.16",
  "pluginVersion": "4.13.0",
  "agentId": "1",
  "agentInfo": { "agentId": "1", "agentName": "Zulu", "isProjectAgent": false }
}
```

  → `data.taskId`；缺失抛 502 `internal_error`。
- `createSession` 串行创建 conversation 再创建 task。
- `POST …/v1/file/upload`，body `{ fileName, contentType, scene: "Composer", fileData: <base64> }`
  → `data.id` 与 `data.url`；图片按 `data:` URL 解析（png/jpeg/gif/webp），只取本轮最后一条 user 消息里的
  图片，上传后组成 `contexts: [{ type: "IMAGE", imageIds: [...], images: [{ id, name, url }] }]`；
  上传失败的图片被丢弃而不是让整轮失败。转录里的图片位置保留 `[image]` 占位。

### 3.6 `POST …/v2/execute` body 关键字段

`buildExecuteBody` 按官方 `ParameterCollector.start` 拼装：

| 字段 | 值 / 说明 |
|---|---|
| `username`, `ide`, `ideVersion`, `pluginVersion` | `clientInfo(license)` |
| `taskId`, `conversationId` | 来自 `/v2/task` 与 `/v2/conversation` |
| `agentId` | `"1"` |
| `agentVersion` | `12` |
| `query` | 首轮为整段 `<conversation_history>…</conversation_history>\n\n<current_turn>…</current_turn>` 或单条 user 文本；续轮只发新增 user 文本 / `<tool_result>` 文本 |
| `modelKey` | 上游原始 `modelId`（含部署后缀），**不是**公开 id |
| `thinkingEnabled` | 仅 `switchable` 模型发送；`undefined` 时字段被删 |
| `effort` | 仅 `effortConfig.levels` 非空的模型发送；`undefined` 时字段被删 |
| `sendMode` | `"normal"` |
| `startGoal` | `false` |
| `hasMcp` | 工具桥为 MCP 模式且有工具时为 `true` |
| `isUserQuery` | 首轮 `true`；工具结果续跑 `false`；续轮带新用户输入 `true` |
| `isMockQuery` | `false` |
| `localIndex` | `false` |
| `isFirstQuery` | 仅首轮发送 `true`（续轮 / 后续 execute 不发送） |
| `systemReminder` | 首轮 = 调用方 system 提示 + 禁用内置 IDE 工具说明 + 工具清单（XML 约定或 MCP 服务器 `client_tools`）；续轮用简短提醒（`SHORT_REMINDER_TOOLS` / `SHORT_REMINDER_MCP` / `SHORT_REMINDER_NO_TOOLS`） |
| `uploadBaseInfo` | `{ extName: "zulucli", extVersion: "4.13.0", ideType: "zulucli", ideName: "zulucli", ideVersion: "1.7.16", vcsType: "git", vcsRepo: "", vcsBranchName: "", license, pluginVersion: "4.13.0", triggerSource: "" }` |
| `sysInfo` | `{ os: process.platform, defaultShell: "", homeDir: "", installedCommands: [], notInstalledCommands: [], workspacePath: "" }` |
| `contexts` | 图片 `IMAGE` 上下文或 `[]` |
| `toolUseResults` | 原生工具结果 `[{ id, name, success, params, message }]` |
| `subAgents` | `[]` |
| `extendUserQueryInfo` | `{ commands: [], skills: [], subagents: [], rules: [] }` |
| `extend` | `{ isMultiWorkspace: false, useWorkflow: false }` |
| `agentInfo` | `{ type: "main", agentId: "1", agentName: "Zulu", isProjectAgent: false, isCustomAgent: false }` |
| `skillInfos` | 仅 MCP 模式首轮发送：`[{ name: "client_tools", description: "Includes MCP server named client_tools with these tools: …", type: "mcp" }]` |

工具桥：

- 默认 `toolMode = "xml"`：`systemReminder` 列出工具并要求模型输出
  `<tool_call_call id="call_…" name="…"><arguments>{JSON}</arguments></tool_call_call>`；
  `src/toolcalls.mjs` 流式提取，容错 `<tool_call>` / `<function_call>` / `<invoke>`、DeepSeek 特殊 token、
  DSML、```json 围栏等写法；未闭合调用进入 `dropped`，handler 先重试一次（`RETRY_CUT_CALL`），
  仍失败才输出短提示文本。
- 实验 `toolMode = "mcp"`：把调用方工具暴露为虚拟 MCP 服务器 `client_tools`；`hasMcp: true` +
  `skillInfos`；模型调内置 `use_mcp_tool { server_name, tool_name, arguments }` 映射为 OpenAI
  `tool_calls`；`skill { name: "client_tools" }` 由插件直接返回工具清单文本；XML 仍作兜底。
- 原生 Comate 工具调用（`FUNCTION_CALL_*` / `ANSWER.toolUse`）由 `createNativeCollector` 收集，
  `mapNativeCall` 映射到调用方工具；调用方没有的内置工具用 `toolUseResults` 回一条
  `success: false` 的错误说明，不中断会话。一次请求内 `MAX_NATIVE_ROUNDS = 3` 轮 `execute`。
- 多轮会话复用（`session_reuse`，默认开）：`sessionScope` 用 license 哈希 + 公开模型 id + system 提示
  + 工具 schema + 工具模式；`chainHashes` 对消息链逐条哈希；后续请求若消息链延续缓存前缀且增量只含
  `user`/`tool`/`function`，则复用同一 conversation+task，只发送增量（`buildDelta`），缓存条目用后即删
  （claim-on-use）；缓存只在内存，TTL 30 分钟，最多 200 条。复用任务失败且尚未产出输出时回退为新建会话
  并发送完整 transcript。

## 4 SSE 帧与响应翻译

### 4.1 上游 SSE 解析（`parseSSE` / `execute`）

- 逐字节跨 chunk 解码；按行处理 LF/CRLF；空行分派一个事件；`:` 开头为注释（如 `:heartbeat`）；
  `event:` / `id:` / `retry:` 行忽略；多行 `data:` 用 `\n` 连接；`data: [DONE]` 跳过。
- `data` 不是合法 JSON → 抛 502 `upstream_error`（不静默丢弃）。
- `execute` 强制 `Accept: text/event-stream`；响应 `content-type` 不含 `text/event-stream` 时按 JSON
  信封判错（`code` 非 200/0 → 分类错误；否则 502 `upstream_error`）。

事件形状：`{ sessionId?, content: { type, detail: {...} } }`。

| `content.type` | `detail` | 插件行为 |
|---|---|---|
| `ANSWER` | `delta`（文本增量）；`reasoningDelta`（推理增量）；`end` | `delta` 经 XML 工具分割器输出 `text` / `tool_call`；`reasoningDelta` 输出 `reasoning` |
| `FUNCTION_CALL_START` / `FUNCTION_CALL_PARAMS_APPEND` / `FUNCTION_CALL_PARAMS_MERGE` / `FUNCTION_CALL_END` | `toolUse: [{ id, name, input }]` | `createNativeCollector` 合并参数，结束后映射为 `tool_call` 或内部 `toolUseResults` |
| `TOKEN_USAGE` | `usage: { inputTokens, cachedInputTokens, outputTokens }` | 累计后转为 OpenAI `usage`：`prompt_tokens = inputTokens + cachedInputTokens`，`completion_tokens = outputTokens`，`total_tokens` 为两者之和；`cachedInputTokens > 0` 时写 `prompt_tokens_details.cached_tokens` |
| `NOTIFICATION` | — | 忽略 |
| `EXCEPTION` | `exceptionMsg` | 抛 502 `upstream_error`（`Comate 执行异常：…`） |
| `QUOTA_EXCEED` / `DOWNGRADE` | 任意 detail | 抛 429 `rate_limited`（`kind: "quota"`） |
| `NEED_RETRY_EXCEPTION` | `exceptionMsg` | 抛 503 `upstream_unavailable` |

未知类型只要有 `detail.delta` / `detail.reasoningDelta` 也按文本/推理处理；`detail.toolUse` 同样被收集。

### 4.2 插件对宿主输出的 OpenAI 形状

- 响应 `model` **始终是请求解析出的公开模型 id**（`profileOf(raw).publicId`），不透传上游 `modelId`
  或任何上游回显值；`id = "chatcmpl-comate-<conversationId>-<base36 时间>"`；`created` 为秒级时间戳。
- 非流式 `chat.completion`：
  - `message.content`：有 tool calls 且无文本时为 `null`；否则文本（可能为 `""`）。
  - 有推理时同时写 `reasoning_content` 与 `reasoning`（`withDualReasoning`，两者已有不同值时不覆盖）。
  - `message.tool_calls = [{ id, type: "function", function: { name, arguments } }]`。
  - `finish_reason`：有工具调用为 `tool_calls`，否则 `stop`。
  - `usage` 缺失时写 `{ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }`。
- 流式 `chat.completion.chunk`：
  - 首帧 `delta: { role: "assistant", content: "" }`；
  - 文本 `delta: { content }`；推理 `delta: { reasoning_content, reasoning }`；工具调用
    `delta: { tool_calls: [{ index, id, type: "function", function: { name, arguments } }] }`；
  - 结束帧 `choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" | "stop" }]`；
  - `body.stream_options.include_usage` 为真时追加一个 `choices: []` + `usage` 帧；
  - 末尾 `data: [DONE]`；响应头 `content-type: text/event-stream; charset=utf-8`、`cache-control: no-store`；
  - 流中错误发 `errorFrame`（见 ERROR-CODES.md §6）后补 `data: [DONE]` 并关闭。
- 错误体（非 2xx 与流式 `error` 帧）带模型归属：`error.model` 为公开 id，`error.upstreamModel` 为实际
  发往上游的 raw `modelId`；响应头 `x-magpie-error-model` 写 raw `modelId`（未解析到目录时写请求的模型 id）。

## 5 超时、节流与冷却

超时（`src/constants.mjs`）：

| 常量 | 值 | 用途 |
|---|---:|---|
| `REQUEST_TIMEOUT_MS` | 30,000 ms | JSON 请求总超时（目录、校验、会话、任务、上传、`/api/user`、balance） |
| `STREAM_FIRST_TIMEOUT_MS` | 60,000 ms | `/v2/execute` 等待响应头超时 |
| `STREAM_IDLE_TIMEOUT_MS` | 300,000 ms | `/v2/execute` 读流空闲超时（每收到数据重置） |
| `NONSTREAM_TOTAL_TIMEOUT_MS` | 600,000 ms | 非流式聊天整轮总超时（与外部 signal 合并） |
| `LOGIN_POLL_TIMEOUT_MS` | 180,000 ms | 设备授权轮询总时限 |
| `LOGIN_POLL_INTERVAL_MS` | 2,000 ms | 设备授权轮询间隔 |

节流（`PACING`，`src/pacing.mjs`）：每账号并发 2、全局并发 4、同账号两次请求起始最小间隔 500 ms、
抖动 0..30%（抖动只向上加，`500ms + 0..150ms`）。只有聊天及其上游调用走节流；只读钩子（目录、usage）
不经过节流闸。`maxConcurrency: 2`。

冷却（`src/cooldown.mjs`，账号键为 `sha256("comate:" + license)` 前 24 位）：

- 429：按 `Retry-After`（秒或 HTTP 日期）冷却；缺省 `COOLDOWN_429_DEFAULT_MS = 60,000 ms`。
- 402：冷却 `COOLDOWN_402_MS = 30 分钟`。
- 403 风控（`kind === "risk"`）：指数退避 `30s × 2^n`，封顶 `COOLDOWN_403_MAX_MS = 10 分钟`，成功一次清零。
- 所有冷却夹在 `COOLDOWN_MIN_MS = 1,000 ms` 与 `COOLDOWN_MAX_MS = 30 分钟` 之间。
- `auth` / `model` / `permission` 类失败不冷却账号。
- 冷却期内 `handler` 不发上游，直接回 429 `rate_limited` + `retry-after`（秒）+
  hint 「冷却期不会请求上游；请等 Retry-After 后再试。」。
- 成功响应调用 `noteSuccess` 清除冷却与风控计数。

## 6 积分卡片（usage balance）

- `GET https://comate.baidu.com/api/user/agent/balance`，头：`Accept: application/json`、
  `Cookie: <cookieHeader>`、`Referer: https://comate.baidu.com/zh/user`、Chrome `User-Agent`、
  `redirect: "manual"`。
- 401 / 403 / 3xx / `status === "FORBIDDEN"` / `code === 401` → `signIn: "expired"`；
  其它失败返回 `{ error, windows: [] }`，不带 `signIn` 字段（登录态交给宿主原样保持）。
- 响应 `data` 四桶：`seatPoints`（席位积分）、`addonPoints`（增购积分）、`giftPoints`（赠送积分）、
  `standalonePackPoints`（独立积分包）；每桶 `totalPoints` / `usedPoints` / `availablePoints`
  （缺 available 时用 `total - used`）。
- 输出（`formatUsage`）：
  - `plan`: `"Comate"`，席位总量 >0 时追加 `" · 席位 <N> 分/月"`；
  - `user`: 账号显示名或 `"Comate"`；
  - `windows`：四桶合计成一个 `「积分」` 窗口（`used` 百分比、`amount: used`、`limit: total`、
    `unit: "积分"`、`display: "<used> / <total>"`；`seatPointsNextUpdate`（北京时间
    `YYYY-MM-DD HH:mm:ss`）解析成功写 `resetsAt` ISO）；总量为 0 时给
    `{ name: "积分", used: 0, display: "0 积分", unit: "积分" }`；
  - `balance`: `"<available> 积分"`；不带 `signIn` 字段（读成功即让宿主按成功口径处理）。
- 缓存：成功 60 秒（`USAGE_TTL_MS`），失败 5 秒（`USAGE_FAIL_TTL_MS`）；最多 16 个账号键；
  同账号 single-flight；过期成功值先立即返回并后台单飞刷新（stale-while-revalidate）；
  过期登录失败不写缓存并返回 `signIn: "expired"`。无 Cookie（License-only）时不发请求，直接返回
  提示「积分卡片需要百度 Cookie（含 BDUSS）…」。

## 7 搭子每日积分（checkin 流水线）

`index.mjs` 的 `auth.checkin` 复用同一份百度 Cookie，执行从 `magpie-dumate-plus` 移植的
`src/dumate/**` 流水线（按序，单步失败不阻断后续步骤）：

1. **新号福利** `claimIfEligible`（附加 bonus，失败静默，每 uid 终身 ≤1 次）；
2. **双端签到** `createCheckinSides`：console 端（`bce-sessionid` cookie）与 web 端（`BDUSS` cookie，
   `dumate.baidu.com` / `www.dumate.cn` 两个 host 等价且只领一次；Cookie 域不覆盖的 host 直接跳过）；`POST /api/dumate/points/loginBonus`
   幂等恒成功，积分取前后 `loginBonusInfo.totalPoints` 增量，不读 POST 的布尔返回值；
3. **零成本任务**（`auto_tasks` 默认开）：只对当前账号有资格且未完成的任务执行，不消耗积分；
4. **抽奖**（`auto_draw` 默认开）：`draw/status` 剩余免费次数抽完；
5. **补抽** `createDrawSweep`（任务首轮已抽完则 no-op）。

- 全部完成（签到 + 任务过一遍 + 抽奖过一遍）才 `allDone = true` 并在 `until` 给北京日界；按 uid 单飞与
  当日结果回放（状态文件 `dumate-routine-<uid>.json` 在 `~/.cache/magpie`），不写定时器。
- console API 基址 `https://console.bce.baidu.com`，渠道 `X-Dumate-Channel: 1064598n`；网关任务代答模型
  `qwen3.5-27b`（2026-12-18 起；原 `deepseek-v41-flash` 已下架并返回 403 `model_access_denied`）；设备 ID 默认按账号生成虚拟设备（写 `~/.cache/magpie/dumate-device.json`，0600），
  选项 `device_mode = true` 才改用本机真实设备链（`vendor/device_info.node` / MachineGuid HMAC）。
- 需要百度 Cookie：**License-only 登录的 `checkin` 不发请求，直接返回 `outcome: "ineligible", credit: 0`**
  （提示重新用「浏览器一键登录（推荐，自动带 Cookie 与积分）」登录）。
- 验证码形态（HTML / 非 JSON / 特定文案）返回 `captcha`，插件不自动解。
- **签到失败不等于登录失效**：只有双端都没领到（outcome 不是 claimed / done / inactive）且有一端报过期时，
  `checkin.signIn` 才写 `"expired"`；console 端已领到积分、仅 web 端会话过期时不下发 `signIn`，避免宿主把整号标记为需重新登录。
- **风控心跳**（`risk_beacon` 默认开）：每次签到流水线成功路径 fire-and-forget 调
  `riskProvider.beacon("all", creds)`；官方 banti SDK 原件（`vendor/banti/banti_500d9b9f70.js`、
  `banti_5509821d85.js`，SHA-256 见 `vendor/SHA256SUMS.txt`）在 Node vm + shim 里加载，另发 ztbox 心跳；
  每账号每小时一轮、单次 8 秒超时、失败静默、无定时器；选项关闭时零出站。
- **登录一次拿齐两套 Cookie**：浏览器一键登录的初始页就是
  `https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser`（不带 `from=oa_dumate`，
  无搭子品牌）；用户扫码/登录后，该页面的 postlogin 自己写入 `.bce.baidu.com` 的 `bce-sessionid` /
  `bce-user-info` / `bce-login-accountid` 与 `.baidu.com` 的 `BDUSS`，再回跳 Comate 用户页（不是 www.dumate.cn）。
  `browserCookieLogin` 等 `BDUSS` 与 `bce-sessionid` 都出现（最多多等 25 秒，拿不到控制台 Cookie 也不阻塞
  Comate 登录）后才交给 `onCapture` 换 License；不再做登录后的二次跳转。登录成功后 best-effort 跑
  一次 `routine.runAccountRoutine(creds, { isLogin: true })`。

## 8 模型快照

2026-12-18 的 `/api/v2/api/models/available` 返回 **18 个模型**（`STATIC_MODELS_RAW` 快照；仅用于
未登录 / 目录拉取失败兜底，线上目录优先）。公开 id 默认由 `displayName` 经 `slugOf` 生成（小写、空格转
`-`、只留 `[a-z0-9._-]`），不是上游 `modelId`；碰撞时回退到去后缀 `rawBase(modelId)`，再冲突加 `-2`。
指纹核对过的行由 `VERIFIED_MODELS`（键是完整 raw `modelId`，含部署后缀）覆盖公开 id 与显示名：

`deepseek-v4.1-flash-1214`、
`ernie-5.5-flash-preview`、`glm-4.7`、`glm-5-turbo`、`glm-5.1`、`glm-5.2`、`glm-5.3`、`glm-5.3-flash`、
`glm-5.4`、`glm-5v-turbo`、`kimi-k3`、`kimi-k3.1-pro`、`kimi-k2.6`、`minimax-m2.5`、`minimax-m3`、
`minimax-m2.7`。

- **DeepSeek 三条行的指纹**（模型实验室 3489，2026-12-18，每模型 3 样本，`decision: scored`，
  `verified: true`，`mismatch: false`）：上游 `deepseek-v4-flash`（`Deepseek V4 Flash`）、
  `deepseek-v4-pro`（`Deepseek V4 Pro`）、`deepseek-v4.1-flash`（`Deepseek V4.1 Flash`）全部判为
  `deepseek-v4.1-flash-1214`（confidence 0.9977 / 0.9940 / 0.9999）。三条是同一个真实底模，倍率却标
  0.3x / 1x：只保留最便宜的 canonical 行 `deepseek-v4.1-flash`（0.3x、支持看图与思考档），公开 id 与显示名
  对齐为 `deepseek-v4.1-flash-1214` / `DeepSeek V4.1 Flash 1214`；`DROPPED_MODELS` 把 `deepseek-v4-flash`
  与 `deepseek-v4-pro` 从公开目录与 `findRawModel` 里移除（请求它们返回 404 model_not_found）。
- **倍率 vs 实际扣费（2026-12-18 真机实测）**：同一份约 3.6 KB 无缓存 prompt 分别请求三条 raw 行，
  `/api/user/agent/balance` 的 `giftPoints.usedPoints` 增量：`deepseek-v4-flash`（0.3x；input 2247 /
  cached 12032 / output 2）1.25 分；`deepseek-v4-pro`（1x；input 2209 / cached 12032 / output 2）1.23 分；
  `deepseek-v4.1-flash`（0.3x；input 2220 / cached 12032 / output 2）1.24 分。短 prompt（input 6 /
  cached 12160 / output 1）三条 0.12–0.13 分。实际扣费按 token 计，标称 0.3x / 1x 没有反映在扣费上；
  因此以「标签最低 + 实际同价」为准，只公开 `deepseek-v4.1-flash-1214`。
- 公开 id 与 `api.id` 分离：`entry.id` / `entry.name` 给宿主展示与路由；`entry.api.id = raw modelId`，
  `entry.apiId` 同步保留 raw；请求进来时 `findRawModel` 按 raw id、公开 id、去后缀 rawBase（大小写不敏感）
  查找。发送给上游的 `modelKey` 永远是 raw `modelId`；响应 `model` 永远是公开 id。
- 16 个公开模型均 `supportThinking: true`；`supportImage` 为真 8 个、为假 8 个（2026-12-24 实时目录
  `ernie-5.5-flash-preview` `supportImage=false`，静态兜底已对齐）；`<1M` 的 8 个带 K tag
  （`200K` ×5、`256K` ×2、`512K` ×1），其余 8 个统一 `limit.context = 1,000,000` 且无 tag。
- 仅 3 个带 `effortConfig.levels`（`deepseek-v4.1-flash-1214`、`glm-5.3`、`glm-5.3-flash`：`low` / `high` /
  `max`，默认 `max`）；其余 13 个与 `switchable: false` 的模型不生成 `variants`。

## 9 宿主契约（插件侧）

- `config(cfg)`：写入 `cfg.provider.comate = { name, npm, api: BASE, ...已有字段, models: { ...staticModels(), ...(已有 models) } }`；
  不覆盖用户已配置的 provider 字段。
- `auth.methods[]`：只保留 1 个 `oauth`（粘贴 License / 粘贴网页 Cookie / 官网设备授权三个入口已按 Zey 要求移除）：
  1. 「浏览器一键登录（推荐，自动带 Cookie 与积分）」`method: "auto"`，`opened: true`：受控 Chromium 直接打开
     `https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser`（百度账号登录页，无搭子
     品牌）；登录后页面自己写好 `BDUSS` + `bce-*` Cookie 并回跳 Comate，等两套 Cookie 齐了再调 `GET /api/user`
     换 License 并校验，同时保存全部 Cookie；成功/超时/取消都会关闭受控窗口。
- `auth.loader(getAuth)` 返回 `{ baseURL: BASE, apiKey: "comate-license-in-plugin", fetch }`：
  - `GET /models`：优先 `catalog.peek(license)`，否则 `catalog.read` 失败回退空列表；响应
    `{ object: "list", data: [{ id: publicId, object: "model", created: 0, owned_by: "comate", name }] }`；
  - `POST /chat/completions`：解析请求体后进入 `handler`；
  - 其它路径：501 `not_implemented`；
  - `getAuth` 抛错或无 License：401 `sign_in_required`。
- `provider.models`：读取 `hookCtx.auth`（可为函数）→ License → `catalog.read` → `entriesOf`；
  无 License 返回静态 16 条（18 条上游行去重后）；auth 类错误抛 `Error` 并带 `signIn: "expired"`；其它错误回退
  `catalog.peek` 旧表或静态表。
- `auth.usage(getAuth)` → `usageReader.read(auth)`；无 Cookie（License-only）返回 `{ user, signIn: "kept", windows: [] }`
  （无 error、不发请求）；内部错误也返回 `{ error, windows: [], signIn: "kept" }`。
- `auth.checkin(getAuth, provider)`：无 Cookie → `ineligible`；否则交给 `src/dumate/checkin.mjs`。
- `auth.options` 与 `package.json` 的 `magpie.providers.comate.options` 同时声明 6 个选项
  （`session_reuse` / `mcp_tool_mode` / `auto_tasks` / `auto_draw` / `risk_beacon` / `device_mode`），
  在 `index.mjs` 里按使用点实时读 `ctx.magpie.option("comate", key)`，不缓存。
