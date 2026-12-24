# Changelog

## 0.1.2 — 未发布（2026-12-24 模型 id 排查）

- **模型 id 映射核对**：内置 16 个公开 id 与发往上游的 raw `modelId`（`api.id` / `apiId` / `modelKey`）逐条一致；3426 实发非流式与流式 200，无 OfficeAce 式旧裸 id 映射。
- **报错带模型归属**：聊天错误体 `error` 增加 `model`（公开 id）与 `upstreamModel`（实际发往上游的 raw `modelId`），响应头加 `x-magpie-error-model`（raw `modelId`）；流式 `error` 帧同步；本地 404、上游 4xx/5xx、本地冷却 429、取消都带。
- **静态兜底 ernie 看图位对齐**：2026-12-24 账号实时目录 `ernie-5.5-flash-preview` 的 `supportImage` 为 false，`STATIC_MODELS_RAW` 同步为 false（README / docs 计数同步）。
- **未验证**：上游真实 400/404/429 响应的新字段（离线测试覆盖）；GUI 目检。

## 0.1.2 — 未发布（2026-12-21 额度路由修正）

- **MCP / skill 名称匹配放宽大小写与标点**：`src/translate.mjs` 新增导出 `normToolName`（小写 + 去非字母数字），`mapNativeCall` 用它识别 `use_mcp_tool`，`UseMcpTool` / `use-mcp-tool` 同样映射并继续按 schema 纠偏；`src/handler.mjs` 的 `skill` 分支也按同一口径识别工具名与 `client_tools` 服务器名（`Skill` / `Client-Tools` 仍回工具清单文本）。新增 `tests/unit/translate.test.mjs` 与 `tests/unit/handler.test.mjs` 用例。
- **流式拆分器尾部保留改由 OPENERS 派生**：`src/toolcalls.mjs` 的 `holdTail` 不再写死 24 字符，改为 `MAX_OPENER_LEN`（OPENERS 最长项与 ``` 围栏 3）；补 `tests/unit/toolcalls.test.mjs` 回归用例，长属性 `<tool_call id=...>` 在任意切分点与逐字符输入下都不泄漏半截标记为正文，流结束时全部放出。
- **未验证**：本轮改动只跑离线单测与 `node scripts/check.mjs`；真机聊天与 `mcp_tool_mode` 未复测。

- **工具参数按 schema 纠偏（issue #1）**：`src/toolcalls.mjs` 新增 `coerceArgs` / `coerceValue` / `matchesSchemaType`；`createToolCallSplitter` 的 `finish()` 统一把模型写成字符串的非字符串参数（如数组 `"[\"shell\"]"`、整数 `"15000"`、布尔 `"true"`、对象 `"{\"a\":1}"`）按工具 `parameters` 还原，覆盖 `<arguments>`、`<parameter>`、纯 JSON、包装器、DeepSeek token、```json 围栏全部解析路径；`src/translate.mjs` 的 `mapNativeCall`（`use_mcp_tool` 与直接命中）同样纠偏。只在解析结果满足声明的类型时替换，string 字段、坏 JSON、无 `type` schema、未知工具与额外字段保持原样，不增删 key、不补默认值。

- **签到误报整号登录失效**：console 端已领到积分、仅 web 端（`dumate.baidu.com` 或备用 `www.dumate.cn`）报过期时，`routine` 不再写 `checkin.signIn = "expired"`，宿主不会把账号标成需重新登录；只有双端都没领到且报过期才下发 `expired`。
- **备用 web host 先看 Cookie 域**：Cookie 域不覆盖 `www.dumate.cn` 时该 host 直接跳过，不再发一个必然 401「登录已经过期」的请求。
- **额度读成功不再回 `signIn: "kept"`**：`usage` 成功、非登录类失败和无 Cookie 时都不带 `signIn` 字段，宿主在成功读额度时按成功口径清除旧的 lapsed 标记。
- **新增测试**：`tests/unit/checkin-signin.test.mjs` 覆盖单侧过期不升级、双端过期才升级、备用 host 跳过。

- **零积分账号不再冒充满额参与路由**：`formatUsage` 在总积分为 0 时把窗口 `used` 从 0 改为 100，卡片仍显示「0 积分」，宿主按已用尽排在最后。
- **DuMate 主池 amount 改为已用积分**：`src/dumate/usage.mjs` 此前把 `remaining` 写进 `amount`，与宿主「amount=已用量」口径相反；现改为 `amount: used`，并新增 `tests/unit/dumate-usage.test.mjs`。

## 0.1.1 — 未发布（2026-12-18 迭代）

- **登录页直开（傻瓜式）**：浏览器一键登录直接打开百度账号登录页
  `https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser`（不带 `from=oa_dumate`，
  页面没有百度搭子品牌，也不会跳到搭子站点）。
- **只保留一个登录入口**：按 Zey 要求移除「粘贴 Comate License」「粘贴百度网页 Cookie」「官网设备授权」三个按钮，
  `auth.methods` 只剩「浏览器一键登录（推荐，自动带 Cookie 与积分）」；`check.mjs` 断言 methods 恰好 1 个；
  `createDeviceLogin` 仍在 `auth.mjs` 保留导出与单测。
- **倍率扣费核对（真机实测）**：同一随机长 prompt 三条 DeepSeek raw 行的 `giftPoints.usedPoints` 增量
  1.25 / 1.23 / 1.24 分；短 prompt 均 0.12–0.13 分——标称 0.3x / 1x 没有体现在扣费上，保留标签最低的
  `deepseek-v4.1-flash-1214`，`deepseek-v4-flash` 与 `deepseek-v4-pro` 隐藏。
- **登录一次拿齐两套 Cookie**：`login.bce.baidu.com` 登录页自己写入 `BDUSS` + `bce-sessionid` /
  `bce-user-info` / `bce-login-accountid` 再回跳 Comate；`browserCookieLogin` 等两套 Cookie 齐了（最多多等
  25 秒，拿不到控制台 Cookie 也不阻塞 Comate 登录）才抓取，不再做登录后的二次跳转（上一版曾跳去带搭子品牌的
  `from=oa_dumate` 登录页，已去掉）。
- **风控心跳**：接入 `src/dumate/risk/**` 与官方 banti SDK 原件（`vendor/banti/*.js`，SHA-256 见
  `vendor/SHA256SUMS.txt`）；`sdk-loader` / `decode-tool` 的仓库根改为向上找 `package.json`（兼容本仓库多一层
  `dumate/`）。新增选项 `risk_beacon`（默认开），签到成功路径 fire-and-forget，每账号每小时一轮、8 秒超时。
- **登录收尾**：浏览器一键登录成功后 best-effort 跑一次
  `routine.runAccountRoutine(creds, { isLogin: true })`，失败不阻塞登录。
- **测试**：新增 browser-login 的控制台 SSO 与 `onSuccess` 用例、options/security
  契约同步（6 个选项）；`node --test` 104/104 通过。
- **已验收（真机，2026-12-18）**：一键登录扫码后 61 个 Cookie（含 `BDUSS` / `bce-sessionid` / `bce-login-accountid` /
  `bce-user-info`），自动关窗；`GET /api/dumate/user/info` 200 / code 0；3426 `/v1/models` 200（16 个 comate 模型）。
- **任务代答模型失效已修（2026-12-18 真机）**：`tasks` 失败 4 条的原因是任务代答用的 `deepseek-v41-flash` 已不在 DuMate 网关 `/models` 列表里，`chat/completions` 返回 403 `model_access_denied`。改用 `qwen3.5-27b`（在列、非思考档、短代答 `usedPoints` 增量 0.00）；重跑任务步骤：4 条 QUERY_INPUT 全部完成（+100 积分、+4 抽奖次数），抽奖 4 次各中 10 积分，失败 0。
- **登录触发的流水线（2026-12-18 真机）**：`checkin` 双端签到 claimed（streak 15，今日已领取）。
- **未验证**：风控心跳出站；`check-ua` 对 `src/browser-login.mjs` 有 1 条 warning（不是 HTTP UA 头）。

## 0.1.0 — 2026-12-18

首个版本：把百度文心快码 Comate（文心快码 SaaS 的 Zulu agent 协议）接进 magpie / OpenCode，
并保留从组织内插件移植的搭子每日积分流水线。

### 改了什么

- **模型目录与公开 id**（`src/models.mjs`、`src/catalog.mjs`）：登录后拉
  `GET /api/v2/api/models/available`，按账号缓存（TTL 10 分钟、last-good 60 分钟、上限 8、single-flight、
  失败不缓存、stale-while-revalidate）；`STATIC_MODELS_RAW` 内置 2026-12-18 的 **18 条上游行** 兜底快照
  （公开列表 16 个模型）。
  公开 id 默认由 `displayName` 生成干净 slug，指纹核对过的行由 `VERIFIED_MODELS` 覆盖；`api.id` / `apiId`
  与发给上游的 `modelKey` 保留带部署后缀的 raw `modelId`，碰撞回退 `rawBase` / `-2`；请求可按公开 id、
  raw id、rawBase 查找；过滤禁用 / 不可用 / `COMATE_DEFAULT_MODE` 条目，过滤为空回退原表。
- **DeepSeek 指纹对齐 + 去重（公开 id + 显示名 + 回显）**：模型实验室 3489 实测（2026-12-18，每模型 3 样本，
  `decision: scored`、`verified: true`、`mismatch: false`）上游标注为 `Deepseek V4 Flash` / `V4 Pro` /
  `V4.1 Flash` 的三条目录行全部是 **`deepseek-v4.1-flash-1214`**（confidence 0.9977 / 0.9940 / 0.9999）。
  三条同底模、倍率却标 0.3x / 1x：只保留最便宜的 canonical 行（raw `deepseek-v4.1-flash`，0.3x、支持看图与
  思考档），`VERIFIED_MODELS` 按完整 raw `modelId` 钉住：公开 id 为 `deepseek-v4.1-flash-1214`、显示名
  `DeepSeek V4.1 Flash 1214`；`/v1/models`、响应 `model` 回显、usage `served` 同步对齐；`DROPPED_MODELS`
  把另外两条（`deepseek-v4-flash`、`deepseek-v4-pro`）从公开列表和 `findRawModel` 移除。上游换部署哈希时
  覆盖自动失效，需重跑指纹。公开列表 16 个模型（18 条上游行去重）。
- **上下文归一与 1M / K tag**：`maxContextWindow`（K）`× 1000`；`>= 1,000,000` 统一写
  `limit.context = 1,000,000` 且不写 tag；`< 1M` 保留真实值并带 `Math.round(ctx/1000)+"K"` tag，和已有
  `tag` 合并为 `K值 · 原tag`，总长 ≤16 UTF-16 单元、按码点截断不拆代理对；输出上限未声明，不写
  `limit.output`。思考档从 `effortConfig.levels` / `defaultLevel` / `thinkingConfig.switchable` 生成
  `variants` 并按请求截断，不从模型名猜测。
- **对话与流式**（`src/comate.mjs`、`src/handler.mjs`、`src/translate.mjs`、`src/echo.mjs`）：
  Zulu agent 的 `/v2/conversation`、`/v2/task`、`/v2/execute`（SSE）与 `/v1/file/upload`；
  SSE 解析跨 chunk / CRLF / 注释 / 多行 data，非 JSON 帧报错不静默丢弃；输出 OpenAI `chat.completion`
  与 `chat.completion.chunk`，响应 `model` 恒为请求的公开 id，`reasoning_content` ↔ `reasoning` 双写，
  `stream_options.include_usage` 用量帧，`[DONE]` 收尾；首事件预读让输出前错误拿到正确 HTTP 状态码，
  流中错误发 `errorFrame` + `[DONE]` 关闭；响应头 60 秒、流空闲 300 秒、非流式总超时 600 秒；
  图片按 `data:` URL 上传为 `IMAGE` 上下文（仅本轮最后一条 user 消息，上传失败丢图不丢轮次）。
- **工具桥与会话复用**（`src/toolcalls.mjs`、`src/translate.mjs`、`src/sessions.mjs`）：默认 XML
  `tool_call_call` 约定并容错 `<tool_call>` / `<invoke>` / DeepSeek 特殊 token / DSML / ```json 围栏；
  实验 `mcp_tool_mode` 把客户端工具暴露为虚拟 MCP 服务器 `client_tools`，映射 `use_mcp_tool` 返回
  `tool_calls`；原生 `FUNCTION_CALL_*` 事件收集并映射，内部函数回 `toolUseResults`，一次请求最多 3 轮；
  会话复用按消息链哈希识别续轮只发增量、claim-on-use 内存缓存（30 分钟 TTL、200 条），复用失效且
  无输出时回退新建会话。
- **错误分类 + 脱敏**（`src/errors.mjs`、`src/redact.mjs`）：12 个冻结 code（`sign_in_required`、
  `session_expired`、`audit_blocked`、`invalid_request`、`model_not_found`、`concurrency_conflict`、
  `rate_limited`、`upstream_unavailable`、`upstream_timeout`、`upstream_error`、`internal_error`、
  `not_implemented`）；`classifyUpstream` 把上游 status / 业务码 / 文案归到词表，中文 `hint`；
  错误体与流式帧带 `message/type/code/status/hint`；429 写 `retry-after`，403/402 写
  `x-magpie-sign-in: kept`；404 只给模型、不支持端点 501、超时 503/504、`internal_error` 与
  `upstream_error` 分开；`redactText` 做精确秘密替换（License / Cookie）+ 正则兜底（JWT / Bearer /
  URL 密钥参数 / Cookie 头 / 常见 key=value / 手机号留后 4 位）+ 控制字符净化。
- **冷却与限速**（`src/cooldown.mjs`、`src/pacing.mjs`）：账号级冷却（429 按 `Retry-After`、缺省 60 秒；
  402 冷却 30 分钟；403 风控指数退避 30 秒起封顶 10 分钟；夹在 1 秒..30 分钟，成功清零；auth/model/
  permission 不冷却）；冷却期本地回 `429 rate_limited` + `retry-after` 不发上游；每账号 2 并发 /
  全局 4 / 起始间隔 500ms + 0..30% 抖动；`maxConcurrency: 2`。
- **积分卡片**（`src/usage.mjs`）：百度 Cookie 读 `GET /api/user/agent/balance`，四桶（席位 / 增购 /
  赠送 / 独立积分包）合成一个「积分」窗口 + `resetsAt`（`seatPointsNextUpdate` 北京时间）+ 余额 +
  套餐；成功缓存 60 秒、失败 5 秒、single-flight 与 stale-while-revalidate；无 Cookie（License-only）返回
  空窗口、不报错也不发请求。
- **搭子每日积分与 4 种登录**（`src/dumate/**`、`src/auth.mjs`、`src/browser-login.mjs`、`index.mjs`）：从
  `magpie-dumate-plus` 移植 `新号福利 → 双端签到 → 零成本任务 → 抽奖 → 补抽` 流水线（需要百度 Cookie；
  License-only `checkin` 返回 `ineligible` 且不发请求）。登录方式：
  1. **浏览器一键登录（推荐）**：插件开隔离的受控 Chromium 到 `comate.baidu.com/zh/user`，用户登录百度账号后
     自动拿到全部 Cookie（含 `BDUSS`）→ `/api/user` 换 License 并校验 → License + Cookie 一起存 → 窗口自动关闭；
     一次登录即同时具备聊天、积分卡片和搭子每日积分；
  2. 粘贴 License（仅聊天，`/api/key/valid` 校验）；
  3. 粘贴百度网页 Cookie（手动备选，`BDUSS` → `/api/user` 换 License）；
  4. 官网设备授权（仅聊天，受控 Chromium 打开 `/zh/login?track=COMATE_CLI` → 轮询
     `/api/client/generate/token` → `/api/client/key`，成功后自动关窗）。
  5 个插件选项（`session_reuse`、`mcp_tool_mode`、`auto_tasks`、`auto_draw`、`device_mode`）在 `package.json`
  与 `auth.options` 同时声明并实时读取。
- **文档**：`README.md`、`CHANGELOG.md`、`NOTICE.md`、`PROVENANCE.md`、`AGENTS.md`、`ERROR-CODES.md`、
  `LICENSE`、`docs/protocol.md`、`docs/parity.md`、`assets/icon.svg` 落盘；README 含 16 模型表（18 条上游行
  去重；由 `STATIC_MODELS_RAW` 用 node 脚本导出）、安装与测试命令、已知限制与参考源。

### 怎么验证

- 离线（2026-12-18 本机实跑）：`node --test` 98 个用例全过（98 pass / 0 fail，全部 mock，不联网）；
  `node scripts/check.mjs` exit 0（✓ 形状检查通过）；`node scripts/doctor.mjs` exit 0（`ok: true`，
  `staticCount: 18`）；`node scripts/probe-live.mjs` dry-run exit 0（不发网络请求）；
  `node scripts/check-error-codes.mjs .` exit 0；`node scripts/check-ua.mjs .` exit 0；
  `node scripts/privacy-scan.mjs` PASS（0 处）。以上是离线 / mock 档证据。
- DeepSeek 版本指纹（2026-12-18，模型实验室 3489，每模型 3 样本）：
  `comate/deepseek-v4-flash` → `deepseek-v4.1-flash-1214`（p=0.9977）、`comate/deepseek-v4-pro` →
  `deepseek-v4.1-flash-1214`（p=0.9940）、`comate/deepseek-v4.1-flash` → `deepseek-v4.1-flash-1214`（p=0.9999），
  均 `decision: scored`、`verified: true`、`mismatch: false`；run id 见 README「版本指纹对齐」。
- 真实 3426 链路（2026-12-18，Zey 设备授权登录后实测）：`/v1/models` 列出 `comate/*` 模型（当时 18 个，
  去重后 16 个）；
  非流式（`comate/deepseek-v4.1-flash`）200，内容「收到」，reasoning 双写，`usage` 含
  `prompt_tokens_details.cached_tokens`；流式（`comate/glm-5.4`）200，chunk `model` 回显请求公开 id，
  有 reasoning delta 与 `[DONE]`；`usage.jsonl` 记录 `provider: comate`、`served: glm-5.4`。
- 指纹对齐后重载复测（2026-12-18）：3426 `/v1/models` 的 3 个 DeepSeek 条目显示为
  `comate/deepseek-v4.1-flash-1214-v4-flash` / `-v4-pro` / `comate/deepseek-v4.1-flash-1214` 及对齐后的显示名；
  非流式与流式请求 `comate/deepseek-v4.1-flash-1214` 均 200，`model` 与 `x-magpie-model` 回显
  `comate/deepseek-v4.1-flash-1214`，`usage.jsonl` 的 `served` 为 `deepseek-v4.1-flash-1214`。
  旧别名 `comate/deepseek-v4-pro` 仍能解析，usage `served` 为 `deepseek-v4.1-flash-1214-v4-pro`
  （3426 外层的 `model` 字段按请求字符串回显，插件内回显是新公开 id）。
- 真实 Comate 上游（线下探针，非 3426 路径）：用临时探测脚本加载本插件钩子、以真实账号跑通
  `provider.models` 返回 18 个模型、`usage` 积分卡片、非流式与流式聊天、会话复用；该次账号凭据未写入
  本插件的 magpie 登录条目。
- 已安装到本机 magpie（2026-12-18）：`plugins.json` 加本地路径 spec 后重载 gateway；
  `plugin-loaded.json` 列出 `comate`（40 个文件），登录前 `magpie plugin list --json` 的 provider `comate`：
  `signedIn: false`、`models: 18`、`usage: true`、`checkin: true`、5 个 options。
- 登录前 3426 探测记录：`/v1/models` 不列 comate，`POST /v1/chat/completions`
  （`model: comate/deepseek-v4.1-flash`）返回 `404 magpie knows no model`；设备授权登录后上面的
  「真实 3426 链路」与「指纹对齐后重载复测」两条已通过。
- 静态核对：对照 `src/` 源码与 `package.json` 导出 18 个模型的公开 id / 显示名 / 上下文 / tag /
  倍率 / 看图 / 思考档；对照 `src/errors.mjs` 核对 12 个 code、hint、`classifyUpstream` 与
  `errorResponseOf`；对照 `docs/protocol.md` 与 `CLIENT.pluginVersion = 4.13.0`。
- 参考源核对：阅读 `httpdone/magpie-comate` 的 `PROTOCOL.md` 与参考实现、`DaBinBinah/baidu-comate-bridge`
  的 `comate-auth.mjs` 等文件、`magpie-dumate-plus` 的协议/许可说明与 `scripts/`，用于 `NOTICE.md` 与
  `docs/parity.md`。

### 未验证

- 新显示名在桌面 UI 里的目检未复核（设备授权登录后看到的是旧上游名；对齐后的名字需在客户端/桌面刷新模型列表后确认）。
- 真实百度 Cookie 登录（magpie 侧）、真实搭子签到 / 任务 / 抽奖未验证；积分卡片在 License 登录下按设计提示
  切换到「粘贴百度网页 Cookie（解锁积分卡片与每日积分）」。
- 真实上游 SSE 长流、超时与取消路径、冷却与节流只在代码与 mock 层面核对，未真机压测。
- `mcp_tool_mode` 实验桥接、图片上传、会话复用回退未真机验证。
- 只有 DeepSeek 三条上游行做了模型实验室指纹；其余 15 个模型未跑指纹，仍用上游显示名。
- 浏览器一键登录、官网设备授权的受控窗口在真机点击下的完整流程未由 Zey 实测（mock 测试覆盖，本机找到 Edge）。
- 真实搭子签到 / 任务 / 抽奖未验证；浏览器登录拿到的 Cookie 是否一次齐全（`BDUSS` + console 需要的
  `bce-sessionid`）待真机登录后确认。
- 上游模型目录快照（2026-12-18 的 18 条上游行，公开 16 个模型）以外的账号差异未核对；输出上限上游未声明。

## 未发布

- 后续版本记录在此之上追加；发版流程与待办见 `PROVENANCE.md` 与 `docs/parity.md` 的未做项。
