#!/usr/bin/env node
// magpie-comate 形状检查（离线、只读、不联网、不写文件）
//
//   node scripts/check.mjs            # 检查当前仓库
//   node scripts/check.mjs <目录>      # 检查指定插件目录
//
// 退出码：0 = 合规；1 = 有不合规项。
// 自动检查 package / registry / 必需文件、入口钩子、选项同步、静态模型表与上下文规则、
// 源码卫生（本机路径 / 疑似 JWT / magpie/ UA 字面量），并集成 check-error-codes 与 check-ua。

import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { scanErrorCodes } from "./check-error-codes.mjs"
import { scanUserAgents } from "./check-ua.mjs"

export const REQUIRED_FILES = [
  "README.md",
  "ERROR-CODES.md",
  "CHANGELOG.md",
  "LICENSE",
  "NOTICE.md",
  "AGENTS.md",
  "PROVENANCE.md",
  "docs/protocol.md",
  "docs/parity.md",
  "assets/icon.svg",
]

const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u
const PROVIDER = "comate"
const EXPECTED_MODEL_COUNT = 16
const EXPECTED_RAW_MODEL_COUNT = 18
const EXPECTED_PLUGIN_VERSION = "4.13.0"

const alnumOf = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")

export function readJson(root, file) {
  try {
    return { value: JSON.parse(fs.readFileSync(path.join(root, file), "utf8")), error: "" }
  } catch (error) {
    return { value: null, error: `${file} 读不了：${error?.message ?? error}` }
  }
}

export function checkPackageShape(pkg) {
  const problems = []
  if (!pkg || typeof pkg !== "object") return ["package.json 不是合法对象"]
  if (!NPM_NAME.test(String(pkg.name ?? ""))) problems.push(`package.json name 不是 slug：${pkg.name}`)
  if (!pkg.version) problems.push("package.json 缺 version")
  if (pkg.type !== "module") problems.push('package.json type 必须是 "module"')
  if (!pkg.main) problems.push("package.json 缺 main")
  if (!pkg.exports) problems.push("package.json 缺 exports")
  if (!pkg.license) problems.push("package.json 缺 license")
  if (!pkg.engines?.node) problems.push("package.json 缺 engines.node")
  if (typeof pkg.magpie?.icon !== "string" || !pkg.magpie.icon.startsWith("data:image/")) {
    problems.push("package.json 缺 magpie.icon（需为 data:image/ 开头）")
  }
  const maxConcurrency = pkg.magpie?.maxConcurrency
  if (!Number.isInteger(maxConcurrency) || maxConcurrency <= 0) {
    problems.push("package.json magpie.maxConcurrency 必须是正整数")
  }
  const displayName = String(pkg.magpie?.name ?? "").trim()
  if (!displayName) problems.push("package.json magpie.name 为空")
  else if (!displayName.includes("Comate")) problems.push(`package.json magpie.name 应包含 "Comate"：${displayName}`)
  return problems
}

export function checkRegistry(registry, pkg) {
  const problems = []
  if (!registry || typeof registry !== "object") return ["registry-entry.json 不是合法对象"]
  if (registry.package !== pkg?.name) problems.push("registry-entry.json 的 package 与 package.json 的 name 不一致")
  const registryName = String(registry.name ?? "").trim()
  if (!registryName) problems.push("registry-entry.json 缺 name")
  else if (pkg?.magpie?.name && registryName !== String(pkg.magpie.name).trim()) {
    problems.push(`registry-entry.json 的 name 与 package.json magpie.name 不一致：${registryName}`)
  }
  if (!Array.isArray(registry.providers) || registry.providers.length === 0) {
    problems.push("registry-entry.json 缺 providers")
  }
  if (!registry.summary?.zh || !String(registry.summary.zh).trim()) {
    problems.push("registry-entry.json 缺 summary.zh")
  }
  if (!registry.summary?.en || !String(registry.summary.en).trim()) {
    problems.push("registry-entry.json 缺 summary.en")
  }
  return problems
}

export function checkRequiredFiles(root) {
  const problems = []
  for (const file of REQUIRED_FILES) {
    if (!fs.existsSync(path.join(root, file))) problems.push(`缺 ${file}`)
  }
  const read = (rel) => {
    const full = path.join(root, rel)
    return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : ""
  }
  const readme = read("README.md")
  if (readme && !readme.includes("assets/icon.svg")) {
    problems.push("README.md 未引用本地 LOGO assets/icon.svg")
  }
  const changelog = read("CHANGELOG.md")
  if (changelog && !changelog.includes("未验证")) {
    problems.push("CHANGELOG.md 缺「未验证」说明")
  }
  const protocol = read("docs/protocol.md")
  if (protocol) {
    if (!protocol.includes(EXPECTED_PLUGIN_VERSION)) {
      problems.push(`docs/protocol.md 未写当前 pluginVersion ${EXPECTED_PLUGIN_VERSION}`)
    }
    if (!protocol.includes(`${EXPECTED_MODEL_COUNT} 个`)) {
      problems.push(`docs/protocol.md 未写当前模型数「${EXPECTED_MODEL_COUNT} 个」`)
    }
  }
  return problems
}

export function checkOptionsSync(pkg, pluginOptions, optionDefaults) {
  const problems = []
  const declared = pkg?.magpie?.providers?.[PROVIDER]?.options
  if (!Array.isArray(declared) || declared.length === 0) {
    problems.push(`package.json 缺 magpie.providers.${PROVIDER}.options`)
    return problems
  }
  if (!Array.isArray(pluginOptions) || pluginOptions.length === 0) {
    problems.push("PLUGIN_OPTIONS 为空")
    return problems
  }
  const checkDuplicates = (list, label) => {
    const seen = new Set()
    for (const item of list) {
      const key = item?.key
      if (!key) {
        problems.push(`${label} 有选项缺 key`)
        continue
      }
      if (seen.has(key)) problems.push(`${label} 选项 key 重复：${key}`)
      seen.add(key)
    }
  }
  checkDuplicates(declared, "package.json")
  checkDuplicates(pluginOptions, "PLUGIN_OPTIONS")
  if (declared.length !== pluginOptions.length) {
    problems.push(`选项数量不一致：package.json ${declared.length} 个，PLUGIN_OPTIONS ${pluginOptions.length} 个`)
  }
  for (const item of declared) {
    if (!item?.key) continue
    const option = pluginOptions.find((entry) => entry?.key === item.key)
    if (!option) {
      problems.push(`PLUGIN_OPTIONS 缺选项 ${item.key}`)
      continue
    }
    if (!Object.is(item.default, option.default)) {
      problems.push(`选项 ${item.key} 的默认值与 PLUGIN_OPTIONS 不一致`)
    }
  }
  for (const option of pluginOptions) {
    if (!option?.key) continue
    const item = declared.find((entry) => entry?.key === option.key)
    if (!item) {
      problems.push(`package.json 缺选项 ${option.key}`)
      continue
    }
    if (!Object.is(item.default, option.default)) {
      problems.push(`选项 ${option.key} 的默认值与 package.json 不一致`)
    }
    if (optionDefaults && Object.prototype.hasOwnProperty.call(optionDefaults, option.key)
      && !Object.is(optionDefaults[option.key], option.default)) {
      problems.push(`选项 ${option.key} 的默认值与 OPTION_DEFAULTS 不一致`)
    }
  }
  if (optionDefaults) {
    for (const key of Object.keys(optionDefaults)) {
      if (!pluginOptions.some((option) => option?.key === key)) {
        problems.push(`OPTION_DEFAULTS 有未声明的选项 ${key}`)
      }
    }
  }
  return problems
}

function optionArraysMismatch(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return "不是数组"
  if (a.length !== b.length) return `数量 ${a.length} != ${b.length}`
  for (const item of a) {
    if (!item?.key) return "存在缺 key 的选项"
    const other = b.find((entry) => entry?.key === item.key)
    if (!other) return `缺选项 ${item.key}`
    if (!Object.is(item.default, other.default)) return `选项 ${item.key} 默认值不一致`
  }
  return ""
}

export function checkStaticModels(modelsModule) {
  const problems = []
  const { staticModels, STATIC_MODELS_RAW: rawList, profileOf } = modelsModule
  if (typeof staticModels !== "function") return ["src/models.mjs 缺 staticModels 导出"]
  if (!Array.isArray(rawList)) return ["src/models.mjs 缺 STATIC_MODELS_RAW 导出"]
  if (typeof profileOf !== "function") return ["src/models.mjs 缺 profileOf 导出"]

  const models = staticModels()
  const keys = Object.keys(models ?? {})
  const isDropped = typeof modelsModule.isDroppedModel === "function" ? (raw) => modelsModule.isDroppedModel(raw) : () => false
  const exposedRaw = rawList.filter((raw) => !isDropped(raw))
  if (keys.length !== EXPECTED_MODEL_COUNT) {
    problems.push(`staticModels 应有 ${EXPECTED_MODEL_COUNT} 条，实际 ${keys.length}`)
  }
  if (rawList.length !== EXPECTED_RAW_MODEL_COUNT) {
    problems.push(`STATIC_MODELS_RAW 应有 ${EXPECTED_RAW_MODEL_COUNT} 条，实际 ${rawList.length}`)
  }
  if (keys.length !== exposedRaw.length) {
    problems.push(`staticModels 条数 ${keys.length} 与去重后上游行数 ${exposedRaw.length} 不一致`)
  }

  for (const [id, model] of Object.entries(models ?? {})) {
    if (model.id !== id) problems.push(`模型 ${id} 的 id 字段不一致（${model.id}）`)
    if (id.includes("/")) problems.push(`模型 id 不应含 '/'：${id}`)
    if (!alnumOf(model.name).includes(alnumOf(id))) {
      problems.push(`模型 ${id} 的显示名 ${model.name} 未包含 id 字母数字（UI 会露出 raw id）`)
    }
    if (!model.api?.id) problems.push(`模型 ${id} 缺 api.id（上游 raw id）`)
    if (typeof model.free !== "boolean") problems.push(`模型 ${id} 的 free 必须是布尔值`)
    if (typeof model.capabilities?.input?.image !== "boolean") {
      problems.push(`模型 ${id} 的 capabilities.input.image 必须是布尔值`)
    }
    if (!Array.isArray(model.modalities?.input) || !Array.isArray(model.modalities?.output)) {
      problems.push(`模型 ${id} 的 modalities.input / modalities.output 必须是数组`)
    }
    if (!Array.isArray(model.capabilities?.efforts)) {
      problems.push(`模型 ${id} 的 capabilities.efforts 必须是数组`)
    }
    if ("tag" in model) {
      if (typeof model.tag !== "string" || !model.tag.trim()) {
        problems.push(`模型 ${id} 的 tag 必须是非空字符串`)
      } else if (model.tag.length > 16) {
        problems.push(`模型 ${id} 的 tag 「${model.tag}」超过 16 码元`)
      }
    }
  }

  const publicIds = []
  const seen = new Set()
  for (const raw of rawList) {
    if (isDropped(raw)) continue
    const publicId = profileOf(raw).publicId
    if (!publicId) {
      problems.push(`STATIC_MODELS_RAW 条目缺公开 id：${raw?.modelId ?? raw?.id ?? "(无)"}`)
      continue
    }
    if (seen.has(publicId)) problems.push(`静态模型公开 id 重复：${publicId}`)
    seen.add(publicId)
    publicIds.push(publicId)
    if (publicId.includes("/")) problems.push(`静态模型公开 id 不应含 '/'：${publicId}`)
  }

  for (const raw of exposedRaw) {
    const profile = profileOf(raw)
    const model = models?.[profile.publicId]
      ?? Object.values(models ?? {}).find((entry) => entry?.api?.id === String(raw?.modelId ?? raw?.id ?? ""))
    if (!model) {
      problems.push(`STATIC_MODELS_RAW 里的 ${raw?.modelId ?? raw?.id ?? "(无)"} 没有对应 staticModels 条目`)
      continue
    }
    const windowK = Number(raw?.maxContextWindow)
    const ctx = Number.isFinite(windowK) && windowK > 0 ? Math.round(windowK * 1000) : 0
    const tag = model.tag
    if (ctx >= 1_000_000) {
      if (model.limit?.context !== 1_000_000) {
        problems.push(`模型 ${model.id} 上下文 ${ctx}，limit.context 应为 1000000，实际 ${model.limit?.context}`)
      }
      if (tag !== undefined) problems.push(`模型 ${model.id} 上下文 >=1M 不应带 tag（实际 ${tag}）`)
    } else if (ctx > 0) {
      if (model.limit?.context !== ctx) {
        problems.push(`模型 ${model.id} 应保留原上下文 ${ctx}，实际 ${model.limit?.context}`)
      }
      const expectedTag = `${Math.round(ctx / 1000)}K`
      if (typeof tag !== "string" || !tag.startsWith(expectedTag)) {
        problems.push(`模型 ${model.id} 的 tag 应以 ${expectedTag} 开头，实际 ${tag}`)
      }
    } else {
      problems.push(`模型 ${model.id} 缺少有效的 maxContextWindow`)
    }
  }
  return problems
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/gu, "$1")
}

export function sourceMjsFiles(root) {
  const files = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".mjs")) files.push(path.join(root, entry.name))
  }
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith(".mjs")) files.push(full)
    }
  }
  const srcDir = path.join(root, "src")
  if (fs.existsSync(srcDir)) walk(srcDir)
  return files
}

export function checkSourceHygiene(root, { scanErrors = true, scanUa = true } = {}) {
  const problems = []
  const LOCAL_PATH_RE = /[A-Za-z]:(?:\\|\/)Users(?:\\|\/)/u
  const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/u
  const UA_MAGPIE_RE = /(?:["'`]user-agent["'`]\s*:\s*["'`][^"'`]*\bmagpie\/|\b(?:USER_AGENT|CLIENT_UA|UA)\s*=\s*["'`][^"'`]*\bmagpie\/)/iu
  const UA_LITERAL_RE = /(["'`])magpie\/[0-9][^"'`\n]*\1/u

  for (const file of sourceMjsFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/")
    const raw = fs.readFileSync(file, "utf8")
    const uncommented = stripComments(raw)
    if (LOCAL_PATH_RE.test(raw)) problems.push(`${rel}：源码里出现本机绝对路径（Users\\）`)
    if (JWT_RE.test(raw)) problems.push(`${rel}：源码里出现疑似真 JWT`)
    if (UA_MAGPIE_RE.test(uncommented) || UA_LITERAL_RE.test(uncommented)) {
      problems.push(`${rel}：出现 magpie/ 形式的 UA 字面量`)
    }
  }
  if (scanErrors) {
    for (const row of scanErrorCodes(root)) {
      if (!row.ok) problems.push(`错误码 ${row.rule} ${row.file}:${row.line} ${row.message}`)
    }
  }
  if (scanUa) {
    for (const row of scanUserAgents(root)) {
      if (row.level === "fail") {
        problems.push(`User-Agent ${row.file}${row.line ? `:${row.line}` : ""} ${row.message}`)
      }
    }
  }
  return problems
}

async function checkPluginRuntime(plugin, optionsModule, fail) {
  if (typeof plugin.config !== "function") {
    fail("缺钩子 config")
  } else {
    const cfg = {}
    try {
      await plugin.config(cfg)
      const models = cfg.provider?.[PROVIDER]?.models
      if (!models || typeof models !== "object" || Object.keys(models).length === 0) {
        fail(`config 后 cfg.provider.${PROVIDER}.models 为空`)
      }
    } catch (error) {
      fail(`config 钩子调用失败：${error?.message ?? error}`)
    }
  }

  const auth = plugin.auth
  if (!auth) {
    fail("缺 auth 钩子")
  } else {
    if (auth.provider !== PROVIDER) fail(`auth.provider 应为 ${PROVIDER}，实际 ${auth.provider}`)
    if (!Array.isArray(auth.methods) || auth.methods.length !== 1) {
      fail(`auth.methods 只保留 1 个「浏览器一键登录」，实际 ${Array.isArray(auth.methods) ? auth.methods.length : "非数组"}`)
    } else if (!/浏览器一键登录/u.test(String(auth.methods[0]?.label ?? ""))) {
      fail("auth.methods[0] 应是「浏览器一键登录」")
    }
    if (typeof auth.loader !== "function") fail("缺 auth.loader 函数")
    if (typeof auth.usage !== "function") fail("缺 auth.usage 函数")
    if (typeof auth.checkin !== "function") fail("缺 auth.checkin 函数")
    if (!Array.isArray(auth.options) || auth.options.length === 0) {
      fail("auth.options 缺插件选项声明")
    } else if (optionsModule && Array.isArray(optionsModule.PLUGIN_OPTIONS)) {
      const mismatch = optionArraysMismatch(auth.options, optionsModule.PLUGIN_OPTIONS)
      if (mismatch) fail(`auth.options 与 PLUGIN_OPTIONS 不同步：${mismatch}`)
    }
  }

  if (plugin.provider?.id !== PROVIDER) fail(`provider.id 应为 ${PROVIDER}，实际 ${plugin.provider?.id}`)
  if (typeof plugin.provider?.models !== "function") fail("缺 provider.models 函数")
}

export async function runCheck(root) {
  const problems = []
  const fail = (message) => problems.push(message)

  const pkgRead = readJson(root, "package.json")
  if (pkgRead.error) fail(pkgRead.error)
  const pkg = pkgRead.value
  if (pkg) problems.push(...checkPackageShape(pkg))

  const registryRead = readJson(root, "registry-entry.json")
  if (registryRead.error) fail(registryRead.error)
  if (registryRead.value) problems.push(...checkRegistry(registryRead.value, pkg))

  problems.push(...checkRequiredFiles(root))

  let optionsModule = null
  try {
    optionsModule = await import(pathToFileURL(path.join(root, "src/options.mjs")).href)
  } catch (error) {
    fail(`src/options.mjs 导入失败：${error?.message ?? error}`)
  }
  if (optionsModule) {
    problems.push(...checkOptionsSync(pkg, optionsModule.PLUGIN_OPTIONS, optionsModule.OPTION_DEFAULTS))
  }

  let modelsModule = null
  try {
    modelsModule = await import(pathToFileURL(path.join(root, "src/models.mjs")).href)
  } catch (error) {
    fail(`src/models.mjs 导入失败：${error?.message ?? error}`)
  }
  if (modelsModule) problems.push(...checkStaticModels(modelsModule))

  const entryFile = pkg?.main
    ?? (typeof pkg?.exports === "string" ? pkg.exports : pkg?.exports?.["."]?.import ?? pkg?.exports?.["."])
    ?? "./index.mjs"
  const entryPath = path.join(root, String(entryFile))
  if (!fs.existsSync(entryPath)) {
    fail(`入口文件不存在：${entryFile}`)
  } else {
    // 工厂会调用设备指纹模块；把 home 指到不可能写入的位置，保证检查本身不落盘。
    const prevProfile = process.env.USERPROFILE
    const prevHome = process.env.HOME
    const blockedHome = path.join(process.execPath, "magpie-comate-check-no-home")
    process.env.USERPROFILE = blockedHome
    process.env.HOME = blockedHome
    try {
      const pluginModule = await import(pathToFileURL(entryPath).href)
      const exportedFunctions = Object.entries(pluginModule).filter(([, value]) => typeof value === "function")
      if (exportedFunctions.length !== 1) {
        fail(`入口必须只导出 1 个函数，现在有 ${exportedFunctions.length} 个：${exportedFunctions.map(([name]) => name).join(", ") || "(0)"}`)
      } else {
        let plugin = null
        try {
          plugin = await exportedFunctions[0][1](
            { magpie: { option: () => undefined } },
            { fetch: async () => new Response("{}") },
          )
        } catch (error) {
          fail(`插件工厂调用失败：${error?.message ?? error}`)
        }
        if (!plugin) fail("插件入口没有返回钩子对象")
        else await checkPluginRuntime(plugin, optionsModule, fail)
      }
    } catch (error) {
      fail(`入口 import 失败：${error?.message ?? error}`)
    } finally {
      if (prevProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = prevProfile
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
  }

  problems.push(...checkSourceHygiene(root))
  return problems
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  const arg = process.argv.slice(2).find((item) => !item.startsWith("--"))
  const root = path.resolve(arg ?? path.join(import.meta.dirname, ".."))
  const problems = await runCheck(root)
  if (problems.length) {
    console.error(`✗ ${problems.length} 项不合规：`)
    for (const problem of problems) console.error(`  · ${problem}`)
    process.exit(1)
  }
  console.log("✓ 形状检查通过")
  process.exit(0)
}
