# AGENTS.md —— 给 AI / 贡献者的简报

这个仓库只做一件事：把百度文心快码（Comate）的 Zulu agent 协议接进 magpie / OpenCode 的 `comate` 供应商，
并保留从 `magpie-dumate-plus` 移植的搭子每日积分流水线。改前先读 `docs/protocol.md` 与 `docs/parity.md`。

## 常用命令

```bash
node --test                        # 离线测试（package.json: npm test）
node scripts/check.mjs             # 形状 / 选项 / 文档事实 / 敏感模式（npm run check）
node scripts/doctor.mjs            # 只读体检（npm run doctor）
node scripts/probe-live.mjs        # 真机探测，默认 dry-run，经 3426 shim（npm run probe）
node scripts/check-error-codes.mjs .
node scripts/check-ua.mjs .
node scripts/privacy-scan.mjs
```

> 2026-12-18 实跑状态：`node --test` 104/104 通过（离线 mock）；`check` / `doctor` / `probe` dry-run 与
> `check-error-codes.mjs`、`check-ua.mjs`、`privacy-scan.mjs` 均 exit 0（check-ua 1 条 warning：browser-login 的受控导航不做 HTTP UA 头）。插件已装入本机 magpie，
> Zey 登录后 `signedIn: true`（16 个公开模型）；3426 `/v1/models`、非流式、流式、回显与 usage
> `served` 实测通过；DeepSeek 按指纹保留最便宜的 `deepseek-v4.1-flash-1214` 一条。

## 模块地图

| 文件 | 管什么 |
|---|---|
| `index.mjs` | 钩子装配：`config` / 1 个登录入口（浏览器一键登录） / `loader.fetch` 拦截 `/models` 与 `/chat/completions` / `usage` / `checkin` / `provider.models` / `auth.options`，以及搭子流水线的风控心跳与登录收尾。协议细节不放这里。 |
| `src/constants.mjs` | `HOST` / `BASE` / `CLIENT`（`pluginVersion = 4.13.0`）/ UA / 超时 / TTL / 冷却 / 图标等固定字面量，文档与测试都指向它。 |
| `src/errors.mjs` | 12 个冻结 `CODES`、`HINTS`、`errorTypeOf`、`errorBody` / `errorResponse`、`errorFrame`、`retryAfterMsOf`、`classifyUpstream`。 |
| `src/models.mjs` | `profileOf` / `modelEntry` / `entriesOf`：公开 id、上下文归一、K tag、effort、图片、`STATIC_MODELS_RAW`（18 条）与 `findRawModel`。 |
| `src/catalog.mjs` | 账号目录缓存：TTL 10 分钟、last-good 60 分钟、上限 8、single-flight、stale-while-revalidate、失败不缓存、哈希键。 |
| `src/comate.mjs` | 唯一上游 HTTP 出口：鉴权头、`validate`、`listModels`、会话 / 任务、`uploadFile`、`buildExecuteBody`、`execute` SSE、超时与 `ComateError`。 |
| `src/auth.mjs` | 浏览器一键登录（百度登录页直开）、Cookie 换 License、License 校验、`successOf`、脱敏后的 `uid` / `accountKeyOf`；受控窗口在 `src/browser-login.mjs`。设备授权三步（`createDeviceLogin`）保留导出与单测，但不在 `auth.methods` 暴露。 |
| `src/usage.mjs` | 积分卡片：`/api/user/agent/balance` 四桶 → 一个「积分」窗口 + `resetsAt` + 余额；缓存 60s / 失败 5s；后台单飞刷新。 |
| `src/options.mjs` | 6 个布尔选项的声明与默认值；`optionBool` 使用点实时读 `ctx.magpie.option("comate", key)`。 |
| `src/sessions.mjs` | 会话复用：消息链哈希、增量 `buildDelta`、claim-on-use 内存 store（TTL 30 分钟、200 条）。 |
| `src/translate.mjs` | OpenAI ⇄ Comate 翻译：`buildSystemReminder`、`buildQuery`、工具桥（XML / 虚拟 MCP）、图片收集、原生工具事件收集。 |
| `src/toolcalls.mjs` | 流式 XML / DSML / DeepSeek 特殊 token / ```json 围栏工具调用提取与 `dropped` 上报（改编自 httpdone/magpie-comate）。 |
| `src/handler.mjs` | 一次 Chat Completions 请求的完整流程：目录查找 → 冷却 → 节流 → `runTurn` → 非流式 / SSE 输出；`errorResponseOf`。 |
| `src/echo.mjs` | `withDualReasoning`（`reasoning_content` ↔ `reasoning`）、`addUsage`、`toOpenAIUsage`。 |
| `src/redact.mjs` | 唯一脱敏出口：精确秘密 + JWT / Bearer / URL 密钥 / Cookie 头 / KV / 手机号 + 控制字符净化。 |
| `src/cooldown.mjs` | 账号级冷却（429 / 402 / 403 风控指数退避，成功清零）。 |
| `src/pacing.mjs` | 账号 / 全局并发上限与起始间隔抖动闸。 |
| `src/dumate/**` | 从 `magpie-dumate-plus` 移植的搭子每日积分流水线（`checkin` / `routine` / `tasks` / `newuser-benefit` / `device` / `token` / `console-api` / `cookie` / `credential` / `risk` 等；风控心跳已接入 `index.mjs`）。 |
| `vendor/device_info.node`、`vendor/banti/*.js` | 百度官方设备指纹 addon 与风控 SDK 原件（原样携带，版权归百度，非 MIT；勿改；SHA-256 见 `vendor/SHA256SUMS.txt`）。 |
| `scripts/` | `check-error-codes.mjs` / `check-ua.mjs` / `privacy-scan.mjs` / `check.mjs` / `doctor.mjs` / `probe-live.mjs`。 |
| `docs/` | `protocol.md`（协议事实）、`parity.md`（对照与未做项）。 |
| `tests/` | `tests/unit/*.test.mjs` 与 `tests/contract/*.test.mjs` 离线单元 / 契约测试（104 个用例，2026-12-18 实跑全过）。 |

## 要守的坑

1. **公开 id vs `api.id`**：`modelId` 带部署后缀（`_<hash>`），只能放在 `api.id` / `apiId` / 发给上游的
   `modelKey`。公开 id 默认是 `displayName` 的干净 slug（`slugOf`），指纹核对过的行由 `VERIFIED_MODELS`
   按完整 raw `modelId` 覆盖公开 id 与显示名（当前是三条 DeepSeek 行 → `deepseek-v4.1-flash-1214*`）；
   冲突回退 `rawBase` 或 `-2`；显示名缺公开 id 字母数字时追加 id。`findRawModel` 要兼容公开 id、raw id、
   rawBase（小写比较）。响应 `model` 永远写公开 id，不能把 raw 暴露给宿主。上游换部署哈希后指纹覆盖失效
   （回落到上游名），要重跑模型实验室 3489 指纹再改 `VERIFIED_MODELS`。
2. **1M / K tag**：`maxContextWindow` 是 K token（×1000）。`>= 1,000,000` 统一写 `limit.context = 1,000,000`
   且不写上下文 tag；`< 1M` 保留真实值并写 `Math.round(ctx/1000) + "K"`。合并已有 tag 为 `K值 · 原tag`，
   总长 ≤16 UTF-16 单元，按码点截断不拆代理对（`clipTag` / `mergeModelTag`）。**不写 `limit.output`**，
   上游没声明；不从模型名猜参数；`free` 不从 `rate === 0` 反推。
3. **回显与推理**：handler 的 JSON 与 SSE 都用请求解析出的 `publicId`（`model: publicId`），不要透传上游
   任何回显值；reasoning 必须双写 `reasoning_content` 和 `reasoning`（`withDualReasoning`），已有不同值时
   不覆盖；`[DONE]` 必须收尾，流式错误发 `errorFrame` 后再补 `[DONE]` 关闭。
4. **错误码**：只用 `src/errors.mjs` 的 12 个 code；`classifyUpstream` 顺序不能乱（429/RATE_RE 在 403 之前）。
   404 只给 `model_not_found`，不支持端点用 501 `not_implemented`，超时 503/504，`internal_error` 与
   `upstream_error` 分开。每个出口同时带 HTTP status、`error.code`、`error.status`、有信息量的
   `error.message` 与 `hint`。模型解析成功后的错误都带 `error.model`（公开 id）、`error.upstreamModel`
   （raw `modelId`）与响应头 `x-magpie-error-model`（raw `modelId`）。`errorResponseOf` 在 429 写
   `retry-after`，在 403/402 写 `x-magpie-sign-in: kept`。详见 `ERROR-CODES.md`。
5. **脱敏**：所有错误 / 日志 / 探测 / usage / checkin 文本都过 `src/redact.mjs` 或 `redactText(text, secrets)`；
   `secrets` 带上 License、Cookie 值或 Cookie 头。非法 JSON / SSE 帧只保留脱敏后的片段；控制字符压成空格。
   仓库、日志与测试不保存明文凭据；`uid` / 缓存键用 SHA-256 前缀，不用 License 明文。
6. **默认开关**：`session_reuse=true`、`mcp_tool_mode=false`、`auto_tasks=true`、`auto_draw=true`、
   `risk_beacon=true`、`device_mode=false`。6 个选项在 `package.json` 与 `auth.options` 必须同时声明，使用点实时读
   `ctx.magpie.option("comate", key)`，不能只在插件工厂读一次缓存。
7. **目录缓存**：`createCatalog` 是账号级单例（TTL 10 分钟 / last-good 60 分钟 / 最多 8 账号 / single-flight /
   失败不缓存 / stale-while-revalidate）；`config`、`provider.models`、`/models` 必须同源；未登录或失败回退
   `staticModels()`（16 条公开模型；18 条上游行去重）或 `catalog.peek` 旧表；auth 类错误在 `provider.models` 抛 `signIn: "expired"`。
8. **冷却与节流**：429 按 `Retry-After`（缺省 60s）、402 冷却 30 分钟、403 风控 30s×2^n 封顶 10 分钟，
   夹在 1s..30 分钟，成功清零；auth/model/permission 不冷却。冷却期内本地回 429 `rate_limited` +
   `retry-after`，不发上游。聊天与上游调用走 `pacing`（每账号 2 / 全局 4 / 起点间隔 500ms + 0..30% 抖动）；
   只读钩子（目录、usage）不走节流。
9. **Cookie 多用途**：百度 Cookie（必须含 `BDUSS`，浏览器一键登录自动拿到，或从 Network 复制）同时用于：
   `/api/user` 换 License、积分卡片 `/api/user/agent/balance`、搭子每日积分（console 需要 `bce-sessionid` 与
   `bce-user-info` 里的 csrftoken）。License-only 账号照常聊天，但 `usage` 返回空窗口不报错、`checkin` 返回
   `ineligible` 且不发请求。Cookie 过期标 `signIn: "expired"`，不自动续期。
10. **登录窗口自己开自己关**：唯一登录入口（浏览器一键登录）用
    `src/browser-login.mjs` 打开隔离的受控 Chromium（`opened: true`），初始页直接开
    `https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser`（不带 `from=oa_dumate`，
    无搭子品牌；登录页自带百度账号表单）。这个页面登录后自己写好 `BDUSS`（`.baidu.com`）与 `bce-sessionid`
    等（`.bce.baidu.com`）并回跳 `comate.baidu.com/zh/user`；`browserCookieLogin` 等两套 Cookie 都齐
    （最多多等 25 秒，拿不到也不阻塞）再交给 `onCapture`，成功/失败/取消都在 `finally` 里关窗。
    `onSuccess` 收尾跑一次流水线，失败不阻塞登录。
10. **协议常量单一来源**：`HOST` / `BASE` / `CLIENT`（`ide: zulucli`、`ideVersion: 1.7.16`、
    `pluginVersion: 4.13.0`、`agentId: 1`、`agentName: Zulu`、`agentVersion: 12`）/ UA / 超时 / TTL 全在
    `src/constants.mjs`。出站 UA 固定桌面 Chrome UA，绝不能发 `magpie/...` 或运行时默认 UA；
    `execute` 的 `modelKey` 用 raw `modelId`；`thinkingEnabled` / `effort` 只在模型对应配置存在时发送。
11. **工具桥**：默认 XML `tool_call_call` 文本约定；`mcp_tool_mode=true` 才用虚拟 MCP 服务器 `client_tools`
    （`hasMcp` + `skillInfos` + `use_mcp_tool` 映射）。Comate 内置 IDE 工具在 `systemReminder` 中禁用；
    一次请求最多 3 轮 `execute`；截断的 XML 调用先重试一次，仍失败才输出短提示。不要静默丢工具调用。
12. **图片与会话**：图片只取本轮最后一条 user 消息里的 `data:` URL，上传为 `IMAGE` 上下文；上传失败丢图
    不丢轮次；转录里图片位置保留 `[image]`。会话缓存只在内存（30 分钟 / 200 条），claim-on-use；
    续轮只用增量；复用失败且未产出输出时回退新建会话并发送完整 transcript。

## 上游与参考源

- 协议细节见 `docs/protocol.md`；第三方归属与逐文件改动见 `NOTICE.md`（httpdone/magpie-comate、
  DaBinBinah/baidu-comate-bridge、magpie-dumate-plus、官方 `@comate/comatecli` 2.0.0 /
  `@comate/zulu` 1.7.x / `BaiduComate.comate` 4.8.0）。
- 本仓库到 16 插件重做标准的差距与两个社区实现的对照见 `docs/parity.md`。
- 核心端点：`/api/key/valid/{license}`、`/api/v2/api/models/available`、
  `/api/aidevops/autocomate/rest/autowork/v2/{conversation,task,execute}`、`/api/user`、
  `/api/user/agent/balance`。

## 未做项 / 待办（0.1.0 写作时）

- 已接入：风控心跳（`src/dumate/risk/**` + `vendor/banti/*.js`，`risk_beacon` 默认开，签到成功路径 fire-and-forget）。
- 已跑（离线 / mock，2026-12-18）：`node --test` 104/104、`check.mjs`、`doctor.mjs`、`probe-live.mjs`
  dry-run、`check-error-codes.mjs`、`check-ua.mjs`、`privacy-scan.mjs` 全过。
- 已跑（真机，2026-12-18）：登录后 3426 `/v1/models` 16 个 comate 模型；非流式与流式 200，
  `model`/`x-magpie-model` 回显与 `usage.jsonl` 的 `served` 对齐；旧 DeepSeek 重复行已隐藏。
- 已跑（真机计费对账，2026-12-18）：三条 DeepSeek raw 行同随机长 prompt 的 `giftPoints.usedPoints` 增量
  1.25 / 1.23 / 1.24 分（0.3x / 1x / 0.3x），短 prompt 均 0.12–0.13 分；标称倍率未体现在扣费上，
  保留标签最低的 `deepseek-v4.1-flash-1214`；另两条隐藏。登录入口已按 Zey 要求只保留浏览器一键登录。
- 已验收（真机，2026-12-18）：浏览器一键登录扫码 → 约 18 秒后 61 个 Cookie（含 `BDUSS` / `bce-sessionid` /
  `bce-login-accountid` / `bce-user-info`）→ 自动关窗；`console.bce.baidu.com/api/dumate/user/info` 200 / code 0。
- 已修（真机，2026-12-18）：任务代答模型 `deepseek-v41-flash` 已下架（403 `model_access_denied`），改用 `qwen3.5-27b`；重跑 tasks：4 条全部完成（+100 积分、+4 抽奖，抽中 40 积分），失败 0。
- 未验证：真实搭子签到 / 任务 / 抽奖 / 风控心跳；真实上游长流与超时；`mcp_tool_mode`；其余 15 个模型未跑指纹。
- 下一步：在 magpie 退出旧 comate 账号后点登录选「浏览器一键登录（推荐，自动带 Cookie 与积分）」，登录
  百度账号，窗口自动关闭后看积分卡片与每日积分。
- 未做能力：输出上限不声明；目录快照 2026-12-18 的 16 个公开模型不自动跟随线上；会话不复用服务端压缩 /
  `rollbackMessageId`；远程图片 URL 不下载；未移植本机桌面端凭据导入 / Cookie refresh 钩子；
  未接入 `/v2/execute-sync` 与旧 `/api/v2/api/generate`。

## 本机安装与验收口径

- 安装：`magpie plugin add github:magpie-provider-Zey/magpie-comate`（私有仓库，需要 GitHub 授权）。
- 验收入口：插件改动后 `magpie plugin off/on` 重载；只读体检用 doctor；真机探测用 probe（默认 dry-run）；
  聊天只经 3426 shim，不直连 3425；不读、不打印、不提交任何 License / Cookie / 账号数据。
- 结论按证据标档：静态核对 / mock / 落盘 / 验收；未跑就写「未验证」，不要用推测冒充实测。
