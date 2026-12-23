import test from "node:test"
import assert from "node:assert/strict"
import { createPacingGate, createAccountCooldown, retryAfterMsFromHeaders } from "../../pacing.mjs"

const tick = () => new Promise((r) => setTimeout(r, 0))

test("不同 key 互不影响", async () => {
  let now = 0
  const gate = createPacingGate({ minIntervalMs: 1000, jitter: 0, maxInFlight: 1, now, sleep: async () => {} })
  const relA = await gate.acquire("a")
  const relB = await gate.acquire("b")
  assert.equal(typeof relA, "function")
  assert.equal(typeof relB, "function")
  relA()
  relB()
})

test("同 key 并发上限 maxInFlight", async () => {
  let now = 0
  const gate = createPacingGate({ minIntervalMs: 0, jitter: 0, maxInFlight: 2, now, sleep: async () => {} })
  const r1 = await gate.acquire("k")
  const r2 = await gate.acquire("k")
  let third = false
  const p3 = gate.acquire("k").then((rel) => { third = true; return rel })
  await tick()
  assert.equal(third, false)
  r1()
  const r3 = await p3
  assert.equal(third, true)
  r2(); r3()
})

test("同 key 两次起始间隔至少 minIntervalMs", async () => {
  let now = 0
  const sleepers = []
  const gate = createPacingGate({
    minIntervalMs: 1000,
    jitter: 0,
    maxInFlight: 2,
    now: () => now,
    sleep: (ms) => new Promise((resolve) => sleepers.push({ at: now + ms, resolve })),
  })
  const r1 = await gate.acquire("k")
  let second = false
  const p2 = gate.acquire("k").then((rel) => { second = true; return rel })
  await tick()
  assert.equal(second, false)
  r1()
  await tick()
  assert.equal(second, false)
  assert.equal(sleepers.length, 1)
  assert.equal(sleepers[0].at, 1000)
  now = 1000
  sleepers[0].resolve()
  const r2 = await p2
  assert.equal(second, true)
  r2()
})

test("abort 的排队请求尽快抛错且不占槽", async () => {
  let now = 0
  const gate = createPacingGate({ minIntervalMs: 10000, jitter: 0, maxInFlight: 1, now, sleep: async () => {} })
  const r1 = await gate.acquire("k")
  const ac = new AbortController()
  const p = gate.acquire("k", ac.signal)
  ac.abort()
  await assert.rejects(p, (e) => e?.name === "AbortError")
  r1()
  const r2 = await gate.acquire("k")
  assert.equal(typeof r2, "function")
  r2()
})

test("cooldown: 429 Retry-After 秒数 / HTTP 日期 / retry-after-ms", () => {
  const now = Date.parse("2026-12-23T00:00:00Z")
  assert.equal(retryAfterMsFromHeaders(new Headers({ "retry-after": "5" }), now), 5000)
  assert.equal(retryAfterMsFromHeaders(new Headers({ "retry-after-ms": "1500" }), now), 1500)
  const date = new Date(now + 90_000).toUTCString()
  const ms = retryAfterMsFromHeaders(new Headers({ "retry-after": date }), now)
  assert.ok(ms >= 89_000 && ms <= 91_000)
  assert.equal(retryAfterMsFromHeaders(new Headers({}), now), undefined)
})

test("cooldown: noteLimit 夹在 [1s, 30m]，blocked 给出秒数", () => {
  let now = 0
  const cd = createAccountCooldown({ now: () => now })
  cd.noteLimit("k", new Headers({ "retry-after": "5" }))
  const b = cd.blocked("k")
  assert.equal(b.retryAfterSeconds, 5)
  now += 5000
  assert.equal(cd.blocked("k"), null)
  cd.noteLimit("k2", new Headers({ "retry-after": "999999" }))
  assert.equal(cd.blocked("k2").retryAfterSeconds, 30 * 60)
  cd.noteLimit("k3", new Headers({ "retry-after": "0" }))
  assert.equal(cd.blocked("k3").retryAfterSeconds, 1)
  cd.noteLimit("k4", new Headers({}))
  assert.equal(cd.blocked("k4").retryAfterSeconds, 60)
})

test("cooldown: 风控指数退避 30s→60s→… 封顶 10m，clear 清零", () => {
  let now = 0
  const cd = createAccountCooldown({ now: () => now })
  assert.equal(cd.noteRisk("k").retryAfterSeconds, 30)
  assert.equal(cd.blocked("k").retryAfterSeconds, 30)
  now = 30_000
  assert.equal(cd.blocked("k"), null)
  assert.equal(cd.noteRisk("k").retryAfterSeconds, 60)
  now += 60_000
  assert.equal(cd.noteRisk("k").retryAfterSeconds, 120)
  now += 120_000
  let last = 0
  for (let i = 0; i < 10; i++) {
    last = cd.noteRisk("k").retryAfterSeconds
  }
  assert.equal(last, 600)
  cd.clear("k")
  assert.equal(cd.blocked("k"), null)
  now += 1
  assert.equal(cd.noteRisk("k").retryAfterSeconds, 30)
})

test("cooldown: 不同 key 独立、Map 有上限", () => {
  let now = 0
  const cd = createAccountCooldown({ now: () => now, maxKeys: 3 })
  for (let i = 0; i < 10; i++) cd.noteLimit(`k${i}`, new Headers({ "retry-after": "60" }))
  assert.ok(cd.size() <= 3)
  assert.notEqual(cd.blocked("k9"), null)
  assert.equal(cd.blocked("k0"), null)
})

test("队列在定时器唤醒后被放行（不会永久挂起）", async () => {
  // real timers, small interval: acquire 1st immediately, 2nd must wait for
  // the window and then be granted without anyone releasing.
  const gate = createPacingGate({ minIntervalMs: 40, jitter: 0, maxInFlight: 2 })
  const r1 = await gate.acquire("k")
  const started = Date.now()
  const r2 = await gate.acquire("k")
  assert.equal(typeof r2, "function")
  assert.ok(Date.now() - started >= 20, "second acquire waited for the interval")
  r1()
  r2()
})

test("在途请求占满时：释放后排队请求立刻得到（定时器不抢跑）", async () => {
  const gate = createPacingGate({ minIntervalMs: 0, jitter: 0, maxInFlight: 1 })
  const r1 = await gate.acquire("k")
  const p2 = gate.acquire("k")
  let done = false
  p2.then(() => { done = true })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(done, false)
  r1()
  const r2 = await p2
  assert.equal(done, true)
  r2()
})
