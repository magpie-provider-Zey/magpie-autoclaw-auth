// 2xx response model echo normalization for AutoClaw (fork addition).
//
// Upstream returns its own route model ids (e.g. "zaicoding_glm-5.3") in every
// successful JSON / SSE frame. magpie and OpenCode expect the public model id
// the caller asked for, so this module rewrites only the protocol's known
// model positions and leaves every other field untouched. It also bridges
// reasoning_content <-> reasoning when one is empty, and makes sure a
// chat-completions stream ends with [DONE] (cancelling the upstream reader as
// soon as [DONE] is seen).

function rewriteKnownModelFields(value, target) {
  let changed = false;
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return false;
  if (typeof value.model === "string" && value.model !== target) {
    value.model = target;
    changed = true;
  }
  // Anthropic Messages style: { type: "message", message: { model } } is not
  // how SSE frames carry it (message_start nests message.model); content_block
  // frames have no model. Responses style: response.created { response: { model } }.
  const nested = [value.message, value.response];
  for (const holder of nested) {
    if (holder && typeof holder === "object" && !Array.isArray(holder) && typeof holder.model === "string" && holder.model !== target) {
      holder.model = target;
      changed = true;
    }
  }
  return changed;
}

function bridgeReasoning(holder) {
  if (!holder || typeof holder !== "object" || Array.isArray(holder)) return false;
  let changed = false;
  const rc = typeof holder.reasoning_content === "string" ? holder.reasoning_content : undefined;
  const r = typeof holder.reasoning === "string" ? holder.reasoning : undefined;
  if (rc && !r) {
    holder.reasoning = rc;
    changed = true;
  } else if (r && !rc) {
    holder.reasoning_content = r;
    changed = true;
  }
  return changed;
}

function bridgeReasoningInFrame(value) {
  let changed = false;
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value.choices)) {
    for (const choice of value.choices) {
      if (choice && typeof choice === "object") {
        if (bridgeReasoning(choice.delta)) changed = true;
        if (bridgeReasoning(choice.message)) changed = true;
      }
    }
  }
  if (bridgeReasoning(value.delta)) changed = true;
  if (bridgeReasoning(value.message)) changed = true;
  // Anthropic content_block_start thinking block uses "thinking", not reasoning.
  const cb = value.content_block;
  if (cb && typeof cb === "object" && cb.type === "thinking") {
    if (typeof cb.thinking === "string" && cb.thinking && !cb.reasoning) {
      cb.reasoning = cb.thinking;
      changed = true;
    }
  }
  return changed;
}

// Non-streaming JSON text: rewrite only when it parses and carries a model field.
export function rewriteModelJsonText(text, requestedModel) {
  if (typeof text !== "string" || !text.trim() || !requestedModel) return text;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  if (!value || typeof value !== "object") return text;
  let changed = rewriteKnownModelFields(value, requestedModel);
  if (Array.isArray(value.choices)) {
    for (const choice of value.choices) {
      if (choice && typeof choice === "object" && bridgeReasoning(choice.message)) changed = true;
    }
  }
  if (bridgeReasoning(value.message)) changed = true;
  if (!changed) return text;
  return JSON.stringify(value);
}

function isChatChunk(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.object === "string" && value.object.includes("chat")) return true;
  if (Array.isArray(value.choices)) return true;
  return false;
}

// Rewrite one SSE frame (already including its trailing blank-line separator).
// Returns { frame, done, chat } where done means this frame was data: [DONE].
function rewriteSseFrame(frame, requestedModel, state) {
  const separatorMatch = /(\r\n\r\n|\n\n|\r\r)$/.exec(frame);
  const separator = separatorMatch ? separatorMatch[0] : "";
  const body = separator ? frame.slice(0, frame.length - separator.length) : frame;
  const newline = separator.startsWith("\r\n") || body.includes("\r\n") ? "\r\n" : separator.startsWith("\r") ? "\r" : "\n";
  const tail = separator || `${newline}${newline}`;
  const lines = body.split(/\r\n|\n|\r/);
  const dataLines = [];
  let firstDataIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith("data:")) continue;
    if (firstDataIndex < 0) firstDataIndex = i;
    let content = lines[i].slice(5);
    if (content.startsWith(" ")) content = content.slice(1);
    dataLines.push(content);
  }
  if (firstDataIndex < 0) return { frame, done: false };
  const payload = dataLines.join("\n");
  if (!payload.trim()) return { frame, done: false };
  if (payload.trim() === "[DONE]") {
    // A stream may end right after [DONE] without its blank line: give the
    // frame a proper terminator when missing so the next event is not glued on.
    if (!separator) return { frame: `data: [DONE]${tail}`, done: true };
    return { frame, done: true };
  }
  let value;
  try {
    value = JSON.parse(payload);
  } catch {
    return { frame, done: false };
  }
  if (!value || typeof value !== "object") return { frame, done: false };
  if (state && isChatChunk(value)) state.chat = true;
  let changed = rewriteKnownModelFields(value, requestedModel);
  if (bridgeReasoningInFrame(value)) changed = true;
  if (!changed) return { frame, done: false };
  const replacement = lines.slice(0, firstDataIndex);
  replacement.push(`data: ${JSON.stringify(value)}`);
  for (let i = firstDataIndex + 1; i < lines.length; i += 1) {
    if (!lines[i].startsWith("data:")) replacement.push(lines[i]);
  }
  return { frame: replacement.join(newline) + tail, done: false };
}

export const SSE_KEEPALIVE_MS = 4000;
const SSE_KEEPALIVE_FRAME = ": keepalive\n\n";

function normalizeSseBody(body, requestedModel, keepaliveMs = SSE_KEEPALIVE_MS) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const state = { chat: false, sawDone: false, newline: "\n", firstChunk: false };
  const reader = body.getReader();
  let cancelled = false;
  let keepaliveTimer = null;
  const stopKeepalive = () => {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  };
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    stopKeepalive();
    try { reader.cancel().catch(() => {}); } catch {}
  };
  function emitFrame(frame, controller, final) {
    const res = rewriteSseFrame(frame, requestedModel, state);
    if (res.done) {
      state.sawDone = true;
      if (typeof frame === "string") {
        const sep = /(\r\n\r\n|\n\n|\r\r)$/.exec(frame);
        if (sep && sep[0].startsWith("\r\n")) state.newline = "\r\n";
      }
      controller.enqueue(encoder.encode(res.frame));
      cancel();
      return;
    }
    controller.enqueue(encoder.encode(res.frame));
    if (final && state.chat && !state.sawDone) {
      state.sawDone = true;
      controller.enqueue(encoder.encode(`data: [DONE]${state.newline}${state.newline}`));
    }
  }
  return new ReadableStream({
    start(controller) {
      // 上游首包到达前每 4s 写一条 SSE 注释，避免客户端/网关干等超时；
      // 首包、结束、取消即停；只有流里还有空间（desiredSize > 0）才写。
      if (!(keepaliveMs > 0)) return;
      keepaliveTimer = setInterval(() => {
        if (state.firstChunk || state.sawDone || cancelled) return;
        try {
          if ((controller.desiredSize ?? 1) > 0) controller.enqueue(encoder.encode(SSE_KEEPALIVE_FRAME));
        } catch {
          stopKeepalive();
        }
      }, keepaliveMs);
      keepaliveTimer.unref?.();
    },
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            stopKeepalive();
            state.firstChunk = true;
            buffer += decoder.decode();
            if (buffer) {
              const frame = buffer;
              buffer = "";
              emitFrame(frame, controller, true);
            } else if (state.chat && !state.sawDone) {
              state.sawDone = true;
              controller.enqueue(encoder.encode(`data: [DONE]${state.newline}${state.newline}`));
            }
            controller.close();
            return;
          }
          stopKeepalive();
          state.firstChunk = true;
          buffer += decoder.decode(value, { stream: true });
          let produced = false;
          for (;;) {
            const match = /(\r\n\r\n|\n\n|\r\r)/.exec(buffer);
            if (!match) break;
            const end = match.index + match[0].length;
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end);
            if (match[0].startsWith("\r\n")) state.newline = "\r\n";
            emitFrame(frame, controller, false);
            produced = true;
            if (state.sawDone) {
              controller.close();
              return;
            }
          }
          if (produced) return;
        }
      } catch (error) {
        stopKeepalive();
        try { controller.error(error); } catch {}
      }
    },
    cancel() {
      cancel();
    },
  });
}

// Normalize a 2xx response. SSE stays streaming; JSON is parsed and rewritten
// only when a model field is present. Non-JSON/non-SSE bodies pass through.
export async function normalizeServedModelResponse(response, requestedModel, options = {}) {
  if (!response || !response.ok || !response.body || !requestedModel) return response;
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  if (contentType === "text/event-stream") {
    const keepaliveMs = options.keepaliveMs === undefined ? SSE_KEEPALIVE_MS : options.keepaliveMs;
    return new Response(normalizeSseBody(response.body, requestedModel, keepaliveMs), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const text = await response.text();
  const rewritten = rewriteModelJsonText(text, requestedModel);
  return new Response(rewritten, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
