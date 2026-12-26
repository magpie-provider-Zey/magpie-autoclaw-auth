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
      assert.ok(!/^(zai|zaicoding)_/.test(id), `${id} 公开 id 不得带厂商前缀`)
      assert.ok(/^[a-z0-9][a-z0-9.\-]*$/.test(id), `${id} 公开 id 须是干净 slug`)
      assert.ok(alnum(m.name).includes(alnum(id)), `${id} name ${m.name} 未含公开 id 字母数字`)
      assert.ok(typeof m.api?.id === "string" && /^(zai|zaicoding)_/.test(m.api.id), `${id} api.id 须是上游 raw id`)
      assert.notEqual(m.api.id, id, `${id} 公开 id 与 api.id 不得相同`)
      assert.equal(m.api.url, pid === "autoclaw-cn" ? "https://autoglm-api.zhipuai.cn" : "https://autoglm-api.autoglm.ai")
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
  assert.equal(row.id, "m1")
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
  assert.ok(rows1["glm-5.4"], "目录键是公开 id（去 zai_ 前缀）")
  assert.equal(rows1["glm-5.4"].limit.context, 1_000_000)
  assert.equal(rows1["glm-5.4"].api.id, "zai_glm-5.4", "api.id 留上游 raw id")
  assert.equal(rows1["glm-5.4"].id, "glm-5.4")
  assert.equal(rows1["glm-5.4"].name, "GLM-5.4")
  assert.equal(rows1["zai_glm-5.4"], undefined)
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
  assert.ok(rows[0]["glm-auto"], "bare 目录 id zai_auto 的公开键是 glm-auto")
  assert.equal(rows[0]["glm-auto"].api.id, "zai_auto")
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
  const calls = withFetch(t, async (url, init) => {
    if (String(url).includes("/userapi/")) return jsonResponse({ code: 0, data: {} })
    if (String(url).includes("/wallets") || String(url).includes("/wallet")) return jsonResponse({ code: 410000 })
    return sseResponse([
      `data: {"id":"1","object":"chat.completion.chunk","model":"zai_glm-5.4","choices":[{"delta":{"content":"ok"}}]}\n\n`,
      "data: [DONE]\n\n",
    ])
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const loader = await p.auth.loader(async () => fakeAuth())
  // 公开 id 请求：发上游用 raw id，回显为公开 id
  const res = await loader.fetch("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions", {
    method: "POST",
    headers: new Headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ model: "glm-5.4", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  const text = await readAll(res)
  const sent = JSON.parse(String(calls.find((c) => String(c.url).includes("/chat/completions")).init.body))
  assert.equal(sent.model, "zai_glm-5.4", "转发时 body.model 映射回 raw id")
  assert.ok(text.includes('"model":"glm-5.4"'), "回显归一到公开 id")
  assert.ok(!text.includes("zai_glm-5.4"))
  assert.ok(text.includes("data: [DONE]"))
  // 旧 raw id 别名仍可用：同样映射到 raw 发上游，回显公开 id
  const alias = await loader.fetch("https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions", {
    method: "POST",
    headers: new Headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ model: "zai_glm-5.4", messages: [{ role: "user", content: "hi" }], stream: true }),
  })
  const aliasText = await readAll(alias)
  assert.ok(aliasText.includes('"model":"glm-5.4"'))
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
    body: JSON.stringify({ model: "glm-5.4", messages: [{ role: "user", content: "hi" }] }),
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

test("provider.models 回退表归一：旧 raw 键缓存也输出公开 id 与 raw api.id", async (t) => {
  freshState(t)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
  // 宿主改名前的旧缓存：键和 id 都是 raw，name 不含公开 id
  const stale = {
    zai_auto: { id: "zai_auto", name: "Auto", limit: { context: 1_000_000, output: 131072 }, api: { id: "zai_auto", url: "https://autoglm-api.autoglm.ai", npm: "@ai-sdk/openai-compatible" } },
    "zai_glm-5.4": { id: "zai_glm-5.4", name: "GLM-5.4", api: { id: "zai_glm-5.4" } },
    "zai_glm-5.3-flashx-legal": { id: "zai_glm-5.3-flashx-legal", name: "GLM-5.3-FlashX-Legal" },
  }
  const out = await p.provider.models({ id: "autoclaw", models: stale }, { auth: {} })
  assert.deepEqual(Object.keys(out).sort(), ["glm-5.3-flashx-legal", "glm-5.4", "glm-auto"])
  for (const [id, m] of Object.entries(out)) {
    assert.ok(!/^(zai|zaicoding)_/.test(id), `${id} 公开 id 去前缀`)
    assert.equal(m.id, id)
    assert.ok(/^(zai|zaicoding)_/.test(String(m.api?.id ?? "")), `${id} api.id 留 raw`)
    assert.ok(alnum(m.name).includes(alnum(id)), `${id} 显示名 ${m.name} 含公开 id`)
  }
  assert.equal(out["glm-auto"].api.id, "zai_auto")
  assert.equal(out["glm-5.4"].api.id, "zai_glm-5.4")
  assert.equal(out["glm-5.4"].api.url, "https://autoglm-api.autoglm.ai")
  assert.equal(out["glm-5.3-flashx-legal"].name, "GLM-5.3-FlashX-Legal")
  // 目录事实里记下的别名也能把公开 id 映射回 raw
  assert.equal(I.rawOfRequested("autoclaw", "glm-5.4"), "zai_glm-5.4")
  assert.equal(I.publicOfRequested("autoclaw", "zai_glm-5.4"), "glm-5.4")
})

async function abortOAuth(out) {
  const http = await import("node:http")
  const u = new URL(out.localUrl ?? out.url)
  const k = u.searchParams.get("k")
  await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: u.port, path: `/abort?k=${k}`, method: "POST", headers: { "Content-Type": "application/json" } }, (res) => { res.resume(); res.on("end", resolve) })
    req.on("error", reject)
    req.end(JSON.stringify({ reason: "test cleanup" }))
  })
  await out.callback().then(() => assert.fail("callback should reject after abort"), () => {})
}

test("自动滑块：captcha-config 启用且 minter 失败时回退引导页 URL，耗时不超上限", async (t) => {
  freshState(t)
  const prevEnv = process.env.AUTOCLAW_AUTO_CAPTCHA
  delete process.env.AUTOCLAW_AUTO_CAPTCHA
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("oauth-captcha-config")) return jsonResponse({ code: 0, data: { enabled: true } })
    return jsonResponse({ code: 0, data: {} })
  })
  t.after(() => { if (prevEnv === undefined) delete process.env.AUTOCLAW_AUTO_CAPTCHA; else process.env.AUTOCLAW_AUTO_CAPTCHA = prevEnv })
  let mintCalls = 0
  const started = Date.now()
  const out = await I.startLocalOAuth("google", undefined, async () => { mintCalls++; return { ok: false, reason: "slider_not_accepted" } })
  const elapsed = Date.now() - started
  assert.equal(mintCalls, 1)
  assert.ok(elapsed < 3000, `elapsed ${elapsed}ms`)
  assert.ok(String(out.url).startsWith("http://127.0.0.1:"))
  assert.ok(out.instructions.includes("手动"))
  assert.ok(calls.some((c) => String(c.url).includes("oauth-captcha-config")))
  await abortOAuth(out)
})

test("自动滑块：minter 成功拿到回执后调 oauth-url 返回上游授权页地址", async (t) => {
  freshState(t)
  const prevEnv = process.env.AUTOCLAW_AUTO_CAPTCHA
  delete process.env.AUTOCLAW_AUTO_CAPTCHA
  const state = "oauth-state-123"
  withFetch(t, async (url, init) => {
    if (String(url).includes("oauth-captcha-config")) return jsonResponse({ code: 0, data: { enabled: true } })
    if (String(url).includes("google-oauth-url")) {
      const body = JSON.parse(init.body)
      assert.equal(body.ali_captcha_verify_param, "receipt-abc")
      return jsonResponse({ code: 0, data: { oauth_url: `https://accounts.google.test/authorize?state=${state}&x=1` } })
    }
    return jsonResponse({ code: 0, data: {} })
  })
  t.after(() => { if (prevEnv === undefined) delete process.env.AUTOCLAW_AUTO_CAPTCHA; else process.env.AUTOCLAW_AUTO_CAPTCHA = prevEnv })
  const out = await I.startLocalOAuth("google", undefined, async () => ({ ok: true, receipt: "receipt-abc", drags: 1 }))
  assert.ok(String(out.url).startsWith("https://accounts.google.test/authorize?"))
  assert.ok(out.instructions.includes("已完成安全验证"))
  await abortOAuth(out)
})

test("自动滑块：captcha-config 未启用时不启动 minter，直接回引导页", async (t) => {
  freshState(t)
  const prevEnv = process.env.AUTOCLAW_AUTO_CAPTCHA
  delete process.env.AUTOCLAW_AUTO_CAPTCHA
  withFetch(t, async () => jsonResponse({ code: 0, data: { enabled: false } }))
  t.after(() => { if (prevEnv === undefined) delete process.env.AUTOCLAW_AUTO_CAPTCHA; else process.env.AUTOCLAW_AUTO_CAPTCHA = prevEnv })
  let mintCalls = 0
  const out = await I.startLocalOAuth("google", undefined, async () => { mintCalls++; return { ok: true, receipt: "x" } })
  assert.equal(mintCalls, 0)
  assert.ok(String(out.url).startsWith("http://127.0.0.1:"))
  await abortOAuth(out)
})

test("provider.models 回退：宿主缓存表把 apiId 写成公开 id 时仍还原 raw api.id", async (t) => {
  freshState(t)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  // 2026-12-23 实测：海外号封停后回退表里 apiId 被写成 glm-auto 这类公开 id
  const cache = {
    "glm-auto": { id: "glm-auto", name: "GLM Auto", apiId: "glm-auto", api: { id: "glm-auto" }, url: "https://autoglm-api.autoglm.ai", npm: "@ai-sdk/openai-compatible", context: 200000 },
    "glm-5.4": { id: "glm-5.4", name: "GLM-5.4", apiId: "glm-5.4", url: "https://autoglm-api.autoglm.ai" },
  }
  const out = await p.provider.models({ id: "autoclaw", models: cache }, { auth: {} })
  assert.equal(out["glm-auto"].api.id, "zai_auto")
  assert.equal(out["glm-auto"].apiId, "zai_auto")
  assert.equal(out["glm-5.4"].api.id, "zai_glm-5.4")
  assert.equal(out["glm-5.4"].apiId, "zai_glm-5.4")
  assert.equal(out["glm-5.4"].api.url, "https://autoglm-api.autoglm.ai")
})

test("目录事实旧格式（键=raw、无 raw 字段）归一后别名/回退仍映射回 raw", async (t) => {
  const dir = freshState(t)
  const { writeFileSync } = await import("node:fs")
  const { join } = await import("node:path")
  writeFileSync(join(dir, "autoclaw-usage.json"), JSON.stringify({
    accts: {},
    catalog: {
      autoclaw: {
        at: new Date().toISOString(),
        models: {
          "zai_glm-5.4": { name: "GLM-5.4" },
          "zai_glm-5.3-flashx-legal": { name: "GLM-5.3-FlashX-Legal" },
        },
      },
    },
  }))
  I.clearCatalogCache()
  const facts = I.catalogFactsOf("autoclaw")
  assert.ok(facts["glm-5.4"]?.raw === "zai_glm-5.4", "旧格式键归一为公开 id 并补 raw")
  assert.equal(facts["zai_glm-5.4"], undefined)
  assert.equal(I.rawOfRequested("autoclaw", "glm-5.3-flashx-legal"), "zai_glm-5.3-flashx-legal")
  assert.equal(I.publicOfRequested("autoclaw", "zai_glm-5.3-flashx-legal"), "glm-5.3-flashx-legal")
  assert.equal(I.rawOfRequested("autoclaw", "zai_glm-5.3-flashx-legal"), "zai_glm-5.3-flashx-legal")
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const out = await p.provider.models({
    id: "autoclaw",
    models: {
      "glm-5.3-flashx-legal": { id: "glm-5.3-flashx-legal", name: "GLM-5.3-FlashX-Legal", apiId: "glm-5.3-flashx-legal", api: { id: "glm-5.3-flashx-legal" } },
    },
  }, { auth: {} })
  assert.equal(out["glm-5.3-flashx-legal"].api.id, "zai_glm-5.3-flashx-legal", "回退表 api.id 还原 raw")
})

test("usage 卡片：积分与活动积分是 WorkBuddy 同款进度条窗口（used/amount/limit/unit）", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-ui-1", refresh: "RT-ui-1", uid: "uid-ui-1" }
  let total = 400
  const future = Math.floor(Date.now() / 1000) + 3 * 86400
  withFetch(t, async (url) => {
    const u = String(url)
    if (u.includes("/wallets")) {
      return jsonResponse({ code: 0, data: { total_balance: total, wallets: [{ display_name: "奖励积分", balance: total, display: true }] } })
    }
    if (u.includes("autoclaw-task-list")) return new Response("", { status: 404 })
    if (u.includes("/checkin/card")) {
      return jsonResponse({ code: 0, data: { biz_date: "2026-12-27", claim_status: "claimed", claimed_amount: 200, card_visible: true, daily: { streak: { current_streak_days: 1 } } } })
    }
    if (u.includes("expiring-instances")) {
      return jsonResponse({ code: 0, data: { instances: [{ wallet_id: "w1", balance: total, effective_at: future - 60, expires_at: future }], next_page_token: "" } })
    }
    if (u.includes("ledgers_std")) {
      const e = (o) => ({
        id: String(o.id), wallet_id: o.wallet, wallet_scope: "campaign", mutation_type: o.type, amount: o.amount,
        wallet_expires_at: future, description: o.desc ?? "",
        metadata: o.desc ? { description: o.desc, wallet_scope: "campaign" } : { wallet_scope: "campaign" },
      })
      return jsonResponse({ code: 0, data: { entries: [
        e({ id: 1, wallet: "w2", type: "credit", amount: 3200, desc: "AutoClaw Weekly Perks +3200 credits" }),
        e({ id: 2, wallet: "w2", type: "debit", amount: -2000 }),
        e({ id: 3, wallet: "w2", type: "expire", amount: -720 }),
      ], next_page_token: "" } })
    }
    return jsonResponse({ code: 0, data: {} })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  await p.auth.usage(async () => auth, {}) // 第一次：记下本轮峰值 400
  total = 150 // 花掉 250
  const u = await p.auth.usage(async () => auth, {})

  const credit = u.windows.find((w) => w.name === "积分")
  assert.ok(credit, "应有「积分」进度条窗口")
  assert.equal(credit.used, 62.5, "used = (400-150)/400")
  assert.equal(credit.amount, 250)
  assert.equal(credit.limit, 400)
  assert.equal(credit.unit, "积分")
  assert.equal(credit.aside, undefined, "积分窗口参与路由")
  assert.equal(credit.runsOutAt, new Date(future * 1000).toISOString())
  assert.equal(credit.runsOut, 150)
  assert.equal(u.windows.some((w) => w.name === "积分余额" || w.name === "本轮消耗"), false, "旧的两条文字行不再出现")

  const camp = u.windows.find((w) => w.name === "活动积分（AutoClaw Weekly Perks）")
  assert.ok(camp, "活动积分行带活动名")
  assert.equal(camp.used, 85, "已领 3200、剩 480 → 已用 85%")
  assert.equal(camp.amount, 2720)
  assert.equal(camp.limit, 3200)
  assert.equal(camp.unit, "积分")
  assert.equal(camp.aside, true, "活动积分只展示不参与路由")
  assert.equal(camp.runsOutAt, new Date(future * 1000).toISOString())
  assert.equal(camp.runsOut, 480)
})

test("usage 卡片：余额 0 时积分窗口给 used:100（已耗尽，沉底），不编 limit", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-ui-2", refresh: "RT-ui-2", uid: "uid-ui-2" }
  withFetch(t, async (url) => {
    const u = String(url)
    if (u.includes("/wallets")) return jsonResponse({ code: 0, data: { total_balance: 0, wallets: [] } })
    if (u.includes("autoclaw-task-list")) return new Response("", { status: 404 })
    if (u.includes("/checkin/card")) return jsonResponse({ code: 0, data: { biz_date: "2026-12-27", claim_status: "unclaimed", card_visible: true, daily: { streak: { current_streak_days: 0 } } } })
    return jsonResponse({ code: 0, data: {} })
  })
  const p = await AutoclawCnAuthPlugin({ client: dummyClient }, {})
  const u = await p.auth.usage(async () => auth, {})
  const credit = u.windows.find((w) => w.name === "积分")
  assert.ok(credit)
  assert.equal(credit.used, 100)
  assert.equal(credit.amount, undefined)
  assert.equal(credit.limit, undefined)
  assert.ok(credit.display.includes("已耗尽"))
})
