import test from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../../redact.mjs"
import { _internal as I } from "../../index.mjs"
import { freshState, withFetch } from "../helpers.mjs"

test("redactText 去掉 Bearer / Basic / JWT / key=value / 手机号", () => {
  assert.ok(!redactText("Authorization: Bearer abc.def.ghi").includes("abc.def.ghi"))
  assert.ok(!redactText("Basic dXNlcjpwYXNz").includes("dXNlcjpwYXNz"))
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"
  assert.ok(!redactText(`token ${jwt}`).includes(jwt))
  assert.ok(!redactText("access_token=secret123").includes("secret123"))
  assert.ok(!redactText('"api_key": "k-123456"').includes("k-123456"))
  assert.ok(!redactText("phone 13800138000").includes("13800138000"))
  assert.equal(redactText(null), null)
  assert.equal(redactText(123), 123)
  assert.equal(redactText("nothing sensitive here"), "nothing sensitive here")
})

test("_internal.redactText 与模块导出一致", () => {
  assert.equal(I.redactText("Bearer zzz"), redactText("Bearer zzz"))
})

test("signinConfig 默认 signin=false", (t) => {
  freshState(t)
  assert.equal(I.signinConfig({}).signin, false)
  assert.equal(I.signinConfig({}).signinOnUsage, false)
  assert.equal(I.signinConfig({ signin: true }).signin, true)
  assert.equal(I.signinConfig({ signin: "true" }).signin, false)
})

test("maybeSignin 默认不发请求", async (t) => {
  freshState(t)
  const calls = withFetch(t, () => { throw new Error("should not fetch") })
  await I.maybeSignin("AT", "https://autoglm-api.autoglm.ai", {}, "usage", "k")
  await I.maybeSignin("AT", "https://autoglm-api.autoglm.ai", { signin: true }, "usage", "k")
  assert.equal(calls.length, 0)
})

test("humanDragSteps 单调到终点、点数 > 50", async () => {
  const { humanDragSteps, findBrowser } = I.captchaAuto
  const steps = humanDragSteps(10, 100, 300, () => 0.5)
  assert.ok(steps.length > 50)
  const steady = Math.floor(steps.length * 0.95)
  for (let i = 1; i < steady; i++) {
    assert.ok(steps[i].x >= steps[i - 1].x - 0.2, `x 倒退 at ${i}`)
  }
  const last = steps[steps.length - 1]
  assert.ok(Math.abs(last.x - (10 + 300)) <= 1.5)
  assert.equal(typeof findBrowser, "function")
})
