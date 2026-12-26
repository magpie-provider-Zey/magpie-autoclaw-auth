import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { AutoclawAuthPlugin, AutoclawCnAuthPlugin, _internal as I } from "../../index.mjs"
import { freshState, withFetch, jsonResponse, sseResponse, readAll } from "../helpers.mjs"

const dummyClient = { auth: { set: async () => {} } }
const OURS = "https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions"
const CN_OURS = "https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions"
const VENDOR = "您在使用过程中多次违规，账号已被停用。如果您认为被误判，可申请解除封禁。"
const BANNED_BODY = JSON.stringify({ code: 410004, message: "The account has been banned" })
const chatBody = (model) => JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] })
const guard = (calls) => { if (calls.length) throw new Error(`unexpected fetch: ${calls[0].url}`) }

function seq(handler) {
  return (url, init, n) => handler(String(url), init, n)
}

test("停用记录：refresh 看到停用原话 → kept 错误、统一文案、落盘、第二次本地短路", async (t) => {
  const dir = freshState(t)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/userapi/v1/refresh")) return jsonResponse({ code: 400007, msg: VENDOR })
    throw new Error("unexpected " + url)
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-ban-1", refresh: "RT-ban-1", uid: "uid-ban-1", accountId: "t" }
  let threw
  try { await p.auth.refresh(auth) } catch (e) { threw = e }
  assert.ok(threw, "refresh 应抛")
  assert.equal(threw.signIn, "kept")
  assert.ok(threw.message.includes("账号已停用"), threw.message)
  assert.ok(threw.message.includes("账号已被停用"), "带上游原话")
  assert.ok(!threw.message.includes("请重新登录"))
  assert.equal(calls.length, 1)
  const key = I.signinAccountKey("autoclaw", auth)
  assert.ok(I.bannedUntil(key) > Date.now())
  const row = I.bannedBlocked(key)
  assert.ok(row.said.includes("账号已被停用"))
  // 落盘：同一个 autoclaw-usage.json 的 banned 节点，不写令牌明文
  const diskText = readFileSync(join(dir, "autoclaw-usage.json"), "utf8")
  const disk = JSON.parse(diskText)
  assert.ok(disk.banned && disk.banned[key])
  assert.ok(!diskText.includes("AT-ban-1") && !diskText.includes("RT-ban-1"))
  // 新进程读同一个文件仍是停用
  I.setUsageStatePath(join(dir, "autoclaw-usage.json"))
  assert.ok(I.bannedBlocked(key))
  // 第二次 refresh：本地短抛，不再打上游
  await assert.rejects(() => p.auth.refresh(auth), (e) => e.signIn === "kept" && e.banned === true && e.message.includes("账号已停用"))
  assert.equal(calls.length, 1)
})

test("停用记录：refresh 非信封 403 停用原话也要记下并统一文案", async (t) => {
  freshState(t)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/userapi/v1/refresh")) return new Response(BANNED_BODY, { status: 403, headers: { "content-type": "application/json" } })
    throw new Error("unexpected " + url)
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-ban-2", refresh: "RT-ban-2", uid: "uid-ban-2" }
  let threw
  try { await p.auth.refresh(auth) } catch (e) { threw = e }
  assert.equal(threw.signIn, "kept")
  assert.ok(threw.message.includes("账号已停用") && threw.message.includes("The account has been banned"), threw.message)
  const key = I.signinAccountKey("autoclaw", auth)
  assert.ok(I.bannedBlocked(key))
  await assert.rejects(() => p.auth.refresh(auth), (e) => e.signIn === "kept")
  assert.equal(calls.length, 1)
})

test("停用记录：海外聊天 403 410004 → 403 kept 统一文案并记录；第二次本地短路", async (t) => {
  freshState(t)
  const calls = withFetch(t, async (url) => new Response(BANNED_BODY, { status: 403, headers: { "content-type": "application/json" } }))
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-chat-1", refresh: "RT-chat-1", uid: "uid-chat-1" }
  const loader = await p.auth.loader(async () => auth)
  const first = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(first.status, 403)
  assert.equal(first.headers.get("X-Magpie-Sign-In"), "kept")
  const e1 = (await first.json()).error
  assert.equal(e1.type, "permission_error")
  assert.equal(e1.code, 410004, "直接来自上游的封禁保留上游 code")
  assert.ok(e1.message.includes("账号已停用") && e1.message.includes("The account has been banned"), e1.message)
  assert.equal(calls.length, 1)
  const key = I.signinAccountKey("autoclaw", auth)
  assert.ok(I.bannedBlocked(key))
  // 第二次：本地 403，code account_banned，不发上游
  const second = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(second.status, 403)
  assert.equal(second.headers.get("X-Magpie-Sign-In"), "kept")
  const e2 = (await second.json()).error
  assert.equal(e2.code, "account_banned")
  assert.ok(e2.message.includes("账号已停用"))
  assert.equal(calls.length, 1)
})

test("停用记录优先于冷却：有停用记录时客服响应是 403 停用，不是 429 account_cooldown", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => { throw new Error("should not fetch") })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-cold-1", refresh: "RT-cold-1", uid: "uid-cold-1" }
  const loader = await p.auth.loader(async () => auth)
  const key = I.signinAccountKey("autoclaw", auth)
  I.accountCooldown.noteRisk(key, 60_000)
  I.bannedNote(key, "autoclaw", VENDOR)
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 403)
  assert.equal((await res.json()).error.code, "account_banned")
  assert.equal(calls.length, 0)
})

test("停用记录：请求途中记下停用，随后的 both-host 401 分支改回 403 kept 停用", async (t) => {
  freshState(t)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-mid-1", refresh: "RT-mid-1", uid: "uid-mid-1" }
  const loader = await p.auth.loader(async () => auth)
  const key = I.signinAccountKey("autoclaw", auth)
  const calls = withFetch(t, async (url, init, n) => {
    if (n === 1) { I.bannedNote(key, "autoclaw", VENDOR); return jsonResponse({ error: { message: "token expired" } }, 401) }
    if (String(url).includes("/chat/completions")) return jsonResponse({ error: { message: "token expired" } }, 401)
    return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
  })
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 403)
  assert.equal(res.headers.get("X-Magpie-Sign-In"), "kept")
  const e = (await res.json()).error
  assert.equal(e.code, "account_banned")
  assert.ok(e.message.includes("账号已停用"))
  assert.ok(calls.length >= 1)
})

test("停用记录：CN 首次 403 410004 记录并统一文案；二次本地短路", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => new Response(BANNED_BODY, { status: 403, headers: { "content-type": "application/json" } }))
  const p = await AutoclawCnAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-cn-1", refresh: "RT-cn-1", uid: "uid-cn-1" }
  const loader = await p.auth.loader(async () => auth)
  const first = await loader.fetch(CN_OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(first.status, 403)
  assert.equal(first.headers.get("X-Magpie-Sign-In"), "kept")
  assert.ok((await first.json()).error.message.includes("账号已停用"))
  assert.equal(calls.length, 1)
  const key = I.signinAccountKey("autoclaw-cn", auth)
  assert.ok(I.bannedBlocked(key))
  const second = await loader.fetch(CN_OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(second.status, 403)
  assert.equal((await second.json()).error.code, "account_banned")
  assert.equal(calls.length, 1)
})

test("停用记录：无 uid 账号（refresh 哈希键）refresh 记下，loader 用同一键短路", async (t) => {
  freshState(t)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/userapi/v1/refresh")) return jsonResponse({ code: 400007, msg: VENDOR })
    throw new Error("unexpected " + url)
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-nouid-1", refresh: "RT-nouid-1" }
  await assert.rejects(() => p.auth.refresh(auth), (e) => e.signIn === "kept")
  const key = I.signinAccountKey("autoclaw", auth)
  assert.ok(key.startsWith("autoclaw|tok:"))
  assert.ok(I.bannedBlocked(key))
  const loader = await p.auth.loader(async () => auth)
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 403)
  assert.equal(calls.length, 1)
})

test("usage：已有停用记录时 410000 不再说「请重新登录」，改说停用原话并 kept", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-usage-1", refresh: "RT-usage-1", uid: "uid-usage-1" }
  const key = I.signinAccountKey("autoclaw", auth)
  I.bannedNote(key, "autoclaw", VENDOR)
  withFetch(t, async (url) => {
    if (String(url).includes("/wallets") || String(url).includes("/wallet")) return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
    if (String(url).includes("/chat/completions")) return jsonResponse({ error: { message: "token expired" } }, 401)
    return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const u = await p.auth.usage(async () => auth, {})
  assert.equal(u.signIn, "kept")
  assert.deepEqual(u.windows, [])
  assert.ok(u.error.includes("账号已停用"), u.error)
  assert.ok(u.error.includes("账号已被停用"), "带上游原话")
  assert.ok(!u.error.includes("请重新登录"), u.error)
  assert.ok(!u.error.includes("拒绝了当前登录"), u.error)
})

test("usage：钱包 403 410004 停用 → 记录并统一文案；task 路由的停用也记下", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-usage-2", refresh: "RT-usage-2", uid: "uid-usage-2" }
  withFetch(t, async (url) => {
    if (String(url).includes("/wallets")) return new Response(JSON.stringify({ code: 410004, message: "账号已被封禁" }), { status: 403, headers: { "content-type": "application/json" } })
    return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const u = await p.auth.usage(async () => auth, {})
  assert.equal(u.signIn, "kept")
  assert.ok(u.error.includes("账号已停用") && u.error.includes("账号已被封禁"), u.error)
  assert.ok(I.bannedBlocked(I.signinAccountKey("autoclaw", auth)))

  // 第二条：钱包全 410000，task-list 401 410004 → usage 仍说停用（不叫他重登）
  freshState(t)
  const auth2 = { type: "oauth", access: "AT-usage-3", refresh: "RT-usage-3", uid: "uid-usage-3" }
  withFetch(t, async (url) => {
    if (String(url).includes("autoclaw-task-list")) return new Response(BANNED_BODY, { status: 401, headers: { "content-type": "application/json" } })
    return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
  })
  const u2 = await p.auth.usage(async () => auth2, {})
  assert.equal(u2.signIn, "kept")
  assert.ok(u2.error.includes("账号已停用"), u2.error)
  assert.ok(!u2.error.includes("请重新登录"), u2.error)
  assert.ok(I.bannedBlocked(I.signinAccountKey("autoclaw", auth2)))
})

test("usage：无停用记录的 410000 仍是原来的「请重新登录」文案（不误判）", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-usage-4", refresh: "RT-usage-4", uid: "uid-usage-4" }
  withFetch(t, async () => jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" }))
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const u = await p.auth.usage(async () => auth, {})
  assert.ok(u.error.includes("积分接口拒绝了当前登录"), u.error)
  assert.equal(I.bannedBlocked(I.signinAccountKey("autoclaw", auth)), null)
})

test("checkin：已有停用记录时不打上游，抛 kept 统一文案", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => { throw new Error("should not fetch") })
  const auth = { type: "oauth", access: "AT-ck-1", refresh: "RT-ck-1", uid: "uid-ck-1" }
  I.bannedNote(I.signinAccountKey("autoclaw", auth), "autoclaw", VENDOR)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  let threw
  try { await p.auth.checkin(async () => auth) } catch (e) { threw = e }
  assert.ok(threw)
  assert.equal(threw.signIn, "kept")
  assert.equal(threw.banned, true)
  assert.ok(threw.message.includes("账号已停用"))
  assert.equal(calls.length, 0)
})

test("checkin：连签卡片回 410004 停用原话 → 记下并抛 kept 统一文案（不报卡片失败）", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-ck-2", refresh: "RT-ck-2", uid: "uid-ck-2" }
  withFetch(t, async (url) => {
    if (String(url).includes("autoclaw-task-list")) return new Response("", { status: 404 })
    if (String(url).includes("/checkin/card")) return jsonResponse({ code: 410004, message: "账号已被封禁" })
    if (String(url).includes("/userapi/v1/user-info")) return jsonResponse({ code: 0, data: {} })
    return jsonResponse({ code: 0, data: {} })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  let threw
  try { await p.auth.checkin(async () => auth) } catch (e) { threw = e }
  assert.ok(threw, "应抛停用错误")
  assert.equal(threw.signIn, "kept")
  assert.ok(threw.message.includes("账号已停用") && threw.message.includes("账号已被封禁"), threw.message)
  assert.ok(I.bannedBlocked(I.signinAccountKey("autoclaw", auth)))
})

test("checkinCard：正常 code 0 信封返回卡片结果，不再误报「连续签到卡片无响应」", async (t) => {
  freshState(t)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/checkin/card")) {
      return jsonResponse({ code: 0, msg: "success", data: { biz_date: "2026-12-27", claim_status: "claimed", claimed_amount: 200, card_visible: true, daily: { streak: { current_streak_days: 3 } } } })
    }
    throw new Error("unexpected " + url)
  })
  const r = await I.checkinCard("AT-card-1", "autoclaw-cn", { accountKey: "autoclaw-cn|uid:uid-card-1", providerId: "autoclaw-cn" })
  assert.equal(r.outcome, "done")
  assert.equal(r.credit, 200)
  assert.equal(r.streak, 3)
  assert.equal(calls.length, 1)
})

test("checkinCard：未领卡片读到后领取成功 → claimed（卡片/领取两条路径都走正常信封）", async (t) => {
  freshState(t)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/checkin/card")) {
      return jsonResponse({ code: 0, msg: "success", data: { biz_date: "2026-12-27", claim_status: "unclaimed", claimed_amount: 0, card_visible: true, daily: { streak: { current_streak_days: 0, projected_current_streak_days: 1 } } } })
    }
    if (String(url).includes("/checkin/claim")) {
      return jsonResponse({ code: 0, msg: "success", data: { result: "success", claimed_amount: 200, streak: { current_streak_days: 1 }, items: [{ replayed: false }] } })
    }
    throw new Error("unexpected " + url)
  })
  const r = await I.checkinCard("AT-card-2", "autoclaw-cn", { accountKey: "autoclaw-cn|uid:uid-card-2", providerId: "autoclaw-cn" })
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, 200)
  assert.equal(r.streak, 1)
  assert.equal(calls.length, 2)
})

test("catalogModels / provider.models：有停用记录时不发请求，回退表带停用原因标记", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => { throw new Error("should not fetch") })
  const auth = { type: "oauth", access: "AT-cat-1", refresh: "RT-cat-1", uid: "uid-cat-1" }
  const key = I.signinAccountKey("autoclaw", auth)
  I.bannedNote(key, "autoclaw", VENDOR)
  assert.equal(await I.catalogModels("autoclaw", "AT-cat-1", {}, undefined, { accountKey: key }), null)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const out = await p.provider.models({ id: "autoclaw", models: I.autoclawModels("autoclaw") }, { auth })
  assert.ok(Object.keys(out).includes("glm-5.4"))
  assert.equal(out[Symbol.for("magpie.fellBack")], true)
  assert.ok(String(out[Symbol.for("magpie.fellBackWhy")]).includes("账号已停用"))
  assert.equal(calls.length, 0)
  // 未登录（auth 空）不带这些标记
  const anon = await p.provider.models({ id: "autoclaw", models: I.autoclawModels("autoclaw") }, { auth: {} })
  assert.equal(anon[Symbol.for("magpie.fellBack")], undefined)
})

test("refreshShared 有停用记录时在 rotatedMemo 之前就短抛", async (t) => {
  freshState(t)
  const calls = withFetch(t, async () => { throw new Error("should not fetch") })
  const key = "autoclaw|uid:uid-rs-1"
  I.bannedNote(key, "autoclaw", VENDOR)
  await assert.rejects(async () => I.refreshShared("RT-rs-1", ["https://autoglm-api.autoglm.ai"], { accountKey: key, providerId: "autoclaw" }),
    (e) => e.signIn === "kept" && e.banned === true && e.message.includes("账号已停用"))
  assert.equal(calls.length, 0)
})

test("停用记录：2xx 成功清除（墓碑）；bannedClear 无记录时不写盘", async (t) => {
  const dir = freshState(t)
  const auth = { type: "oauth", access: "AT-clr-1", refresh: "RT-clr-1", uid: "uid-clr-1" }
  const key = I.signinAccountKey("autoclaw", auth)
  // 过期记录：到期后放行真实请求，2xx 后写墓碑
  const old = Date.now() - 10_000
  I.bannedNote(key, "autoclaw", VENDOR, { now: old, holdMs: 1 })
  assert.equal(I.bannedBlocked(key), null, "到期后不再短路")
  withFetch(t, async () => sseResponse([
    `data: {"id":"1","object":"chat.completion.chunk","model":"zai_glm-5.4","choices":[{"delta":{"content":"ok"}}]}\n\n`,
    "data: [DONE]\n\n",
  ]))
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const loader = await p.auth.loader(async () => auth)
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 200)
  await readAll(res)
  const disk = JSON.parse(readFileSync(join(dir, "autoclaw-usage.json"), "utf8"))
  assert.equal(disk.banned[key].cleared, true)
  assert.equal(I.bannedBlocked(key), null)
  // 已是墓碑再清：不写盘（mtime 不变）
  const before = statSync(join(dir, "autoclaw-usage.json")).mtimeMs
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(I.bannedClear(key), false)
  assert.equal(statSync(join(dir, "autoclaw-usage.json")).mtimeMs, before)
})

test("停用记录：TTL 单元（bannedUntil 到期为 0）、墓碑合并、跨 reload 仍生效", (t) => {
  const dir = freshState(t)
  const key = "autoclaw|uid:uid-ttl-1"
  const t0 = Date.now()
  I.bannedNote(key, "autoclaw", VENDOR, { now: t0, holdMs: 1000 })
  assert.equal(I.bannedUntil(key, t0 + 999), t0 + 1000)
  assert.equal(I.bannedBlocked(key, t0 + 1000), null)
  assert.ok(I.bannedBlocked(key, t0))
  // 模拟第二进程：重读同一文件
  I.setUsageStatePath(join(dir, "autoclaw-usage.json"))
  assert.ok(I.bannedBlocked(key, t0))
  // 清除写墓碑；重读后仍是清除态；更新的停用记录盖过旧墓碑
  I.bannedClear(key, { now: t0 + 1001 })
  I.setUsageStatePath(join(dir, "autoclaw-usage.json"))
  assert.equal(I.bannedBlocked(key, t0 + 1002), null)
  I.bannedNote(key, "autoclaw", VENDOR, { now: t0 + 2000, holdMs: 1000 })
  I.setUsageStatePath(join(dir, "autoclaw-usage.json"))
  assert.ok(I.bannedBlocked(key, t0 + 2500))
})

test("停用记录：两个聊天 host 只回裸 401，钱包 403 410004 → 记停用并回 403 kept 停用（不是 401 expired）", async (t) => {
  freshState(t)
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const auth = { type: "oauth", access: "AT-holds-1", refresh: "RT-holds-1", uid: "uid-holds-1" }
  const loader = await p.auth.loader(async () => auth)
  const key = I.signinAccountKey("autoclaw", auth)
  const calls = withFetch(t, async (url) => {
    const u = String(url)
    if (u.includes("/chat/completions")) return jsonResponse({ error: { message: "token expired" } }, 401)
    if (u.includes("/wallets") && u.includes("autoglm.ai")) return new Response(BANNED_BODY, { status: 403, headers: { "content-type": "application/json" } })
    return jsonResponse({ code: 410000, msg: "用户未登录，请重新登录" })
  })
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 403)
  assert.equal(res.headers.get("X-Magpie-Sign-In"), "kept")
  assert.ok((await res.json()).error.message.includes("账号已停用"))
  assert.ok(I.bannedBlocked(key), "signInHolds 读到的停用原话要记下")
  assert.ok(calls.some((c) => String(c.url).includes("/wallets")))
})

test("停用记录：到期后放行真实请求（仍停用就重新记，411 型不再被旧记录盖住）", async (t) => {
  freshState(t)
  const auth = { type: "oauth", access: "AT-exp-1", refresh: "RT-exp-1", uid: "uid-exp-1" }
  const key = I.signinAccountKey("autoclaw", auth)
  I.bannedNote(key, "autoclaw", VENDOR, { now: Date.now() - 10_000, holdMs: 1 })
  assert.equal(I.bannedBlocked(key), null)
  const calls = withFetch(t, async (url) => {
    if (String(url).includes("/chat/completions")) return new Response(BANNED_BODY, { status: 403, headers: { "content-type": "application/json" } })
    return jsonResponse({ code: 410000 })
  })
  const p = await AutoclawAuthPlugin({ client: dummyClient }, {})
  const loader = await p.auth.loader(async () => auth)
  const res = await loader.fetch(OURS, { method: "POST", body: chatBody("glm-5.4") })
  assert.equal(res.status, 403)
  assert.equal(calls.length, 1, "到期后应真的问一次上游")
  assert.ok(I.bannedUntil(key) > Date.now(), "重新记下停用")
})
