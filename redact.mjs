// Error / log text redaction for AutoClaw (fork addition).
// Masks Bearer/Basic tokens, JWTs, credential-looking key=value pairs,
// full phone numbers and long opaque secrets; leaves ordinary prose alone.

const RULES = [
  [/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\b/g, "[redacted-jwt]"],
  [/(["']?)\b(access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|apikey|secret|cookie|authorization|auth)\b\1(\s*[:=]\s*)("?)[^\s",;}\]]{4,}\4/gi, "$1$2$1$3$4[redacted]$4"],
  [/(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)/g, "[redacted-phone]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]"],
];

export function redactText(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const [pattern, replacement] of RULES) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
  }
  return out;
}
