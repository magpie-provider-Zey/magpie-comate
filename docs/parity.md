# 对齐与差异（magpie-comate 0.1.0）

对照对象（2026-12-18 参考源快照，均在 `comate-src` 中阅读）：

- **本插件**：`magpie-comate` 0.1.0（`src/` 全部实现 + 本仓库文档）。
- **httpdone/magpie-comate**（MIT）：`PROTOCOL.md` 与 8 个 `.mjs` 参考实现。
- **DaBinBinah/baidu-comate-bridge**（MIT）：9 个 `.mjs` 参考实现（含 `comate-auth.mjs`、
  `comate-client.mjs`、`comate-usage.mjs`）。
- **16 插件重做标准**：本组织重做 magpie 插件时共同遵循的收口口径（公开模型 id、上下文归一、
  1M/K tag、回显、SSE、错误码、脱敏、默认开关、目录缓存、冷却、doctor、probe、文档）。

结论用语：**已对齐** / **部分** / **未对齐** / **未验证**。

| 维度 | 本次 magpie-comate | httpdone/magpie-comate | DaBinBinah/baidu-comate-bridge | 16 插件重做标准 | 结论 |
|---|---|---|---|---|---|
| 模型公开 id | `displayName` → `slugOf` 生成干净公开 id；`api.id` / `apiId` 保留带部署后缀的 raw `modelId`；冲突回退 `rawBase` / `-2`；显示名缺公开 id 字母数字时追加；`findRawModel` 兼容公开 id、raw id、rawBase；请求 `modelKey` 用 raw | 直接用 raw `modelId`（带 `_<hash>`）作 `id` / `api.id` / `/models` id；无公开 id、无 slug、无碰撞处理 | 直接用 raw `modelId` 作 `id` / `/models` id；`toMagpieModel` 无 `api.id`；无公开 id / slug / 碰撞处理 | 公开 id 干净可路由，raw 留在 `api.id`，显示名含 id 字母数字，旧 raw 仍可查找 | 已对齐 |
| 上下文归一 | `maxContextWindow` 单位 K ×1000；`≥1,000,000` 统一写 `limit.context = 1,000,000`（显示 `1M`）；`<1M` 保留真实值；上游未声明输出上限，不写 `limit.output` | `contextTokens` 有值用真值，缺失回退 `DEFAULT_CONTEXT = 128000`、`DEFAULT_OUTPUT = 32000`；不归一 1M；`limit.output` 写猜测的 32000 | `contextTokens` 有值用真值，缺失回退 `DEFAULT_CONTEXT = 128000`、`DEFAULT_OUTPUT = 32000`；`limit: { context, output }` 不归一 1M | 真实上下文；≥1M 写 1,000,000 显示 1M；未声明不猜输出上限 | 已对齐 |
| 1M / K tag | `≥1M` 不写上下文 tag；`<1M` 写 `Math.round(ctx/1000)+"K"`；与已有 `tag` 合并为 `K值 · 原tag`，总长 ≤16 UTF-16 单元，按码点截断不拆代理对 | 无 K tag、无 tag 合并 | 无 K tag、无 tag 合并 | `<1M` 带 K tag ≤16 字；已有 tag 合并；代理对安全 | 已对齐 |
| 回显 | 响应 JSON 与 SSE 的 `model` 始终为请求解析出的公开 id；推理 `reasoning_content` ↔ `reasoning` 双写；`id = chatcmpl-comate-<conversationId>-<base36>` | 响应 `model` 用请求里的 `model` 字符串（raw）；推理只写 `reasoning_content`（无 `reasoning` 别名）；无独立回显归一层 | 响应 `model` 用请求里的 `model` 字符串（raw）；推理只写 `reasoning_content`；无 `reasoning` 别名；无回显归一 | 2xx `model` 统一回写请求公开 id；`reasoning_content` / `reasoning` 双写 | 已对齐 |
| SSE / 流式 | 上游 SSE 解析后规范成 OpenAI chunk（首帧 role、text / reasoning / tool_calls 增量、结束帧、`stream_options.include_usage` 用量帧、`[DONE]`）；首事件预读，输出前错误走 HTTP 状态；流中错误 `errorFrame` + `[DONE]` 关闭；响应头 60s + 空闲 300s；非流式总超时 600s；`cache-control: no-store` | 同样输出 OpenAI chunk；无首事件预读（200 已开流后 catch 发 `{error:{message,type,code:status}}` + `[DONE]`，错误体无 `status` / `hint`）；`reasoning_content` 单写；`include_usage` 支持；`cache-control: no-cache`；上游 idle 300s | 同样输出 OpenAI chunk；首事件预读；流中错误 `{error:{message,type,code:status}}` + `[DONE]`（无 `status` 字段）；`reasoning_content` 单写；上游 idle 300s；`cache-control: no-store` | 逐行 SSE 不整段缓冲；首包 / 空闲超时；错误帧同时带 `code` + `status`；`[DONE]` 收尾；推理双写 | 已对齐 |
| 错误码 | 12 个冻结 code（`src/errors.mjs`）；`classifyUpstream` 状态/文案分类；`errorResponseOf` 在 429 写 `retry-after`、在 403/402 写 `x-magpie-sign-in: kept`；错误体与流式帧带 `message/type/code/status/hint`；`internal_error` 与 `upstream_error` 分开；404 只给模型；不支持端点 501 | `errorResponse(status, message, type)` 只有 `{error:{message,type,code:<数字 status>}}`；无 12 code、无 hint、无分类函数、无 `status` 字段；不支持路径回 404 | `jsonError(status, message, type)` / 流中错误 `{error:{message,type,code:<status>}}`；无 12 code、无 hint、无分类函数、无 `status` 字段；不支持路径回 404 | 12 code 词表 + 状态映射 + 中文 hint；404 只给模型；501 给未实现端点；超时 503/504；internal 与 upstream 分开 | 已对齐 |
| 脱敏 | `src/redact.mjs` 统一出口：精确替换 License / Cookie 值 / Cookie 头 + 正则兜底（JWT、Bearer、URL 密钥参数、Cookie 头、`token=/api_key=/license=/password=`、手机号留后 4 位）+ 控制字符净化；错误体、流式帧、comate 响应片段、usage、checkin 都过 | `redact(text, ...secrets)` 精确替换 License / Cookie，用于错误、签到与 usage；无独立正则脱敏模块（参考快照未含 `comate.mjs`，按调用点判断） | `redact(text, ...secrets)` 精确替换 License，用于错误；无独立正则脱敏模块 | 统一脱敏模块；错误/日志/探测输出无明文凭据；控制字符净化 | 已对齐 |
| 默认开关 | 6 个选项在 `package.json.magpie.providers.comate.options` 与 `auth.options` 同时声明：`session_reuse=true`、`mcp_tool_mode=false`、`auto_tasks=true`、`auto_draw=true`、`risk_beacon=true`、`device_mode=false`；全部按使用点实时 `ctx.magpie.option("comate", key)` 读取 | 参考快照中未见 `auth.options` 声明；配置走插件 `options` 对象（`sessionReuse=true`、`toolMode="xml"`、`sessionTtlMs`、`sessionMax`、`idleTimeoutMs` 等） | `auth.options` 声明 `session_reuse=true`、`mcp_tool_mode=false`，按请求实时读；无自动任务 / 自动抽奖 / 设备模式选项 | 选项在 `package.json` 与 `auth.options` 同时声明；默认值明确；使用点实时读，开关即时生效 | 已对齐 |
| 目录缓存 | `createCatalog`：账号键 `sha256(license)` 前 24 位；TTL 10 分钟、last-good 60 分钟、上限 8 个账号；single-flight；失败不缓存；stale-while-revalidate；`filterUsable` 过滤禁用/不可用/auto，过滤空时回退原表；未登录或读取失败回退 18 条上游行（公开 16 个）；`config` / `provider.models` / `/models` 共用 | `modelCache` Map 以明文 License 为键，10 分钟 TTL；无 single-flight、无 last-good 窗口、无账号上限、失败无单独处理；`config` 模型表为空，`/models` 失败回退 `[]` | `modelCache` Map 以明文 License 为键，10 分钟 TTL；无 single-flight、无 last-good、无上限；`provider.models` 失败回退 `provider.models`（空表） | 按账号缓存 + single-flight + stale-while-revalidate + last-good 窗口 + 失败不缓存 + 哈希键 + 静态兜底 | 已对齐 |
| 冷却 / 节流 | `cooldown.mjs`：429 按 `Retry-After`（缺省 60s）、402 冷却 30 分钟、403 风控指数退避 30s→10 分钟封顶、夹在 1s..30 分钟，成功清零；auth/model/permission 不冷却；冷却期本地 429 + `retry-after` 不发上游；`pacing.mjs` 每账号 2 并发 / 全局 4 / 起始间隔 500ms + 0..30% 抖动；`maxConcurrency: 2` | 无冷却闸门、无节流、无 `Retry-After` 处理；`maxConcurrency: 2`；失败交给宿主换号 / 重试 | 无冷却闸门、无节流、无 `Retry-After` 处理；`auth` 未设 `maxConcurrency` | 账号级冷却 + `Retry-After` + 冷却期不发上游；账号/全局节流；并发声明 | 已对齐 |
| doctor | `package.json` 已声明 `npm run doctor`（`scripts/doctor.mjs`）；2026-12-18 实跑 exit 0（`ok: true`、`staticCount: 16`）；`scripts/check-error-codes.mjs`、`check-ua.mjs`、`privacy-scan.mjs` 也在仓库且 exit 0 | 参考快照中无 doctor 脚本 | 参考快照中无 doctor 脚本 | 只读体检脚本（无凭据、无网络），输出登录态 / 目录 / 版本 / 缓存状态 | 已对齐（离线实跑） |
| probe | `package.json` 已声明 `npm run probe`（`scripts/probe-live.mjs`，默认 dry-run，经 3426 shim）；2026-12-18 实跑 dry-run exit 0；`--live` 实跑 200、16 个 `comate/*` 模型；聊天经 3426 另测通过 | 参考快照中无 probe 脚本 | 参考快照中无 probe 脚本 | 真机探测脚本，默认 dry-run，经 3426 shim，不直连 3425 | 已对齐（离线与 3426 实跑） |
| 文档 | 已落盘：`README.md`（模板结构 + 16 模型表 + 选项 + 已知限制 + 参考源）、`CHANGELOG.md`（含未验证）、`NOTICE.md`、`PROVENANCE.md`、`ERROR-CODES.md`、`AGENTS.md`、`LICENSE`（逐字 MIT）、`docs/protocol.md`、`docs/parity.md`、`assets/icon.svg` | 参考快照含 `PROTOCOL.md` + 8 个 `.mjs`；未见 README / NOTICE / PROVENANCE / ERROR-CODES / docs / doctor / probe / 测试 | 参考快照含 9 个 `.mjs`；未见 README / NOTICE / PROVENANCE / ERROR-CODES / docs / doctor / probe / 测试 | README 模板 + CHANGELOG / NOTICE / PROVENANCE / ERROR-CODES / AGENTS / LICENSE / docs / icon；参考源必写 | 已对齐（文档已落盘） |

## 相对两个社区实现新增的能力

- 公开模型 id 与 raw `api.id` 分离，1M 上下文归一与 `<1M` K tag（≤16 字、代理对安全）。
- 模型实验室指纹对齐：三条 Comate DeepSeek 上游行实测都是 `deepseek-v4.1-flash-1214`，公开 id、显示名、
  响应 `model` 回显与 usage `served` 都对齐到真实模型（旧公开 id 仍可作请求别名）。
- 16 个公开模型静态兜底目录（18 条上游行，2 条 DeepSeek 重复行按指纹合并）+ 账号级目录缓存（TTL / last-good / 上限 / single-flight / stale-while-revalidate）。
- 12 个冻结错误码、`classifyUpstream` 中文 hint、流式错误帧带 `status`、`retry-after` 与
  `x-magpie-sign-in: kept` 响应头。
- 账号冷却（429 / 402 / 403 风控指数退避）+ 账号/全局节流 + `maxConcurrency: 2`。
- 统一 `src/redact.mjs` 脱敏（精确秘密 + 正则 + 控制字符净化）。
- 浏览器一键登录（受控 Chromium 直开百度账号登录页 `login.bce.baidu.com`，无搭子品牌；一次扫码同时拿到 `/zh/user`
  换 License 的 `BDUSS` 与控制台 `bce-*` Cookie，回跳 Comate 后自动关窗，积分卡片 / 每日积分 / 心跳随账号可用）；
  只保留这 1 个登录入口（粘贴 License、粘贴网页 Cookie、官网设备授权三个按钮已按 Zey 要求移除，`src/auth.mjs`
  仍保留设备授权三步导出与单测）。
- 搭子每日积分完整流水线（新号福利 → 双端签到 → 零成本任务 → 抽奖 → 补抽；移植自
  `magpie-dumate-plus`，而非 httpdone 的单步双端签到），并包含风控心跳（`risk_beacon` 默认开）及 6 个搭子选项。
- 积分卡片：`/api/user/agent/balance` 归一成一个「积分」窗口（带 `resetsAt`）+ 余额字段，四桶语义保留在
  `usage.mjs`；带 60s 成功 / 5s 失败缓存与后台刷新。

## 未做项 / 已知差距

- **已接入（搭子侧）**：风控心跳（`src/dumate/risk/**` + `vendor/banti/*.js`，`risk_beacon` 默认开）；
  搭子侧能力只在浏览器一键登录后可用。
- **已跑（离线 / mock，2026-12-18）**：`node --test` 104/104、`check.mjs`、`doctor.mjs`、`probe-live.mjs`
  dry-run、`check-error-codes.mjs`、`check-ua.mjs`、`privacy-scan.mjs` 全过；已装入本机 magpie
  （provider `comate`：16 个公开模型、6 个选项、`usage` / `checkin` 为 true）。
- **已跑（真机，2026-12-18）**：登录后 `signedIn: true`；3426 `/v1/models` 列出 16 个 comate
  模型；非流式与流式聊天 200，回显与 `usage.jsonl` `served` 对齐；DeepSeek 按指纹保留
  `deepseek-v4.1-flash-1214` 一条；三条 DeepSeek raw 行的实际扣费逐笔对账完成（同一随机长 prompt 约 1.24 分，
  标称 0.3x/1x 未体现在扣费上，详见 README「倍率与实际扣费核对」）。
- **已验收（真机登录，2026-12-18）**：浏览器一键登录扫码后 61 个 Cookie（含 `BDUSS` / `bce-sessionid` /
  `bce-login-accountid` / `bce-user-info`），窗口自动关闭；DuMate console `user/info` 200 / code 0。
- **未验证**：真实搭子签到 / 任务 / 抽奖 / 风控心跳；真实上游 SSE 长流与超时；`mcp_tool_mode`
  真机桥接；其余 15 个模型未跑指纹。
- **下一步**：在 magpie 退出旧 comate 账号，点登录选「浏览器一键登录（推荐，自动带 Cookie 与积分）」。
- **输出上限**：上游模型列表只给 `maxContextWindow`，不给输出上限；`limit.output` 不写、不猜。
- **目录快照**：静态兜底是 2026-12-18 的 16 个公开模型（18 条上游行去重）；账号真实目录以登录后 `/api/v2/api/models/available`
  为准，快照不跟随线上自动更新。
- **会话复用**：只在进程内存（TTL 30 分钟、最多 200 条），按消息链哈希续轮；不做跨进程持久化，也不支持
  `rollbackMessageId` / 服务端压缩（`/v1/compress`）。
- **图片**：只接受本轮最后一条 user 消息里的 `data:` 图片并上传为 `IMAGE` 上下文；不下载远程图片 URL；
  上传失败静默丢弃该图。
- **上游参数**：`execute` 不接受 `temperature` / `top_p` / `max_tokens`，插件不发也不声明这些能力
  （`capabilities.temperature: false`）；`reasoning` 只在模型 `supportThinking` 为真且有档位 / 可切换时控制。
- **登录方式**：未移植自动复用本机 Comate / 搭子桌面端凭据与 `refresh` 钩子；登录入口只保留浏览器一键登录
  （受控窗口直开百度登录页，自动抓 Cookie + License、补控制台 Cookie 并关窗）。粘贴 License、粘贴网页 Cookie、
  官网设备授权三个入口已移除。
- **凭据边界**：只有百度 Cookie 才能读积分卡片与做每日积分；License-only 账号 `usage` 返回空窗口不报错、
  `checkin` 返回 `ineligible` 且不发请求。Cookie 多用途（换 License、积分卡片、搭子每日积分），过期后只标
  `signIn: expired`，不自动续期。
- **其它上游能力**：未接入 `/v2/execute-sync`、旧 `/api/v2/api/generate` 与
  账号管理等接口；
  未做“欢迎/推荐”类附加动作。
