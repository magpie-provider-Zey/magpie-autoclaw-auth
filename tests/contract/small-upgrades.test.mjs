import test from "node:test"
import assert from "node:assert/strict"
import { AutoclawAuthPlugin, AutoclawCnAuthPlugin, _internal as I } from "../../index.mjs"
import { freshState, withFetch, jsonResponse, sseResponse, fakeAuth, readAll } from "../helpers.mjs"

const OURS = "https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions"
const CN_OURS = "https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions"
const dummyClient = { auth: { set: async () => {} } }
const chatBody = (model) => JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] })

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

test("验证码回执失败闭合：/captcha 空回执 400 {ok:false}；引导页只在 response.ok && body.ok===true 才通过", async (t) => {
  freshState(t)
  const prevEnv = process.env.AUTOCLAW_AUTO_CAPTCHA
  delete process.env.AUTOCLAW_AUTO_CAPTCHA
  t.after(() => { if (prevEnv === undefined) delete process.env.AUTOCLAW_AUTO_CAPTCHA; else process.env.AUTOCLAW_AUTO_CAPTCHA = prevEnv })
  withFetch(t, async (url) => {
    if (String(url).includes("oauth-captcha-config")) return jsonResponse({ code: 0, data: { enabled: false } })
    return jsonResponse({ code: 0, data: {} })
  })
  const html = I.guidePageHtml("google", "abc123")
  assert.ok(html.includes("response.ok && body.ok===true"), "只有服务端 {ok:true} 才置通过")
  assert.ok(!html.includes("__acReceiptSent=true"), ".catch 不再无条件置位")
  const out = await I.startLocalOAuth("google", undefined, async () => ({ ok: false, reason: "test" }))
  const u = new URL(out.url)
  const http = await import("node:http")
  const post = (body) => new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: u.port, path: `/captcha?k=${u.searchParams.get("k")}`, method: "POST",
      headers: { "Content-Type": "application/json" },
    }, (res) => {
      let text = ""
      res.on("data", (c) => { text += c })
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text || "{}") }))
    })
    req.on("error", reject)
    req.end(JSON.stringify(body))
  })
  const empty = await post({ receipt: "   " })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.ok, false)
  const good = await post({ receipt: "r-1" })
  assert.equal(good.status, 200)
  assert.equal(good.body.ok, true)
  await abortOAuth(out)
})

test("登录码翻译：631002/630014 刷新与发码错误带中文提示；401001 归为登录失效", async (t) => {
  freshState(t)
  withFetch(t, async () => jsonResponse({ code: 631002, msg: "risk control missing" }, 200))
  await assert.rejects(() => I.refreshTokens("RT-hint-1", []), (e) => e.message.includes("风控验证") && e.message.includes("risk control missing"))

  freshState(t)
  withFetch(t, async () => jsonResponse({ code: 630014, msg: "too many" }, 200))
  const cn = await AutoclawCnAuthPlugin({ client: dummyClient }, {})
  await assert.rejects(() => cn.auth.methods[0].authorize({ phone: "13800138000" }), (e) => e.message.includes("临时限流") && e.message.includes("发送验证码失败"))

  freshState(t)
  withFetch(t, async () => jsonResponse({ code: 401001, msg: "Invalid token" }, 401))
  await assert.rejects(() => I.refreshTokens("RT-hint-2", []), (e) => e.signIn === "expired")
})

test("额度用尽 403→429 带 Retry-After：无 resetAt 用首档 900，有 24h 重置封顶 6h", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-q-1", refresh: "RT-q-1", uid: "uid-q-1" }
  const key = I.signinAccountKey("autoclaw", auth)
  const plain = await I.quotaRefusal(
    new Response(JSON.stringify({ code: 810000, message: "GLM-5.4 free quota used up." }), { status: 403 }),
    { accountKey: key, model: "glm-5.4", providerId: "autoclaw" },
  )
  assert.equal(plain.status, 429)
  assert.equal(plain.headers.get("retry-after"), "900")
  const stated = await I.quotaRefusal(
    new Response(JSON.stringify({ code: 810000, message: "免费额度已用完，24 小时后重置" }), { status: 403 }),
    { accountKey: key, model: "glm-5.5", providerId: "autoclaw" },
  )
  assert.equal(stated.status, 429)
  assert.equal(stated.headers.get("retry-after"), "21600")
})

test("冷却 epoch：noteRisk 后旧 epoch clear 不清，同 epoch clear 清；无 epoch 保持旧行为", () => {
  let now = 0
  const cd = I.createAccountCooldown({ now: () => now })
  const r1 = cd.noteRisk("k")
  assert.ok(r1.epoch > 0)
  assert.equal(cd.get("k").epoch, r1.epoch)
  const r2 = cd.noteRisk("k")
  assert.ok(r2.epoch > r1.epoch)
  assert.equal(cd.clear("k", r1.epoch), false)
  assert.notEqual(cd.blocked("k"), null, "旧 epoch 不能清掉新风控")
  assert.equal(cd.clear("k", r2.epoch), true)
  assert.equal(cd.blocked("k"), null)
  cd.noteRisk("k2")
  cd.clear("k2")
  assert.equal(cd.blocked("k2"), null)
})

test("810001 高峰限流：自动重试一次后 2xx 成功；两次都 810001 只发两发并回 429 保留文案", async (t) => {
  freshState(t)
  let n = 0
  const okBody = sseResponse([
    `data: {"id":"1","object":"chat.completion.chunk","model":"zai_glm-5.4","choices":[{"delta":{"content":"hi"}}]}\n\n`,
    "data: [DONE]\n\n",
  ])
  withFetch(t, async (url, init) => {
    if (String(url).includes("/chat/completions")) {
      n++
      if (n === 1) return jsonResponse({ code: 810001, message: "当前为访问高峰，请稍后再试" })
      return okBody
    }
    return jsonResponse({ code: 0, data: {} })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = fakeAuth({ uid: "uid-peak-1" })
  const loader = await p.auth.loader(async () => auth)
  const res = await loader.fetch(OURS, { method: "POST", headers: new Headers({ "Content-Type": "application/json" }), body: chatBody("glm-5.4") })
  assert.equal(res.status, 200)
  assert.ok((await readAll(res)).includes('"content":"hi"'))
  assert.equal(n, 2)

  freshState(t)
  let m = 0
  withFetch(t, async () => { m++; return jsonResponse({ code: 810001, message: "当前为访问高峰，请稍后再试" }) })
  const p2 = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const loader2 = await p2.auth.loader(async () => fakeAuth({ uid: "uid-peak-2" }))
  const failed = await loader2.fetch(OURS, { method: "POST", headers: new Headers({ "Content-Type": "application/json" }), body: chatBody("glm-5.4") })
  assert.equal(failed.status, 429)
  assert.equal(m, 2, "每请求最多重试一次")
  const e = (await failed.json()).error
  assert.ok(e.message.includes("访问高峰"))
})

test("轮换写回失败：usage 卡片提示且不含令牌明文；写回恢复后提示消失", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-uns-1", refresh: "RT-uns-1", uid: "uid-uns-1" }
  let fail = true
  const sets = []
  const client = { auth: { set: async (o) => { sets.push(o); if (fail) throw new Error("EACCES") } } }
  withFetch(t, async (url) => {
    if (String(url).includes("/wallets") || String(url).includes("/wallet")) return jsonResponse({ code: 0, data: { total_balance: 100, wallets: [] } })
    if (String(url).includes("autoclaw-task-list")) return jsonResponse({ code: 0, data: [] })
    return jsonResponse({ code: 0, data: {} })
  })
  I.unsavedRenewals.set("RT-uns-1", { id: "autoclaw", body: { ...auth, access: "AT-uns-new", refresh: "RT-uns-new" } })
  const p = await AutoclawAuthPlugin({ client }, {})
  const u = await p.auth.usage(async () => auth, {})
  assert.ok(u.error === undefined, JSON.stringify(u))
  const note = (u.windows ?? []).find((w) => w.display && w.display.includes("续期成功但还没写进存储"))
  assert.ok(note, "usage 卡片应有写回失败提示")
  assert.ok(note.display.includes("重新登录或检查存储权限"))
  const dump = JSON.stringify(u)
  assert.ok(!dump.includes("AT-uns-1") && !dump.includes("RT-uns-1") && !dump.includes("AT-uns-new") && !dump.includes("RT-uns-new"))
  assert.ok(sets.length >= 1, "saveUnsaved 继续自愈写回")
  fail = false
  const u2 = await p.auth.usage(async () => auth, {})
  assert.equal((u2.windows ?? []).some((w) => w.display && w.display.includes("续期成功但还没写进存储")), false)
})

test("auth.refresh 接 client.auth.lock：锁内新 RT 直接采用不打上游；锁失败不续期；无 lock 走旧路", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-lock-1", refresh: "RT-lock-1", uid: "uid-lock-1", accountId: "Tester" }
  const held = { type: "oauth", access: "AT-lock-new", refresh: "RT-lock-new", uid: "uid-lock-1", expires: Date.now() + 3600_000 }
  const calls1 = withFetch(t, async () => { throw new Error("should not fetch") })
  let lockCalls = 0
  const client = { auth: { set: async () => {}, lock: async (opts, fn) => { lockCalls++; assert.equal(opts.path.id, "autoclaw"); return fn(held) } } }
  const p = await AutoclawAuthPlugin({ client }, {})
  const out = await p.auth.refresh(auth)
  assert.equal(lockCalls, 1)
  assert.equal(out.access, "AT-lock-new")
  assert.equal(out.refresh, "RT-lock-new")
  assert.equal(calls1.length, 0)

  freshState(t)
  const calls2 = withFetch(t, async () => { throw new Error("should not fetch") })
  const badClient = { auth: { set: async () => {}, lock: async () => { throw new Error("plugin-auth.json can't be read") } } }
  const p2 = await AutoclawAuthPlugin({ client: badClient }, {})
  await assert.rejects(() => p2.auth.refresh(auth), (e) => e.lockFailed === true)
  assert.equal(calls2.length, 0)

  freshState(t)
  const calls3 = withFetch(t, async () => jsonResponse({ code: 0, data: { access_token: "AT-plain-new", refresh_token: "RT-plain-new", expires_in: 3600 } }))
  const p3 = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
  const out3 = await p3.auth.refresh({ ...auth, refresh: "RT-plain-1", uid: "uid-plain-1" })
  assert.equal(out3.access, "AT-plain-new")
  assert.equal(calls3.length, 1)
})

test("auth.refresh 返回的 message 带上次写回失败提示（脱敏无令牌）", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-msg-1", refresh: "RT-msg-1", uid: "uid-msg-1", accountId: "Tester" }
  I.unsavedRenewals.set("RT-msg-1", { id: "autoclaw", body: { ...auth, access: "AT-msg-new", refresh: "RT-msg-new" } })
  withFetch(t, async () => jsonResponse({ code: 0, data: { access_token: "AT-msg-2", refresh_token: "RT-msg-2", expires_in: 3600 } }))
  const p = await AutoclawAuthPlugin({ client: { auth: { set: async () => {} } } }, {})
  const out = await p.auth.refresh(auth)
  assert.ok(out.message && out.message.includes("续期成功但还没写进存储"), String(out.message))
  assert.ok(!out.message.includes("AT-msg") && !out.message.includes("RT-msg"))
})

test("锁内写回：refreshShared 的 afterRenew 在锁回调返回前执行（锁释放前已落盘）", async (t) => {
  freshState(t)
  const order = []
  const client = {
    auth: {
      set: async () => { order.push("set") },
      lock: async (opts, fn) => {
        order.push("lock-in")
        const out = await fn({ type: "oauth", access: "AT-old", refresh: "RT-old-1", uid: "uid-old" })
        order.push("lock-out")
        return out
      },
    },
  }
  withFetch(t, async () => jsonResponse({ code: 0, data: { access_token: "AT-new", refresh_token: "RT-new-1", expires_in: 3600 } }))
  const out = await I.refreshShared("RT-old-1", ["https://h"], {
    accountKey: "k-old", providerId: "autoclaw", client, uid: "uid-old",
    afterRenew: async () => { order.push("afterRenew"); await client.auth.set() },
  })
  assert.equal(out.access, "AT-new")
  assert.deepEqual(order, ["lock-in", "afterRenew", "set", "lock-out"])
})

test("锁内写回：锁内已轮换了新 RT 时不覆盖存储", async (t) => {
  freshState(t)
  let setCalls = 0
  const held = { type: "oauth", access: "AT-held", refresh: "RT-held-other", uid: "uid-x" }
  const client = { auth: { set: async () => { setCalls++ }, lock: async (opts, fn) => fn(held) } }
  withFetch(t, async () => jsonResponse({ code: 0, data: { access_token: "AT-z", refresh_token: "RT-z", expires_in: 3600 } }))
  const seen = []
  const out = await I.refreshShared("RT-mine-1", ["https://h"], {
    accountKey: "k-x", providerId: "autoclaw", client, uid: "uid-x",
    afterRenew: async (t2, spentToken, h) => {
      seen.push(spentToken)
      if (h && h.type === "oauth" && I.bareToken(h.refresh ?? "") === spentToken) await client.auth.set()
    },
  })
  assert.equal(out.access, "AT-held")
  assert.equal(setCalls, 0)
})
