import test from "node:test"
import assert from "node:assert/strict"
import { normalizeServedModelResponse, rewriteModelJsonText } from "../../echo.mjs"
import { readAll, sseResponse } from "../helpers.mjs"

test("JSON 顶层 model 改写，其他字段不动", async () => {
  const res = new Response(JSON.stringify({ id: "c1", model: "zai_glm-5.4", choices: [{ message: { role: "assistant", content: "hi" } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Content-Length": "999" },
  })
  const out = await normalizeServedModelResponse(res, "autoclaw/glm-5.4")
  assert.equal(out.headers.get("content-length"), null)
  const body = await out.json()
  assert.equal(body.model, "autoclaw/glm-5.4")
  assert.equal(body.choices[0].message.content, "hi")
})

test("message.model / response.model 改写", () => {
  const a = rewriteModelJsonText(JSON.stringify({ type: "message", message: { model: "old" } }), "new")
  assert.equal(JSON.parse(a).message.model, "new")
  const b = rewriteModelJsonText(JSON.stringify({ response: { model: "old" } }), "new")
  assert.equal(JSON.parse(b).response.model, "new")
})

test("非 2xx 原样返回，不读正文", async () => {
  const res = new Response(JSON.stringify({ error: "bad", model: "up" }), { status: 500, headers: { "Content-Type": "application/json" } })
  const out = await normalizeServedModelResponse(res, "pub")
  assert.equal(out, res)
})

test("SSE 多帧逐帧改写 model，保留 CRLF 分隔符", async () => {
  const res = sseResponse([
    "data: {\"id\":\"1\",\"object\":\"chat.completion.chunk\",\"model\":\"up-1\",\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\r\n\r\n",
    "data: {\"id\":\"1\",\"object\":\"chat.completion.chunk\",\"model\":\"up-1\",\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\r\n\r\n",
    "data: [DONE]\r\n\r\n",
  ])
  const out = await normalizeServedModelResponse(res, "pub-1")
  const text = await readAll(out)
  assert.ok(text.includes("\r\n\r\n"))
  assert.ok(!text.includes('"model":"up-1"'))
  assert.equal((text.match(/"model":"pub-1"/g) || []).length, 2)
  assert.ok(text.endsWith("data: [DONE]\r\n\r\n"))
})

test("SSE 缺 [DONE] 时自动补一帧（chat 流）", async () => {
  const res = sseResponse([
    "data: {\"id\":\"1\",\"object\":\"chat.completion.chunk\",\"model\":\"up\",\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
  ])
  const out = await normalizeServedModelResponse(res, "pub")
  const text = await readAll(out)
  assert.ok(text.includes("data: [DONE]\n\n"))
})

test("SSE 非 JSON 帧与 event 行原样透传", async () => {
  const res = sseResponse([
    "event: ping\n\n",
    "data: not-json\n\n",
    "data: {\"model\":\"up\",\"choices\":[{\"delta\":{}}]}\n\n",
    "data: [DONE]\n\n",
  ])
  const out = await normalizeServedModelResponse(res, "pub")
  const text = await readAll(out)
  assert.ok(text.includes("event: ping\n\n"))
  assert.ok(text.includes("data: not-json\n\n"))
  assert.ok(text.includes('"model":"pub"'))
})

test("reasoning_content 与 reasoning 空时双向桥接，不覆盖不同值", () => {
  const a = JSON.parse(rewriteModelJsonText(JSON.stringify({ model: "m", choices: [{ message: { reasoning_content: "think", content: "" } }] }), "p"))
  assert.equal(a.choices[0].message.reasoning, "think")
  const b = JSON.parse(rewriteModelJsonText(JSON.stringify({ model: "m", choices: [{ message: { reasoning: "r2" } }] }), "p"))
  assert.equal(b.choices[0].message.reasoning_content, "r2")
  const c = JSON.parse(rewriteModelJsonText(JSON.stringify({ model: "m", choices: [{ message: { reasoning: "r1", reasoning_content: "r2" } }] }), "p"))
  assert.equal(c.choices[0].message.reasoning, "r1")
  assert.equal(c.choices[0].message.reasoning_content, "r2")
})

test("仅 2xx 且 requestedModel 非空才处理", async () => {
  const res = new Response(JSON.stringify({ model: "up" }), { status: 201, headers: { "Content-Type": "application/json" } })
  const out = await normalizeServedModelResponse(res, "")
  assert.equal(out, res)
  const res201 = new Response(JSON.stringify({ model: "up" }), { status: 201, headers: { "Content-Type": "application/json" } })
  const out201 = await normalizeServedModelResponse(res201, "pub")
  assert.equal((await out201.json()).model, "pub")
})

test("正文不是 JSON 时原样返回", async () => {
  const res = new Response("plain text", { status: 200, headers: { "Content-Type": "text/plain" } })
  const out = await normalizeServedModelResponse(res, "pub")
  assert.equal(await out.text(), "plain text")
})

test("嵌套业务字段里的 model 不被改", () => {
  const payload = { model: "up", choices: [{ message: { tool_calls: [{ function: { arguments: JSON.stringify({ model: "inner" }) } }] } }] }
  const out = JSON.parse(rewriteModelJsonText(JSON.stringify(payload), "pub"))
  assert.equal(out.model, "pub")
  assert.equal(out.choices[0].message.tool_calls[0].function.arguments, JSON.stringify({ model: "inner" }))
})

test("流尾 [DONE] 没有空行时只输出一个 [DONE]", async () => {
  const res = sseResponse([
    'data: {"id":"1","object":"chat.completion.chunk","model":"up","choices":[{"delta":{"content":"a"}}]}\n\n',
    "data: [DONE]",
  ])
  const out = await normalizeServedModelResponse(res, "pub")
  const text = await readAll(out)
  assert.equal((text.match(/\[DONE\]/g) || []).length, 1, text)
  assert.ok(text.endsWith("data: [DONE]\n\n"), JSON.stringify(text.slice(-30)))
})

test("[DONE] 后上游还有帧时停读并丢弃尾帧", async () => {
  let pulls = 0
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    pull(controller) {
      pulls++
      if (pulls === 1) controller.enqueue(encoder.encode('data: {"id":"1","object":"chat.completion.chunk","model":"up","choices":[{"delta":{}}]}\n\ndata: [DONE]\n\n'))
      else controller.enqueue(encoder.encode('data: {"id":"2","object":"chat.completion.chunk","model":"up","choices":[]}\n\n'))
    },
  })
  const res = new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
  const text = await readAll(await normalizeServedModelResponse(res, "pub"))
  assert.ok(!text.includes('"id":"2"'))
  assert.equal((text.match(/\[DONE\]/g) || []).length, 1)
  assert.ok(pulls <= 2)
})

test("非 chat 流结束不补 [DONE]", async () => {
  const res = sseResponse(['event: ping\ndata: {}\n\n'])
  const text = await readAll(await normalizeServedModelResponse(res, "pub"))
  assert.ok(!text.includes("[DONE]"))
})

test("SSE 首字前等待时发 : keepalive 注释，首字后停止；非流式不动", async () => {
  const encoder = new TextEncoder()
  let push
  const origGetReader = Response.prototype
  const slow = new ReadableStream({
    start(controller) { push = controller },
  })
  const res = new Response(slow, { status: 200, headers: { "Content-Type": "text/event-stream" } })
  const out = await normalizeServedModelResponse(res, "pub", { keepaliveMs: 25 })
  const reader = out.body.getReader()
  const decoder = new TextDecoder()
  const first = await reader.read()
  const firstText = decoder.decode(first.value)
  assert.ok(firstText.includes(": keepalive"), firstText)
  push.enqueue(encoder.encode('data: {"id":"1","object":"chat.completion.chunk","model":"up","choices":[{"delta":{"content":"a"}}]}\n\n'))
  push.enqueue(encoder.encode("data: [DONE]\n\n"))
  push.close()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest += decoder.decode(value, { stream: true })
  }
  assert.ok(rest.includes('"content":"a"'))
  assert.ok(rest.includes("data: [DONE]"))
  assert.ok(!rest.includes(": keepalive"), "首字后不再写 keepalive")
  // 非流式响应不受 keepalive 影响
  const json = new Response(JSON.stringify({ model: "up", choices: [] }), { status: 200, headers: { "Content-Type": "application/json" } })
  const outJson = await normalizeServedModelResponse(json, "pub", { keepaliveMs: 10 })
  assert.equal((await outJson.json()).model, "pub")
})
