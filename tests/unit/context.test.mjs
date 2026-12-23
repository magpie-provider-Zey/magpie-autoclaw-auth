import test from "node:test"
import assert from "node:assert/strict"
import { _internal as I } from "../../index.mjs"
import { freshState } from "../helpers.mjs"

test("上下文 >= 1M 统一写 1000000，1M 不带 tag", (t) => {
  freshState(t)
  assert.equal(I.normalizeContextLimit(1048576), 1_000_000)
  assert.equal(I.normalizeContextLimit(4_194_304), 1_000_000)
  assert.equal(I.normalizeContextLimit(200000), 200000)
  assert.equal(I.normalizeContextLimit(0), undefined)
  assert.equal(I.normalizeContextLimit("x"), undefined)
  for (const id of ["autoclaw", "autoclaw-cn"]) {
    for (const [key, m] of Object.entries(I.autoclawModels(id))) {
      if (m.limit?.context >= 1_000_000) {
        assert.equal(m.limit.context, 1_000_000, `${id}/${key}`)
        assert.equal(m.tag, undefined, `${id}/${key} 不应有 tag`)
      }
    }
  }
})

test("公开 id 去厂商前缀：glm-auto / glm-auto-fast 保留 200000 并写 200K tag，api.id 留 raw", (t) => {
  freshState(t)
  const m = I.autoclawModels("autoclaw")
  assert.equal(m["glm-auto"].limit.context, 200000)
  assert.equal(m["glm-auto"].tag, "200K")
  assert.equal(m["glm-auto"].api.id, "zai_auto")
  assert.equal(m["glm-auto"].id, "glm-auto")
  assert.equal(m["glm-auto-fast"].tag, "200K")
  assert.equal(m["glm-auto-fast"].api.id, "zai_auto-fast")
  assert.equal(m["glm-5.4"].name, "GLM-5.4")
  assert.equal(m["glm-5.4"].api.id, "zai_glm-5.4")
  assert.equal(m["glm-5.3"].api.id, "zaicoding_glm-5.3")
  assert.equal(m["glm-5.3-flash"].api.id, "zai_glm-5.3-flash")
  assert.ok(m["glm-5.4"])
  assert.ok(I.autoclawModels("autoclaw-cn")["glm-5.4"])
  for (const [id, row] of Object.entries(m)) {
    assert.ok(!/^(zai|zaicoding)_/.test(id), `${id} 公开 id 不得带厂商前缀`)
    assert.equal(row.id, id)
  }
})

test("catalogRow: 1048576→1000000、200000→200K、>=4M→1000000、无 context 不写 limit", (t) => {
  freshState(t)
  const row1 = I.catalogRow({ id: "x-big", name: "X Big", contextWindow: 1048576, maxTokens: 131072, reasoning: true, image: false }, "autoclaw", {}, { api: { url: "u" } })
  assert.equal(row1.limit.context, 1_000_000)
  assert.equal(row1.limit.output, 131072)
  assert.equal(row1.tag, undefined)
  const row2 = I.catalogRow({ id: "x-small", name: "X Small", contextWindow: 200000, maxTokens: 32000, reasoning: true, image: false }, "autoclaw", {}, {})
  assert.equal(row2.limit.context, 200000)
  assert.equal(row2.tag, "200K")
  const row3 = I.catalogRow({ id: "x-huge", name: "X Huge", contextWindow: 4194304, reasoning: false, image: false }, "autoclaw", {}, {})
  assert.equal(row3.limit.context, 1_000_000)
  const row4 = I.catalogRow({ id: "x-unknown", name: "X Unknown", reasoning: false, image: false }, "autoclaw", {}, {})
  assert.equal(row4.limit, undefined)
  assert.equal(row4.tag, undefined)
})

test("catalogRow: 小上下文 + 原 tag 合并，≤16 字", (t) => {
  freshState(t)
  const row = I.catalogRow({ id: "zai_auto", name: "Auto", contextWindow: 200000, maxTokens: 32000, reasoning: true, image: false }, "autoclaw", {}, {})
  assert.equal(row.tag, "200K")
  const merged = I.mergeModelTag("131K", "超长原有标签用于测试合并截断")
  assert.ok(merged.length <= 16)
  assert.ok(merged.startsWith("131K · "))
})

test("mergeModelTag 不拆代理对", (t) => {
  freshState(t)
  const tag = I.mergeModelTag("8K", "😀😀😀😀😀😀😀😀😀😀😀")
  assert.ok(tag.length <= 16)
  // no lone surrogate
  for (let i = 0; i < tag.length; i++) {
    const c = tag.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = tag.charCodeAt(i + 1)
      assert.ok(n >= 0xdc00 && n <= 0xdfff, "high surrogate must be followed by low surrogate")
      i++
    } else {
      assert.ok(!(c >= 0xdc00 && c <= 0xdfff), "no lone low surrogate")
    }
  }
})

test("limitAndTagFor 派生 limit 与 tag", (t) => {
  freshState(t)
  assert.deepEqual(I.limitAndTagFor(258624, 32000, undefined), { limit: { context: 258624, output: 32000 }, tag: "259K" })
  assert.deepEqual(I.limitAndTagFor(1_000_000, 131072, "orig"), { limit: { context: 1_000_000, output: 131072 }, tag: "orig" })
  assert.deepEqual(I.limitAndTagFor(0, 0, undefined), { limit: undefined, tag: undefined })
})

test("contextTagOf 取整到 K", (t) => {
  freshState(t)
  assert.equal(I.contextTagOf(258624), "259K")
  assert.equal(I.contextTagOf(200000), "200K")
})
