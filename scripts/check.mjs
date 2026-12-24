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
for (const id of ["glm-auto", "glm-auto-fast", "glm-5.3", "glm-5.4", "glm-5.3-flash"]) {
  if (!readme.includes("`" + id + "`")) fail(`README.md 模型表缺 ${id}`)
}
const tableRows = readme.split("## 模型目录")[1]?.split("##")[0] ?? ""
if (/^\| `(zai|zaicoding)_/m.test(tableRows)) fail("README.md 模型表仍把旧 raw id 当公开 id")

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
    if (m.id !== id) fail(`${pid}/${id} id 不一致`)
    if (!(m.api?.id || m.id)) fail(`${pid}/${id} 缺 api.id`)
    if (/^(zai|zaicoding)_/.test(id)) fail(`${pid}/${id} 公开 id 带厂商前缀`)
    if (!/^[a-z0-9][a-z0-9.\-]*$/.test(id)) fail(`${pid}/${id} 公开 id 不是干净 slug`)
    if (!/^(zai|zaicoding)_/.test(String(m.api?.id ?? ""))) fail(`${pid}/${id} api.id 须留上游 raw id，实际 ${m.api?.id}`)
    if (m.api?.id === id) fail(`${pid}/${id} 公开 id 与 api.id 不得相同`)
    if (!alnum(m.name).includes(alnum(id))) fail(`${pid}/${id} 显示名未含公开 id 字母数字（前端会追加 raw id）`)
    if (m.limit?.context >= 1_000_000 && m.limit.context !== 1_000_000) fail(`${pid}/${id} 1M 未归一`)
    if (m.limit?.context < 1_000_000) {
      const want = `${Math.round(m.limit.context / 1000)}K`
      if (!String(m.tag ?? "").startsWith(want)) fail(`${pid}/${id} tag 应以 ${want} 开头`)
    }
    if (m.tag && m.tag.length > 16) fail(`${pid}/${id} tag 超 16 字`)
  }
}
for (const [pid, table] of [["autoclaw", I.autoclawModels("autoclaw")], ["autoclaw-cn", I.autoclawModels("autoclaw-cn")]]) {
  for (const [id, m] of Object.entries(table)) {
    if (m.limit?.context >= 1_000_000 && m.limit.context !== 1_000_000) fail(`_internal.${pid}/${id} 1M 未归一`)
    if (m.tag && m.tag.length > 16) fail(`_internal.${pid}/${id} tag 超 16`)
  }
}
// 公开 id ↔ raw 别名：在册五个模型映射表、apiId 往返、显示名覆盖
const expectMap = {
  "glm-auto": "zai_auto",
  "glm-auto-fast": "zai_auto-fast",
  "glm-5.3": "zaicoding_glm-5.3",
  "glm-5.4": "zai_glm-5.4",
  "glm-5.3-flash": "zai_glm-5.3-flash",
}
for (const [pub, raw] of Object.entries(expectMap)) {
  if (I.publicIdOf(raw) !== pub) fail(`publicIdOf(${raw}) 应为 ${pub}，实际 ${I.publicIdOf(raw)}`)
  if (I.rawOfRequested("autoclaw", pub) !== raw) fail(`rawOfRequested(autoclaw, ${pub}) 应为 ${raw}`)
  if (I.rawOfRequested("autoclaw", raw) !== raw) fail(`rawOfRequested(autoclaw, ${raw}) 应为 ${raw}`)
  if (I.publicOfRequested("autoclaw", raw) !== pub) fail(`publicOfRequested(autoclaw, ${raw}) 应为 ${pub}`)
  if (I.publicOfRequested("autoclaw", pub) !== pub) fail(`publicOfRequested(autoclaw, ${pub}) 应为 ${pub}`)
  if (I.rawOfRequested("autoclaw-cn", pub) !== raw) fail(`rawOfRequested(autoclaw-cn, ${pub}) 应为 ${raw}`)
  if (I.publicOfRequested("autoclaw-cn", raw) !== pub) fail(`publicOfRequested(autoclaw-cn, ${raw}) 应为 ${pub}`)
}
if (new Set(Object.values(I.PUBLIC_ID_BY_RAW)).size !== Object.keys(I.PUBLIC_ID_BY_RAW).length) fail("PUBLIC_ID_BY_RAW 公开 id 重名")
// 目录行：公开键、api.id=raw、显示名含公开 id
const rowPub = I.catalogRow({ id: "zai_glm-5.4", name: "GLM-5.4", contextWindow: 1048576, maxTokens: 131072, reasoning: true, image: true }, "autoclaw", {}, {})
if (rowPub.id !== "glm-5.4") fail(`catalogRow 公开 id 应为 glm-5.4，实际 ${rowPub.id}`)
if (rowPub.api?.id !== "zai_glm-5.4") fail(`catalogRow api.id 应为 raw，实际 ${rowPub.api?.id}`)
if (!alnum(rowPub.name).includes(alnum(rowPub.id))) fail(`catalogRow 显示名 ${rowPub.name} 未含公开 id`)
const rowUnknown = I.catalogRow({ id: "zai_mystery-1.0", name: "Mystery 1.0", contextWindow: 200000, maxTokens: 8000, reasoning: false, image: false }, "autoclaw", {}, {})
if (rowUnknown.id !== "mystery-1.0") fail(`catalogRow 未去厂商前缀：${rowUnknown.id}`)
if (rowUnknown.api?.id !== "zai_mystery-1.0") fail("catalogRow 未知模型 api.id 应为 raw")
if (!alnum(rowUnknown.name).includes(alnum(rowUnknown.id))) fail(`catalogRow 未知模型显示名 ${rowUnknown.name} 未含公开 id`)
const merged = I.mergeModelTag("131K", "很长很长的标签名称测试")
if (merged.length > 16) fail("mergeModelTag 超 16")
if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(merged)) fail("mergeModelTag 产生孤立代理对")
if (I.signinConfig({}).signin !== false) fail("signinConfig({}).signin 必须 false")
if (typeof I.normalizeServedModelResponse !== "function") fail("缺 normalizeServedModelResponse")
if (typeof I.redactText !== "function") fail("缺 redactText")
if (typeof I.mintGuideCaptcha !== "function" || typeof I.captchaAuto?.humanDragSteps !== "function") fail("缺 captchaAuto")
if (typeof I.catalogModels !== "function" || typeof I.catalogRow !== "function") fail("缺 catalogModels/catalogRow")
for (const fn of ["bannedNote", "bannedBlocked", "bannedUntil", "bannedClear", "bannedUserMessage", "bannedChatResponse", "bannedError"]) {
  if (typeof I[fn] !== "function") fail(`缺停用记录函数 ${fn}`)
}
if (!(I.BANNED_HOLD_MS > 0)) fail("BANNED_HOLD_MS 必须为正")
const banMsg = I.bannedUserMessage({ said: "您在使用过程中多次违规，账号已被停用。" })
if (!banMsg.includes("账号已停用") || banMsg.includes("请重新登录")) fail(`停用文案不对：${banMsg}`)
const errCodes = read("ERROR-CODES.md")
for (const word of ["account_banned", "账号已停用", "banned"]) if (!errCodes.includes(word)) fail(`ERROR-CODES.md 缺 ${word}`)
for (const rel of ["docs/protocol.md", "README.md", "README.en.md", "AGENTS.md"]) {
  if (!read(rel).includes("banned")) fail(`${rel} 未记停用记录（banned）`)
}

// markers in source
const indexText = read("index.mjs")
for (const marker of ["normalizeServedModelResponse", "createPacingGate", "createAccountCooldown", "mintGuideCaptcha", "CATALOG_ROWS_TTL_MS", "CONTEXT_NORMALIZED_LIMIT", "bannedNote", "bannedBlocked", "bannedClear", "account_banned", 'Symbol.for("magpie.fellBack")', "normalizeCatalogFacts"]) {
  if (!indexText.includes(marker)) fail(`index.mjs 缺标记 ${marker}`)
}

if (problems.length) {
  console.error(`FAIL ${problems.length} 项：`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log("CHECK_OK")
