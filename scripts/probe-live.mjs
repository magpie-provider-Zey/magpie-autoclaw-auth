#!/usr/bin/env node
// Dry-run by default: prints the target and exits 0 without any network call.
// --live: GET http://127.0.0.1:3426/v1/models only (never 3425) and check the
// autoclaw / autoclaw-cn entries and their context limits.

const BASE = "http://127.0.0.1:3426"
const live = process.argv.includes("--live")
const target = `${BASE}/v1/models`

if (!live) {
  console.log(JSON.stringify({
    dryRun: true,
    target,
    note: "dry-run：默认不联网；加 --live 才读 3426 shim 的 /v1/models（只允许 3426，禁止直连 3425）",
  }, null, 2))
  process.exit(0)
}

if (!target.startsWith("http://127.0.0.1:3426/")) {
  console.error("只允许访问 3426 shim")
  process.exit(2)
}

let res
try {
  res = await fetch(target, { signal: AbortSignal.timeout(15_000) })
} catch (e) {
  console.log(JSON.stringify({ ok: false, target, error: String(e?.message ?? e).slice(0, 160) }))
  process.exit(1)
}
if (!res.ok) {
  console.log(JSON.stringify({ ok: false, target, status: res.status }))
  process.exit(1)
}
const body = await res.json().catch(() => null)
const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
const hits = list.filter((m) => typeof m?.id === "string" && (m.id.startsWith("autoclaw/") || m.id.startsWith("autoclaw-cn/")))
const counts = {
  autoclaw: hits.filter((m) => m.id.startsWith("autoclaw/")).length,
  "autoclaw-cn": hits.filter((m) => m.id.startsWith("autoclaw-cn/")).length,
}
const badContext = hits.filter((m) => {
  const ctx = m?.context_length ?? m?.limit?.context ?? m?.context_window
  return typeof ctx === "number" && ctx > 1_000_000
})
const ok = counts.autoclaw >= 1 && counts["autoclaw-cn"] >= 1 && badContext.length === 0
console.log(JSON.stringify({
  ok,
  target,
  counts,
  models: hits.map((m) => ({ id: m.id, context: m?.context_length ?? m?.limit?.context ?? m?.context_window ?? null, tag: m?.tag ?? null })),
  overLimit: badContext.map((m) => m.id),
}, null, 2))
process.exit(ok ? 0 : 1)
