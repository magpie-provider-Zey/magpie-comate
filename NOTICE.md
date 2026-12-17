# NOTICE

本仓库是面向 magpie / OpenCode 的非官方插件 `magpie-comate`（文心快码 Comate 供应商）。
仓库自身以 MIT 许可发布，版权 `Copyright (c) 2026 magpie-provider-Zey`，完整正文见 [LICENSE](LICENSE)。
以下是第三方来源、各自许可与逐文件改动说明；各项目版权归原作者所有，按 MIT 或原许可使用。

## httpdone/magpie-comate（MIT）

- 仓库：https://github.com/httpdone/magpie-comate
- 许可：MIT；版权 `Copyright (c) 2026 Yuri Liu`
- 参考文件：该仓库的 `PROTOCOL.md`（Comate SaaS 协议笔记）与附带实现。
- 吸收/改写内容：
  - `src/toolcalls.mjs`：改编自该仓库的 `lib/toolcalls.mjs`（XML 工具调用流式提取、多格式容错与
    `dropped` 上报逻辑），按本插件的工具桥与错误结构接入。
  - `src/translate.mjs`：协议翻译思路来自该仓库的 `translate.mjs`（系统提示 + 工具清单拼成
    `systemReminder`、把 OpenAI `messages` 渲染为 Comate `query` 与 `<tool_result>`、虚拟 MCP 服务器
    `client_tools` 与 `use_mcp_tool` 映射、原生工具事件收集）。
  - `src/sessions.mjs`：会话复用思路来自该仓库的 `sessions.mjs`（按消息链哈希识别续轮、只发增量
    `query` 与 `toolUseResults`、claim-on-use）。
  - `src/handler.mjs`、`src/models.mjs`：轮次编排、XML/MCP 工具桥、图片上传与 `profileOf` /
    思考档位解析按该仓库实现改写为 magpie 插件形式；模型公开 id、目录缓存、错误分类与脱敏为本仓库新增。

## DaBinBinah/baidu-comate-bridge（MIT）

- 仓库：https://github.com/DaBinBinah/baidu-comate-bridge
- 许可：MIT，版权归原作者所有。
- 参考文件：`comate-auth.mjs` 及其配套 `comate-client.mjs` / `comate-usage.mjs`。
- 吸收/改写内容：
  - `src/auth.mjs`：官网设备授权三步流程（打开 `/zh/login?track=COMATE_CLI&clientId=<uuid>&device=<label>` →
    轮询 `/api/client/generate/token` → 用 `token` 头请求 `/api/client/key` 换取 License）、
    Cookie 登录页与 License 页面地址、Cookie 字符串解析与 `BDUSS` 检查参考其 `comate-auth.mjs`，改写为
    本插件登录方法与错误结构。
  - `src/usage.mjs`：积分卡片读取 `/api/user/agent/balance` 的四桶（席位/增购/赠送/独立积分包）与
    `seatPointsNextUpdate` 处理思路参考其 `comate-usage.mjs`；缓存、单飞与格式化为本仓库改写。

## magpie-dumate-plus（本组织插件，MIT）

- 仓库：https://github.com/MYCF711/magpie-dumate-plus
- 许可：MIT；版权 `Copyright (c) 2026 MYCF711`
- 吸收/移植内容：
  - `src/dumate/**`：从该插件的 `src/` 整体移植（百度搭子 DuMate 每日积分流水线：新号福利、双端签到、
    零成本任务、抽奖与补抽、虚拟/本机设备 ID、console token、cookie/csrf 工具与状态存储）。
    本仓库在 `index.mjs` 中接入积分流水线与 `risk/**` 风控心跳。`src/dumate/context.mjs`
    内的厂商字面量与原插件一致。
  - `scripts/check-error-codes.mjs`、`scripts/check-ua.mjs`、`scripts/privacy-scan.mjs`：逐字携带
    自该插件/其脚手架（MIT）。
  - `README.md`、`ERROR-CODES.md` 的结构参考该插件的 `README-TEMPLATE.md` 与 `ERROR-CODES.md`（MIT）。
- 官方依赖文件：`vendor/device_info.node` 为百度 DuMate 官方客户端原样副本（137,688 字节，版权归百度
  所有，**不属于**本项目的 MIT 许可范围），经 `magpie-dumate-plus` 原样移植，仅用于与本机官方客户端
  设备指纹保持兼容；请勿修改或再分发。
  `vendor/banti/banti_500d9b9f70.js`（192,543 字节）与 `vendor/banti/banti_5509821d85.js`（187,594 字节）
  同为百度 DuMate 官方客户端风控 SDK（banti）原样副本，版权归百度所有、**不属于**本项目的 MIT 许可范围，
  由 `magpie-dumate-plus` 原样移植，仅用于风控心跳（`risk_beacon`）与 `riskContext`；三个文件的 SHA-256
  见 `vendor/SHA256SUMS.txt`，与原插件一致；请勿修改或再分发。
- 风控接入：`src/dumate/risk/**` 已在 `index.mjs` 接入；`src/dumate/risk/sdk-loader.mjs` 的仓库根路径
  改为向上查找 `package.json`（本仓库目录层级比原插件多一层 `dumate/`）。

## 官方 Comate 客户端（仅协议观察）

Comate SaaS 协议结论来自对公开分发客户端的观察（不随包携带官方代码）：

- npm `@comate/comatecli` 2.0.0 与 `@comate/zulu` 1.7.x：Zulu agent 的客户端身份
  （`ide: zulucli`、`pluginVersion: 4.13.0`）、`/v2/conversation` / `/v2/task` / `/v2/execute` 参数、
  思考开关与档位用法、会话复用方式。
- Open VSX `BaiduComate.comate` 4.8.0：`maxContextWindow` 单位（K tokens）、`ratio` 倍率、模型目录字段
  与 `thinkingConfig.switchable` / `effortConfig` 的读取方式。

## 声明

本插件为非官方插件，与百度 / 文心快码 Comate 没有隶属或合作关系。上游协议随时可能变化，使用风险自负。
真实 License、Cookie 与账号数据只保存在 magpie 自己的配置目录，仓库、日志与测试不保存明文凭据。
