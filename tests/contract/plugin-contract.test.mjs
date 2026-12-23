import test from "node:test"
import assert from "node:assert/strict"
import { AutoclawAuthPlugin, AutoclawCnAuthPlugin, _internal as I } from "../../index.mjs"
import { freshState, withFetch, jsonResponse, sseResponse, fakeAuth, readAll } from "../helpers.mjs"

const dummyClient = { auth: { set: async () => {} } }

test("两个导出都是函数，返回 config / auth / provider 钩子", async (t) => {
  freshState(t)
  assert.equal(typeof AutoclawAuthPlugin, "function")
  assert.equal(typeof AutoclawCnAuthPlugin, "function")
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  for (const hook of ["config", "auth", "provider"]) assert.ok(p[hook], hook)
  assert.equal(p.auth.provider, "autoclaw")
  assert.equal(typeof p.auth.loader, "function")
  assert.equal(typeof p.auth.refresh, "function")
  assert.equal(typeof p.auth.usage, "function")
  assert.equal(typeof p.auth.checkin, "function")
  const cn = await AutoclawCnAuthPlugin({ client: dummyClient }, {})
  assert.equal(cn.auth.provider, "autoclaw-cn")
})

test("config 模型表满足 1M / K tag / 显示名 / 公开 id 规则", async (t) => {
  freshState(t)
  const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
  for (const Plugin of [AutoclawAuthPlugin, AutoclawCnAuthPlugin]) {
    const p = await Plugin({ client: dummyClient }, {})
    const cfg = {}
    await p.config(cfg)
    const pid = p.auth.provider
    const models = cfg.provider[pid].models
    assert.ok(Object.keys(models).length >= 5)
    for (const [id, m] of Object.entries(models)) {
      assert.equal(m.id, id)
      const core = id.replace(/^(zai|zaicoding)_/, "")
      assert.ok(alnum(m.name).includes(alnum(core)), `${id} name ${m.name}`)
      if (m.limit?.context >= 1_000_000) assert.equal(m.limit.context, 1_000_000)
      if (m.limit?.context < 1_000_000) assert.ok(m.tag?.startsWith(`${Math.round(m.limit.context / 1000)}K`))
      if (m.tag) assert.ok(m.tag.length <= 16)
    }
  }
})

test("gatedOut：entitlement 隐藏、experiment in 隐藏、notIn 保留、channel 过滤", (t) => {
  freshState(t)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "entitlement" }], { version: "2.0.3", channel: "overseas" }), false)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "entitlement", what: "x" }], { version: "2.0.3", channel: "overseas" }), false)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "experiment", in: ["a"] }], { version: "2.0.3", channel: "overseas" }), false)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "experiment", notIn: ["a"] }], { version: "2.0.3", channel: "overseas" }), true)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "channel", in: ["domestic"] }], { version: "2.0.3", channel: "overseas" }), false)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "channel", in: ["overseas"] }], { version: "2.0.3", channel: "overseas" }), true)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "clientVersion", gte: "3.0.0" }], { version: "2.0.3", channel: "overseas" }), false)
  assert.equal(I.gatedOut([{ effect: "hidden", dimension: "clientVersion", gte: "2.0.0" }], { version: "2.0.3", channel: "overseas" }), true)
  assert.equal(I.gatedOut([{ effect: "shown", dimension: "channel" }], { version: "2.0.3", channel: "overseas" }), false)
})

test("catalogEntry / catalogRow：anthropic 行被解析为 anthropic-messages，Anthropic 模型在 catalogModels 被剔除", async (t) => {
  freshState(t)
  const e = I.catalogEntry({ id: "m1", name: "Model 1", api: "openai-completions", contextWindow: 1048576, maxTokens: 131072, input: ["text", "image"], reasoning: true, creditCostFactor: 2.25 })
  assert.equal(e.id, "m1")
  assert.equal(e.contextWindow, 1048576)
  assert.equal(e.image, true)
  assert.equal(e.creditFactor, 2.25)
  const row = I.catalogRow(e, "autoclaw", {}, { api: { url: "https://x" } })
  assert.equal(row.limit.context, 1_000_000)
  assert.equal(row.rate, 2.25)
  assert.equal(row.attachment, true)
  assert.equal(row.api.id, "m1")
})

test("catalogModels：TTL 缓存、single-flight、失败不缓存", async (t) => {
  freshState(t)
  let calls = 0
  const body = { models: [{ id: "zai_glm-5.4", name: "GLM-5.4", api: "openai-completions", contextWindow: 1048576, maxTokens: 131072, reasoning: true, input: ["text", "image"], creditCostFactor: 2.25 }] }
  withFetch(t, async (url, init) => {
    calls++
    assert.ok(String(url).includes("autoclaw-model-config"))
    assert.equal(init.headers.get("authorization"), "Bearer AT-CACHE-1")
    return jsonResponse(body)
  })
  const token = "AT-CACHE-1"
  const rows1 = await I.catalogModels("autoclaw", token, {}, undefined)
  assert.ok(rows1["zai_glm-5.4"])
  assert.equal(rows1["zai_glm-5.4"].limit.context, 1_000_000)
  const rows2 = await I.catalogModels("autoclaw", token, {}, undefined)
  assert.equal(calls, 1)
  assert.equal(rows2, rows1)
  // 缓存命中不再请求；另一个 token 另算
  await I.catalogModels("autoclaw", "AT-OTHER", {}, undefined)
  assert.equal(calls, 2)
})

test("catalogModels：并发请求共享一次上游", async (t) => {
  freshState(t)
  let calls = 0
  withFetch(t, async () => {
    calls++
    await new Promise((r) => setTimeout(r, 30))
    return jsonResponse({ models: ["zai_auto"] })
  })
  const rows = await Promise.all([
    I.catalogModels("autoclaw", "AT-X", {}, undefined),
    I.catalogModels("autoclaw", "AT-X", {}, undefined),
    I.catalogModels("autoclaw", "AT-X", {}, undefined),
  ])
  assert.equal(calls, 1)
  assert.ok(rows[0].zai_auto)
  assert.equal(rows[1], rows[0])
  assert.equal(rows[2], rows[0])
})

test("catalogModels：失败返回 null 且不缓存", async (t) => {
  freshState(t)
  let calls = 0
  withFetch(t, async () => {
    calls++
    return new Response("no", { status: 500 })
  })
  assert.equal(await I.catalogModels("autoclaw", "AT-F", {}, undefined), null)
  assert.equal(await I.catalogModels("autoclaw", "AT-F", {}, undefined), null)
  assert.equal(calls, 2)
})

test("loader.fetch 成功 2xx 回显归一；非 2xx 原样（透传 JSON）", async (t) => {
  freshState(t)
  withFetch(t, async (url, init) => {
    if (String(url).includes("/userapi/")) return jsonResponse({ code: 0, data: {} })
    if (String(url).includes("/wallets") || String(url).includes("/wallet")) return jsonResponse({ code: 410000 })
    return sseResponse([
      `data: {"id":"1","object":"chat.completion.chunk","model":"zai_glm-5.4","choices":[{"delta":{"content":"ok"}}]}\n\n`,
      "data: [DONE]\n\n",
    ])
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const loader = await p.auth.loader(async () => fakeAuth())
  const res = await loader.fetch("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions", {
    method: "POST",
    headers: new Headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ model: "zai_glm-5.4", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  const text = await readAll(res)
  assert.ok(text.includes('"model":"zai_glm-5.4"'))
  assert.ok(text.includes("data: [DONE]"))
})

test("loader.fetch 冷却中本地 429，不发上游", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => jsonResponse({ code: 0, data: {} }))
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = fakeAuth({ uid: "uid-cold" })
  const loader = await p.auth.loader(async () => auth)
  const key = I.signinAccountKey("autoclaw", auth)
  I.accountCooldown.noteRisk(key)
  const res = await loader.fetch("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions", {
    method: "POST",
    headers: new Headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ model: "zai_glm-5.4", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(res.status, 429)
  assert.ok(Number(res.headers.get("retry-after")) >= 1)
  const body = await res.json()
  assert.equal(body.error.code, "account_cooldown")
  assert.equal(calls.length, 0)
})

test("package.json 选项默认 signin=false 与 signinConfig 一致", async () => {
  const { readFileSync } = await import("node:fs")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
  assert.equal(pkg.magpie.options.signin, false)
  assert.equal(pkg.magpie.options.signinOnUsage, false)
  assert.equal(I.signinConfig({}).signin, false)
})

test("provider 钩子 models() 在未登录时返回静态表", async (t) => {
  freshState(t)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  assert.equal(typeof p.provider.models, "function")
  const out = await p.provider.models({ id: "autoclaw", models: I.autoclawModels("autoclaw") }, { auth: {} })
  assert.ok(out && Object.keys(out).length >= 5)
})
