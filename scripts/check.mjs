#!/usr/bin/env node
// Static shape check for the AutoClaw private fork. Exit 0 only when every
// check passes; prints CHECK_OK at the end.

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")
const exists = (rel) => existsSync(path.join(ROOT, rel))
const problems = []
const fail = (msg) => problems.push(msg)

const pkg = JSON.parse(read("package.json"))
const pkgFields = ["name", "version", "type", "main", "exports", "license", "engines", "magpie"]
for (const f of pkgFields) if (!pkg[f]) fail(`package.json 缺 ${f}`)
if (pkg.name !== "@magpie-community/opencode-autoclaw-auth") fail(`name 被改了：${pkg.name}`)
if (!/^0\.2\.47-local\.\d{8}-r\d+$/.test(pkg.version)) fail(`version 不合规范：${pkg.version}`)
if (pkg.type !== "module") fail("type 必须是 module")
if (!pkg.engines?.node) fail("缺 engines.node")
if (pkg.magpie?.name !== "AutoClaw (Zhipu)") fail(`magpie.name=${pkg.magpie?.name}`)
if (typeof pkg.magpie?.icon !== "string" || !pkg.magpie.icon.startsWith("data:image/")) fail("magpie.icon 必须是 data:image/ data URI")
if (pkg.magpie?.maxConcurrency !== 4) fail(`magpie.maxConcurrency=${pkg.magpie?.maxConcurrency}`)
if (pkg.magpie?.options?.signin !== false) fail("magpie.options.signin 必须是 false")
for (const s of ["test", "check", "doctor", "probe"]) if (!pkg.scripts?.[s]) fail(`缺 scripts.${s}`)
const mustFiles = ["index.mjs", "opencode.mjs", "opencode2.mjs", "echo.mjs", "pacing.mjs", "redact.mjs", "captcha-auto.mjs", "assets", "docs", "scripts", "tests", "README.md", "README.en.md", "CHANGELOG.md", "NOTICE.md", "PROVENANCE.md", "ERROR-CODES.md", "AGENTS.md", "LICENSE", "registry-entry.json"]
for (const f of mustFiles) if (!pkg.files?.includes(f)) fail(`files 缺 ${f}`)
for (const f of mustFiles) if (!exists(f)) fail(`仓库缺文件 ${f}`)
for (const f of ["README.md", "README.en.md", "CHANGELOG.md", "NOTICE.md", "PROVENANCE.md", "ERROR-CODES.md", "AGENTS.md", "LICENSE", "registry-entry.json", "docs/protocol.md", "assets/icon.svg", "scripts/check.mjs", "scripts/doctor.mjs", "scripts/probe-live.mjs"]) {
  if (!exists(f)) fail(`缺 ${f}`)
}
if (exists("assets/icon.svg") && !read("assets/icon.svg").startsWith("<svg")) fail("assets/icon.svg 不是 svg")

const reg = JSON.parse(read("registry-entry.json"))
if (reg.package !== pkg.name) fail("registry-entry.package 与 package.json 不一致")
if (JSON.stringify(reg.providers) !== JSON.stringify(["autoclaw", "autoclaw-cn"])) fail("registry-entry.providers 不对")
if (!reg.summary?.zh || !reg.summary?.en) fail("registry-entry 缺 summary.zh/en")

const readme = read("README.md")
if (!readme.includes("assets/icon.svg")) fail("README.md 未引用 assets/icon.svg")
const stale = [/\b20\d\d-\d\d-\d\d\b/, /实测/, /测试通过/, /当前/, /待上游/]
for (const docName of ["README.md", "README.en.md"]) {
  const docText = docName === "README.md" ? readme : read(docName)
  for (const re of stale) { const m = docText.match(re); if (m) fail(`${docName} 含过期文案：${m[0]}`) }
}
// icon must be the same SVG as assets/icon.svg
try {
  const iconSvg = read("assets/icon.svg")
  const raw = pkg.magpie.icon.replace(/^data:image\/svg\+xml,/, "")
  const decoded = pkg.magpie.icon.startsWith("data:image/svg+xml;base64,") ? Buffer.from(pkg.magpie.icon.split(",")[1], "base64").toString("utf8") : decodeURIComponent(raw)
  if (decoded.replace(/\s+/g, "") !== iconSvg.replace(/\s+/g, "")) fail("magpie.icon 与 assets/icon.svg 不是同一份 SVG")
} catch (e) { fail("icon 比对失败：" + e.message) }
if (!readme.includes("zai_glm-5.4")) fail("README.md 模型表缺 zai_glm-5.4")

// syntax: every .mjs at root, scripts/, tests/unit, tests/contract
const syntaxTargets = []
for (const dir of [".", "scripts", "tests/unit", "tests/contract"]) {
  const base = path.join(ROOT, dir)
  if (!existsSync(base)) continue
  for (const name of readdirSync(base)) {
    if (!name.endsWith(".mjs")) continue
    syntaxTargets.push(dir === "." ? name : `${dir}/${name}`)
  }
}
for (const rel of syntaxTargets) {
  const r = spawnSync(process.execPath, ["--check", path.join(ROOT, rel)], { encoding: "utf8" })
  if (r.status !== 0) fail(`node --check 失败：${rel}`)
}

const mod = await import(pathToFileURL(path.join(ROOT, "index.mjs")).href)
const I = mod._internal
if (typeof mod.AutoclawAuthPlugin !== "function" || typeof mod.AutoclawCnAuthPlugin !== "function") fail("两个导出必须是函数")
const dummy = { client: {} }
const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
for (const [fn, pid] of [[mod.AutoclawAuthPlugin, "autoclaw"], [mod.AutoclawCnAuthPlugin, "autoclaw-cn"]]) {
  const p = await fn(dummy, {})
  const cfg = {}
  await p.config(cfg)
  const models = cfg.provider?.[pid]?.models
  if (!models || Object.keys(models).length === 0) { fail(`${pid} config 模型为空`); continue }
  for (const [id, m] of Object.entries(models)) {
    if (!m.name) fail(`${pid}/${id} 缺 name`)
    if (!(m.api?.id || m.id)) fail(`${pid}/${id} 缺 api.id`)
    if (m.limit?.context >= 1_000_000 && m.limit.context !== 1_000_000) fail(`${pid}/${id} 1M 未归一`)
    if (m.limit?.context < 1_000_000) {
      const want = `${Math.round(m.limit.context / 1000)}K`
      if (!String(m.tag ?? "").startsWith(want)) fail(`${pid}/${id} tag 应以 ${want} 开头`)
    }
    if (m.tag && m.tag.length > 16) fail(`${pid}/${id} tag 超 16 字`)
    if (!alnum(m.name).includes(alnum(id.replace(/^(zai|zaicoding)_/, "")))) fail(`${pid}/${id} 显示名未含 id`)
  }
}
for (const [pid, table] of [["autoclaw", I.autoclawModels("autoclaw")], ["autoclaw-cn", I.autoclawModels("autoclaw-cn")]]) {
  for (const [id, m] of Object.entries(table)) {
    if (m.limit?.context >= 1_000_000 && m.limit.context !== 1_000_000) fail(`_internal.${pid}/${id} 1M 未归一`)
    if (m.tag && m.tag.length > 16) fail(`_internal.${pid}/${id} tag 超 16`)
  }
}
const merged = I.mergeModelTag("131K", "很长很长的标签名称测试")
if (merged.length > 16) fail("mergeModelTag 超 16")
if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(merged)) fail("mergeModelTag 产生孤立代理对")
if (I.signinConfig({}).signin !== false) fail("signinConfig({}).signin 必须 false")
if (typeof I.normalizeServedModelResponse !== "function") fail("缺 normalizeServedModelResponse")
if (typeof I.redactText !== "function") fail("缺 redactText")
if (typeof I.mintGuideCaptcha !== "function" || typeof I.captchaAuto?.humanDragSteps !== "function") fail("缺 captchaAuto")
if (typeof I.catalogModels !== "function" || typeof I.catalogRow !== "function") fail("缺 catalogModels/catalogRow")

// markers in source
const indexText = read("index.mjs")
for (const marker of ["normalizeServedModelResponse", "createPacingGate", "createAccountCooldown", "mintGuideCaptcha", "CATALOG_ROWS_TTL_MS", "CONTEXT_NORMALIZED_LIMIT"]) {
  if (!indexText.includes(marker)) fail(`index.mjs 缺标记 ${marker}`)
}

if (problems.length) {
  console.error(`FAIL ${problems.length} 项：`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log("CHECK_OK")
