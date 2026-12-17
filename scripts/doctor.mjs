#!/usr/bin/env node
// magpie-comate 只读健康检查（离线、不联网、不读凭据文件）
//
//   node scripts/doctor.mjs            # 检查当前仓库，输出 JSON
//   node scripts/doctor.mjs <目录>      # 检查指定插件目录
//
// 输出：{ok, package:{name,version}, runtime:{node,platform}, options:{...},
//        models:{staticCount}, checks:[...], issues:[...]}
// 退出码：0 = ok，1 = 有 issue。

import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  REQUIRED_FILES,
  readJson,
  checkPackageShape,
  checkRegistry,
  checkOptionsSync,
  checkStaticModels,
} from "./check.mjs"

const arg = process.argv.slice(2).find((item) => !item.startsWith("--"))
const root = path.resolve(arg ?? path.join(import.meta.dirname, ".."))

const checks = []
const issues = []

function record(name, problems, okDetail = "ok") {
  if (problems.length === 0) {
    checks.push({ name, ok: true, detail: okDetail })
    return
  }
  checks.push({ name, ok: false, detail: problems.join("；") })
  issues.push(...problems)
}

function parseVersion(text) {
  return String(text ?? "").replace(/^v/u, "").split(".").map((part) => Number(part) || 0)
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** 支持当前 package.json 用的写法：^x.y.z || >=x.y.z。 */
function satisfiesNode(version, range) {
  const current = parseVersion(version)
  return String(range ?? "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      if (part.startsWith(">=")) return compareVersions(current, parseVersion(part.slice(2))) >= 0
      if (part.startsWith("^")) {
        const base = parseVersion(part.slice(1))
        if (compareVersions(current, base) < 0) return false
        if (base[0] > 0) return current[0] === base[0]
        if (base[1] > 0) return current[0] === 0 && current[1] === base[1]
        return current[0] === 0 && current[1] === 0 && current[2] === base[2]
      }
      return compareVersions(current, parseVersion(part)) === 0
    })
}

const pkgRead = readJson(root, "package.json")
const pkg = pkgRead.value
if (pkgRead.error) record("package", [pkgRead.error])
else record("package", checkPackageShape(pkg), `${pkg.name}@${pkg.version}`)

const registryRead = readJson(root, "registry-entry.json")
if (registryRead.error) record("registry", [registryRead.error])
else record("registry", checkRegistry(registryRead.value, pkg))

const nodeRange = String(pkg?.engines?.node ?? "")
const nodeProblems = []
if (!nodeRange) nodeProblems.push("package.json 缺 engines.node")
else if (!satisfiesNode(process.versions.node, nodeRange)) {
  nodeProblems.push(`Node ${process.versions.node} 不满足 engines.node ${nodeRange}`)
}
record("runtime.node", nodeProblems, `${process.versions.node} 满足 ${nodeRange}`)

const missingFiles = REQUIRED_FILES.filter((file) => !fs.existsSync(path.join(root, file)))
record(
  "required-files",
  missingFiles.map((file) => `缺 ${file}`),
  `${REQUIRED_FILES.length} 个必需文件齐全`,
)

const readText = (rel) => {
  const full = path.join(root, rel)
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : ""
}
const readme = readText("README.md")
const logoProblems = []
if (!readme) logoProblems.push("README.md 不存在，无法检查 LOGO")
else if (!readme.includes("assets/icon.svg")) logoProblems.push("README.md 未引用 assets/icon.svg")
record("readme.logo", logoProblems, "README.md 引用 assets/icon.svg")

const docProblems = []
const changelog = readText("CHANGELOG.md")
if (!changelog) docProblems.push("CHANGELOG.md 不存在，无法检查「未验证」")
else if (!changelog.includes("未验证")) docProblems.push("CHANGELOG.md 缺「未验证」说明")
const protocol = readText("docs/protocol.md")
if (!protocol) docProblems.push("docs/protocol.md 不存在，无法检查 4.13.0 / 16 个")
else {
  if (!protocol.includes("4.13.0")) docProblems.push("docs/protocol.md 未写 4.13.0")
  if (!protocol.includes("16 个")) docProblems.push("docs/protocol.md 未写「16 个」")
}
record("docs", docProblems, "CHANGELOG / docs/protocol.md 关键标记齐全")

let optionsModule = null
try {
  optionsModule = await import(pathToFileURL(path.join(root, "src/options.mjs")).href)
} catch (error) {
  record("options", [`src/options.mjs 导入失败：${error?.message ?? error}`])
}
if (optionsModule) {
  record(
    "options",
    checkOptionsSync(pkg, optionsModule.PLUGIN_OPTIONS, optionsModule.OPTION_DEFAULTS),
    `${Array.isArray(optionsModule.PLUGIN_OPTIONS) ? optionsModule.PLUGIN_OPTIONS.length : 0} 个选项与 package.json 一致`,
  )
}

let modelsModule = null
let staticCount = 0
try {
  modelsModule = await import(pathToFileURL(path.join(root, "src/models.mjs")).href)
  const models = typeof modelsModule.staticModels === "function" ? modelsModule.staticModels() : {}
  staticCount = Object.keys(models ?? {}).length
} catch (error) {
  record("models", [`src/models.mjs 导入失败：${error?.message ?? error}`])
}
if (modelsModule) {
  record(
    "models",
    checkStaticModels(modelsModule),
    `静态模型 ${staticCount} 个`,
  )
}

const options = {}
for (const option of optionsModule?.PLUGIN_OPTIONS ?? []) {
  if (option?.key) options[option.key] = option.default
}

const result = {
  ok: issues.length === 0,
  package: { name: pkg?.name ?? "", version: pkg?.version ?? "" },
  runtime: { node: process.versions.node, platform: process.platform },
  options,
  models: { staticCount },
  checks,
  issues,
}

console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
