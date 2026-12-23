#!/usr/bin/env node
// Offline read-only health check. Never fetches, never reads credentials.

import { readFileSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"))
const mod = await import(pathToFileURL(path.join(ROOT, "index.mjs")).href)
const I = mod._internal

const issues = []
const nodeMajor = Number(process.versions.node.split(".")[0])
if (nodeMajor < 22) issues.push(`Node ${process.versions.node} 低于要求（>=22）`)
if (pkg.magpie?.options?.signin !== false) issues.push("signin 默认不是 false")
if (!String(pkg.magpie?.icon ?? "").startsWith("data:image/")) issues.push("magpie.icon 不是 data URI")
if (!existsSync(path.join(ROOT, "assets/icon.svg"))) issues.push("缺 assets/icon.svg")

const models = {}
for (const pid of ["autoclaw", "autoclaw-cn"]) {
  try {
    models[pid] = Object.keys(I.autoclawModels(pid)).length
  } catch (e) {
    models[pid] = 0
    issues.push(`${pid} 模型表读取失败：${e?.message ?? e}`)
  }
}

const result = {
  ok: issues.length === 0,
  package: pkg.name,
  version: pkg.version,
  runtime: { node: process.versions.node, platform: process.platform },
  providers: ["autoclaw", "autoclaw-cn"],
  models,
  options: { ...(pkg.magpie?.options ?? {}) },
  scripts: Object.keys(pkg.scripts ?? {}),
  assets: ["assets/icon.svg"],
  issues,
}
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
