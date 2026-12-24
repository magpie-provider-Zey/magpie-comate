# 错误码规范

一条错误必须同时说清三件事：**状态码**（宿主拿它决定换号 / 换模型 / 退避）、
**稳定的 code**（机器读）、**有信息量的 message**（人读，保留上游原文）。
本文件是 `src/errors.mjs` 的说明与验收口径；词表与映射的唯一实现在 `src/errors.mjs`。

## 1 错误体形状

所有非 2xx 出口与流式错误帧都使用 OpenAI 兼容的错误体：

```json
{
  "error": {
    "message": "...",
    "type": "api_error",
    "code": "upstream_timeout",
    "status": 504,
    "model": "deepseek-v4.1-flash-1214",
    "upstreamModel": "deepseek-v4.1-flash_4827e158760447029e6594bb2b1ab066",
    "hint": "等文心快码响应超时：可重试，或缩短输入后重试。"
  }
}
```

- `error.message`：必填，保留上游原文（可加中文前缀），统一经 `src/redact.mjs` 脱敏。
- `error.type`：由 `errorTypeOf(code)` 决定（`authentication_error` / `invalid_request_error` /
  `rate_limit_error` / `api_error`）。
- `error.code`：本文件 §3 的 12 个稳定词之一，必填。
- `error.status`：与 HTTP 状态码一致，host/agent 在流式错误帧里只能靠它判断。
- `error.model`：可选，请求解析出的公开模型 id（目录里可见的 `id`）；未知模型 404 写请求的模型 id。
- `error.upstreamModel`：可选，实际发给上游的 raw `modelId`（`api.id` / `modelKey`）；只有目录解析成功后才带。
- `error.hint`：中文可执行提示；`errorBody` 只在非空时写入，`errorFrame` 始终写 `hint` 字段。
- 响应头 `x-magpie-error-model`：有 `upstreamModel` 写 raw `modelId`，否则有 `model` 写 `model`；流式错误帧同样带这两个字段。

## 2 状态码 → 宿主行为

| status | magpie 行为 | 什么情况才用 | 什么情况**不许**用 |
|---|---|---|---|
| **400** | 不换号、不换模型，原样透出 | 参数 / 请求体不合法、内容被上游审核拦截（`audit_blocked`） | 上游故障 |
| **401** | 标记账号登录失效（`signIn: "expired"`），从路由里摘掉 | 确实未登录 / 登录态失效 | 非登录问题的 401；上游超时 |
| **402** | 额度问题；保留账号（`x-magpie-sign-in: kept`） | 上游明确额度耗尽（当前映射为 `invalid_request`，见 §4） | 普通参数错误 |
| **403** | 不摘账号；按子类分类（审核 / 风控 / 权限） | 风控限流（`rate_limited`，冷却）、权限 / 内容（`invalid_request`） | 登录失效（用 401） |
| **404** | **只搁置这个模型** | **只有**「模型不存在 / 当前账号目录没有该模型」 | 端点不存在（用 501）、上游 5xx / 超时 |
| **409** | 原样透出，可退避 | 同账号并发请求撞车 | 一般错误 |
| **429** | 退避 / 冷却，按 `Retry-After` | 上游限流、额度冷却、风控频率、插件本地账号冷却 | 上游崩溃 |
| **501** | 原样透出 | 不支持的端点 / 能力（只支持 `/models` 与 `/chat/completions`） | 模型不存在 |
| **502** | 上游或插件侧明确错误 | 上游给了明确业务错误体（`upstream_error`）或插件自身 bug（`internal_error`） | 超时、暂时不可用 |
| **503** | 自动换号 / 换模型 | 上游 5xx、网络不可用、要求重试 | 内容 / 参数问题 |
| **504** | 自动换号 / 换模型 | 请求 / 响应头 / 流空闲 / 非流式总超时、请求已取消 | 业务错误 |

> 原则：**5xx 表示「上游那边出事了，重试有意义」；4xx 表示「这次请求本身有问题，重试没用」。**
> 404 只留给模型级错误，否则宿主会搁置一个没坏的模型；501 不能写成 404。

## 3 code 词表（冻结，12 个）

与 `src/errors.mjs` 的 `CODES` 逐项一致：

| code | 配套 status | 可重试 | 换号有救 | 含义 | 本插件典型触发 |
|---|---|---|---|---|---|
| `sign_in_required` | 401 | ❌ | ❌（要重新登录） | 没有凭据 / 从未登录 | 读取登录态失败、无 License |
| `session_expired` | 401 | ❌ | ✅ | 凭据失效 | `/api/key/valid` 或 `models/available` 返回 FORBIDDEN；上游 401；Cookie 失效 |
| `audit_blocked` | 400 | ❌ | ❌ | 内容被上游内容审核拦截 | 上游 400/403 文案匹配 `audit / 内容审核 / 敏感 / 违规 / sensitive / content_filter / 审核未通过` |
| `invalid_request` | 400（另有 402 / 403 分支） | ❌ | ❌ | 参数或请求体不合法；也承接 402 额度与 403 权限 | 请求体非 JSON、缺 `model` / `messages`、上游 400、403 权限、402 额度 |
| `model_not_found` | 404 | ❌ | 换模型 ✅ | 模型不存在或当前账号目录没有 | 请求的模型不在已缓存的 Comate 目录；上游 404 或模型缺失文案 |
| `concurrency_conflict` | 409 | ✅（退避） | ❌ | 同账号并发撞车 | 上游 409 或文案匹配 `concurrent / 并发 / conflict / 冲突 / busy` |
| `rate_limited` | 429（403 风控分支为 403） | ✅（退避） | ✅ | 限流 / 账号冷却 / 风控频率 | 上游 429 或限流文案；本地账号冷却；`QUOTA_EXCEED` / `DOWNGRADE`；403 风控分支 |
| `upstream_unavailable` | 503 | ✅ | ✅ | 上游 5xx / 网络不可用 / 要求重试 | 网络错误、连接失败、上游 5xx、`NEED_RETRY_EXCEPTION` |
| `upstream_timeout` | 504 | ✅ | ✅ | 等待超时 / 请求取消 | 请求超时、响应头超时、流空闲超时、非流式总超时、AbortError |
| `upstream_error` | 502 | ❌ | ✅ | 默认桶：上游明确错误但不属于上面任何一类 | 上游未知业务码、非 JSON 响应、`EXCEPTION` 帧、非法 SSE JSON 帧 |
| `internal_error` | 502 | ❌ | ❌ | **插件自身**问题（bug / 宿主契约不符） | 创建会话 / 任务 / 上传图片未返回 id；`toComateError` 包装的未知异常 |
| `not_implemented` | 501 | ❌ | ❌ | 不支持的端点或能力 | `/models` 与 `/chat/completions` 之外的路径 |

`internal_error` 必须和 `upstream_error` 分开：前者是我们的问题（报给作者），后者是上游的问题（换号可能有用）。

`errorTypeOf(code)` 映射（`src/errors.mjs`）：

| type | code |
|---|---|
| `authentication_error` | `sign_in_required`、`session_expired` |
| `invalid_request_error` | `audit_blocked`、`invalid_request`、`model_not_found`、`not_implemented` |
| `rate_limit_error` | `concurrency_conflict`、`rate_limited` |
| `api_error` | `upstream_unavailable`、`upstream_timeout`、`upstream_error`、`internal_error` |

## 4 上游分类映射（`classifyUpstream`）

`classifyUpstream({ status, upstreamCode, message })` 按下列**顺序**判断，第一个命中即返回：

| 顺序 | 判据 | 出口 `status` | 出口 `code` | `kind` | 说明 |
|---:|---|---|---|---|---|
| 1 | `upstreamCode === 401` 或 `status === 401` | 401 | `session_expired` | `auth` | 登录态被上游拒绝 |
| 2 | `upstreamCode === 404` 或 `status === 404`，或 message 匹配 `invalid_model / model not found / 模型不存在 / 模型不存在或已下线 / 不支持该模型 / no such model` | 404 | `model_not_found` | `model` | 只搁置模型 |
| 3 | `status === 402` | 402 | `invalid_request` | `quota` | 内部分类附带 `type: "insufficient_quota"`；出口 `error.type` 仍按 `errorTypeOf(code)` 为 `invalid_request_error`；触发 30 分钟账号冷却 |
| 4 | `upstreamCode === 429` 或 `status === 429`，或 message 匹配 `rate limit / too many requests / 频率 / 频繁 / 限流 / qps / 请求过多` | 429 | `rate_limited` | `quota` | 顺序在 403 之前：带「频率 / 频繁」的 403 会落入这一行的 429 |
| 5a | `status === 403` 或 `upstreamCode === 403`，且 message 匹配内容审核正则 | 400 | `audit_blocked` | `audit` | 审核拦截 |
| 5b | 同上，且 message 匹配 `risk / 风控 / 访问频繁 / 操作频繁 / 频率过高 / abnormal / restricted / 临时限制` | 403 | `rate_limited` | `risk` | `errorFromUpstream` 把 hint 覆盖为风控冷却提示；403 风控按次数指数冷却 |
| 5c | 其它 403 | 403 | `invalid_request` | `permission` | 不触发账号冷却；出口带 `x-magpie-sign-in: kept` |
| 6 | `status === 409` 或 `upstreamCode === 409`，或 message 匹配 `concurrent / 并发 / conflict / 冲突 / busy` | 409 | `concurrency_conflict` | `conflict` | 可退避 |
| 7a | `status === 400` 或 `upstreamCode === 400`，且 message 匹配内容审核正则 | 400 | `audit_blocked` | `audit` | 审核拦截 |
| 7b | 其它 400 | 400 | `invalid_request` | `invalid` | 参数错误 |
| 8 | `status === 408` 或 `status === 504` | 504 | `upstream_timeout` | `timeout` | 可重试 |
| 9 | `status >= 500` | 503 | `upstream_unavailable` | `unavailable` | 可重试 / 换号 |
| 10 | 其它 | 502 | `upstream_error` | `upstream` | 默认桶，保留上游 message |

### 插件自身出口（`index.mjs` / `src/handler.mjs`）

| 场景 | status | code | message / 备注 |
|---|---|---|---|
| 读取登录态失败 | 401 | `sign_in_required` | `无法读取文心快码登录态，请重新登录` |
| 没有 License | 401 | `sign_in_required` | `还没有登录文心快码 Comate` |
| 请求体不是 JSON | 400 | `invalid_request` | `请求体必须是合法 JSON` / `请求体必须是 JSON 对象` |
| 缺 `messages` / 缺 `model` | 400 | `invalid_request` | `请求体缺少 messages 数组` / `请求体缺少 model（用目录里的公开模型 id）` |
| 请求的模型不在目录 | 404 | `model_not_found` | `模型 "<model>" 不在当前账号的 Comate 目录里` |
| 端点不是 `/models` 或 `/chat/completions` | 501 | `not_implemented` | `Comate 插件只支持 /chat/completions 与 /models（收到 <path>）` |
| 账号冷却中 | 429 | `rate_limited` | `文心快码账号冷却中：约 N 秒后恢复`，带 `retry-after` 头，不发上游 |
| 排队等待时被取消 | 504 | `upstream_timeout` | `请求已取消` |
| 未预期异常包装 | 502 | `internal_error` | `插件内部错误：<脱敏后的 message>` |
| AbortError | 504 | `upstream_timeout` | `Comate 请求已取消` |
| `EXCEPTION` 帧 | 502 | `upstream_error` | `Comate 执行异常：<exceptionMsg>` |
| `QUOTA_EXCEED` / `DOWNGRADE` 帧 | 429 | `rate_limited` | `Comate 额度不足：<脱敏 detail 片段>` |
| `NEED_RETRY_EXCEPTION` 帧 | 503 | `upstream_unavailable` | `Comate 要求重试：<exceptionMsg>` |
| 上游返回非 JSON / 非 SSE | 502 | `upstream_error` | 保留脱敏后的响应片段 |
| 网络错误 | 503 | `upstream_unavailable` | `Comate 网络错误：<脱敏后的 message>` |
| 请求 / 响应头 / 流空闲超时 | 504 | `upstream_timeout` | `Comate 请求超时` / `等文心快码响应头超时` / `文心快码流空闲超时` |

### `errorResponseOf` 的响应头与重定向

`handler.mjs` 的 `errorResponseOf(err, license, modelInfo)` 是所有聊天路径错误的统一出口：

- `429` 且 `retryAfterMs > 0`：`retry-after: <ceil(retryAfterMs / 1000)>`（至少 1 秒）。
- `403` 或 `402`：`x-magpie-sign-in: kept`（不标记账号失效）。
- `x-magpie-error-model: <raw modelId>`，错误体带 `model`（公开 id）与 `upstreamModel`（raw `modelId`）；模型解析成功后的所有聊天错误（上游 4xx/5xx、超时、本地冷却 429、取消、流式错误帧）都带。
- `message` 与 `opts.secrets=[license]` 再经 `redactText` 脱敏。
- `hint` 优先用 `ComateError.hint`，否则 `hintFor(code)`。
- 目录读取失败（`handler` 读 catalog 的 catch）也按同一分类出口；`403` / `402` 加 `x-magpie-sign-in: kept`。

## 5 中文 hint

`src/errors.mjs` 的 `HINTS`（`hintFor(code)` 返回；先脱敏后写入）：

| code | hint |
|---|---|
| `sign_in_required` | 还没有登录文心快码 Comate：请在供应商卡片里点「浏览器一键登录（推荐，自动带 Cookie 与积分）」。 |
| `session_expired` | 文心快码登录态失效：请重新登录该账号（License 可能已被重置或吊销）。 |
| `audit_blocked` | 请求内容被上游内容审核拦截，可改写提示词后重试。 |
| `invalid_request` | 请求参数不被文心快码接受，请检查模型、消息格式或工具定义。 |
| `model_not_found` | 这个账号的 Comate 目录里没有该模型，或该模型已下架；请换成目录里可见的模型。 |
| `concurrency_conflict` | 同一账号并发请求撞车，请稍后重试。 |
| `rate_limited` | 文心快码限流或额度冷却中：稍后按 Retry-After 再试，期间不要换号重试。 |
| `upstream_unavailable` | 文心快码服务暂时不可用（5xx），稍后重试会换号或换模型。 |
| `upstream_timeout` | 等文心快码响应超时：可重试，或缩短输入后重试。 |
| `upstream_error` | 文心快码返回了业务错误，原文已保留，可稍后重试。 |
| `internal_error` | 插件自身出错（不是上游问题）：请带上这条信息反馈插件作者。 |
| `not_implemented` | 文心快码 Comate 插件不支持该端点或能力。 |

额外覆盖：

- 403 风控（`kind === "risk"`）：`文心快码触发风控/频率限制：已按账号冷却，稍后再试。`
- 本地冷却命中：`冷却期不会请求上游；请等 Retry-After 后再试。`

## 6 流式（SSE）错误帧

流式请求一旦以 HTTP `200` + `text/event-stream` 开头，状态码就改不了了。此后的错误由
`errorFrame(errLike)` 生成一个 `data:` 帧，再补 `data: [DONE]`，最后关闭流：

```
data: {"error":{"message":"...","type":"upstream_error","code":"upstream_timeout","status":504,"hint":"等文心快码响应超时：可重试，或缩短输入后重试。"}}

data: [DONE]

```

- 帧内 `error` 必带 `message`、`type`、`code`、`status`、`hint`；`code` 必须在 §3 词表内，否则回落
  `upstream_error`；`status` 缺省 502。
- `message` 经 `redactText(e.message, e.secrets)` 脱敏。
- 已经发出正文 / 工具调用之后不自动重试；只在还没产出任何事件时由 `runTurn` 尝试会话回退
  （缓存任务不存在时用完整 transcript 重建会话一次）。
- 流式错误同样记入账号冷却（`noteCooldownFailure`）。
- 客户端取消时 `ReadableStream.cancel()` 调用迭代器的 `return()` 停止读上游；取消导致的异常若进入 catch
  同样按 `errorFrame` 输出（`code: upstream_timeout`, `status: 504`，message `Comate 请求已取消`）。

## 7 脱敏（`src/redact.mjs`）

- 已知秘密精确替换（长度 ≥4）：`opts.secrets` 里的 License、Cookie 值 / Cookie 头。
- 正则兜底：JWT、`Bearer` / `Authorization`、URL 查询参数 `key/token/license/code/access_token/refresh_token`、
  `Cookie:` 头、`cookie= / token= / api_key= / license= / password= / secret=`、中国大陆手机号（保留后 4 位）。
- 控制字符（`Cc` / `Cf` / U+2028 / U+2029）压成空格并合并连续空白，防止上游正文伪造日志行。

## 8 验收清单

- [ ] 每个错误出口都有 HTTP `status` + `error.status` + `error.code` + 有信息量的 `error.message`（R1、R7）
- [ ] 所有 `code` 都在 §3 的 12 个词表内（R2）
- [ ] 聊天通道没有裸 `throw new Error` 直出；都经 `ComateError` / `classifyUpstream` / 统一包装（R3）
- [ ] `404` 只用于「模型不存在」；不支持的端点用 `501 not_implemented`（R4）
- [ ] 登录失效才用 401；非登录问题的 403 / 402 带 `x-magpie-sign-in: kept`（R5）
- [ ] 流式错误帧同时带 `code` 与 `status`，之后补 `[DONE]` 并关闭流（R6）
- [ ] 超时 / 取消落 503 / 504，不落 502 / 404（R8）
- [ ] 词表里的每个 code 至少有一条测试断言（R9；`node --test` 104/104 通过，2026-12-18 实跑）
- [ ] `internal_error` 与 `upstream_error` 分开：前者报插件 bug，后者是上游业务错误
- [ ] `429` 带 `retry-after`（有 `retryAfterMs` 时）；本地冷却不发上游
- [ ] 错误文本、日志与探测输出统一脱敏；非法 JSON / SSE 只保留脱敏后的片段
- [ ] `node scripts/check-error-codes.mjs .` 通过（R1/R2/R4/R6/R8 静态形态检查；2026-12-18 实跑 exit 0，失败 0，不含语义评审）

## 9 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1 | 2026-12-18 | 首版，对应 `magpie-comate` 0.1.0：12 个冻结 code、`classifyUpstream` 映射、`errorResponseOf` 响应头、hint、流式错误帧与验收清单。 |
| v2 | 2026-12-24 | 错误体新增可选 `error.model` / `error.upstreamModel` 与响应头 `x-magpie-error-model`（实际发往上游的 raw `modelId`），流式错误帧同步。 |
