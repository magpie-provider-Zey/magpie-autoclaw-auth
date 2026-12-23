// Shared offline helpers for the autoclaw fork tests.
// Every test points the plugin's usage-state file at a temp directory so the
// real ~/.config/magpie is never read or written.

import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _internal as I } from "../index.mjs"

export function freshState(t) {
  const dir = mkdtempSync(join(tmpdir(), "autoclaw-test-"))
  I.setUsageStatePath(join(dir, "autoclaw-usage.json"))
  I.clearCatalogCache()
  I.clearModelQuota()
  I.resetTrafficGuards()
  I.clearRefreshGates()
  I.clearRotatedMemo()
  I.unsavedRenewals.clear()
  I.clearCampaignLedger()
  if (t?.after) t.after(() => { try { I.setUsageStatePath("") } catch {} })
  return dir
}

export function withFetch(t, handler) {
  const prev = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input)
    calls.push({ url, init })
    return handler(url, init, calls.length)
  }
  calls.restore = () => { globalThis.fetch = prev }
  if (t?.after) t.after(() => { globalThis.fetch = prev })
  return calls
}

export function jsonResponse(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...headers } })
}

export function sseResponse(chunks, status = 200, headers = {}) {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream", ...headers } })
}

export function fakeAuth(overrides = {}) {
  return {
    type: "oauth",
    access: "AT-test-access",
    refresh: "RT-test-refresh",
    uid: "uid-1",
    accountId: "tester",
    ...overrides,
  }
}

export async function readAll(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let out = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out += decoder.decode(value, { stream: true })
  }
  out += decoder.decode()
  return out
}
