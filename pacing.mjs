// Per-account traffic guards for AutoClaw (fork addition).
//
// - createPacingGate: per-key concurrency cap + minimum start interval with
//   jitter. Different accounts never share a bucket.
// - createAccountCooldown: 429 Retry-After cooldown (clamped), 403 risk
//   exponential backoff (30s doubling up to 10m), cleared on any 2xx.
// All state is in memory, bounded and self-cleaning. No network here.

const DEFAULT_MAX_KEYS = 500;

function cleanMap(map, maxKeys) {
  if (map.size <= maxKeys) return;
  const drop = map.size - maxKeys;
  let i = 0;
  for (const k of map.keys()) {
    map.delete(k);
    i += 1;
    if (i >= drop) break;
  }
}

function abortError() {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
}

function waitAbortable(sleep, ms, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      reject(abortError());
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(sleep(ms)).then(() => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, (err) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(err);
    });
  });
}

export function createPacingGate(options = {}) {
  const minIntervalMs = Number.isFinite(options.minIntervalMs) ? options.minIntervalMs : 250;
  const jitter = Number.isFinite(options.jitter) ? options.jitter : 0.3;
  const maxInFlight = Number.isFinite(options.maxInFlight) && options.maxInFlight > 0 ? Math.floor(options.maxInFlight) : 2;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = typeof options.rand === "function" ? options.rand : Math.random;
  const maxKeys = Number.isFinite(options.maxKeys) ? options.maxKeys : DEFAULT_MAX_KEYS;
  const buckets = new Map(); // key -> { active, nextAt, queue }

  function bucketOf(key) {
    let b = buckets.get(key);
    if (!b) {
      b = { active: 0, nextAt: 0, queue: [], timerPending: false };
      buckets.set(key, b);
      cleanMap(buckets, maxKeys);
    } else {
      // refresh LRU position
      buckets.delete(key);
      buckets.set(key, b);
    }
    return b;
  }

  function recordWindow(b, key) {
    b.nextAt = now() + Math.max(0, minIntervalMs + minIntervalMs * jitter * (rand() * 2 - 1));
    return b.nextAt;
  }

  function armWakeup(b, key) {
    // A queued request was refused by the interval and no one else will call
    // kick() when the window elapses (release only happens on completion), so
    // schedule the next kick ourselves. One pending timer per bucket.
    if (b.timerPending || b.queue.length === 0 || b.active >= maxInFlight) return;
    const wait = b.nextAt - now();
    if (!(wait > 0)) return;
    b.timerPending = true;
    Promise.resolve(sleep(wait)).then(() => {
      b.timerPending = false;
      kick(key);
    }, () => { b.timerPending = false; });
  }

  function kick(key) {
    const b = buckets.get(key);
    if (!b) return;
    while (b.queue.length && b.active < maxInFlight) {
      const next = b.queue[0];
      if (next.aborted) {
        b.queue.shift();
        continue;
      }
      const at = now();
      if (at < b.nextAt) {
        armWakeup(b, key);
        break;
      }
      b.queue.shift();
      b.active += 1;
      recordWindow(b, key);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        b.active = Math.max(0, b.active - 1);
        kick(key);
      };
      next.resolve(release);
    }
    // Keep nextAt after the bucket goes idle: sequential requests from the
    // same account must still respect the minimum start interval.
  }

  async function acquire(key, signal) {
    if (signal?.aborted) throw abortError();
    const b = bucketOf(key);
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject: (e) => reject(e), aborted: false };
      const onAbort = () => {
        if (entry.aborted) return;
        entry.aborted = true;
        const i = b.queue.indexOf(entry);
        if (i >= 0) b.queue.splice(i, 1);
        reject(abortError());
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      const wrappedResolve = (release) => {
        if (signal) signal.removeEventListener("abort", onAbort);
        if (entry.aborted) { release(); return; }
        resolve(release);
      };
      entry.resolve = wrappedResolve;
      b.queue.push(entry);
      kick(key);
    });
  }

  return {
    acquire,
    state(key) {
      const b = buckets.get(key);
      return b ? { active: b.active, queued: b.queue.length, nextAt: b.nextAt } : { active: 0, queued: 0, nextAt: 0 };
    },
    size: () => buckets.size,
    reset() { buckets.clear(); },
  };
}

const RETRY_UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function parseHeaderDuration(value, now) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return now + Number(text) * 1000;
  // "5m", "1h30m", "250ms" style
  if (/^(?:\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*)+$/i.test(text)) {
    let total = 0;
    for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi)) total += Number(m[1]) * RETRY_UNITS[m[2].toLowerCase()];
    return Number.isFinite(total) ? now + total : undefined;
  }
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : date;
}

export function retryAfterMsFromHeaders(headers, now = Date.now()) {
  if (!headers) return undefined;
  const get = (name) => (typeof headers.get === "function" ? headers.get(name) : headers[name]);
  const ms = get("retry-after-ms");
  if (ms !== undefined && ms !== null && String(ms).trim()) {
    const n = Number(ms);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const ra = get("retry-after");
  if (ra !== undefined && ra !== null && String(ra).trim()) {
    const t = String(ra).trim();
    if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(t)) return Math.max(0, Number(t) * 1000);
    const until = parseHeaderDuration(t, now);
    if (until !== undefined) return Math.max(0, until - now);
  }
  for (const name of ["x-ratelimit-reset", "x-ratelimit-reset-requests", "x-rate-limit-reset"]) {
    const v = get(name);
    if (v === undefined || v === null || !String(v).trim()) continue;
    const t = String(v).trim();
    if (/^\d+(?:\.\d+)?$/.test(t)) {
      const n = Number(t);
      if (n >= 1e12) return Math.max(0, n - now);
      if (n >= 1e9) return Math.max(0, n * 1000 - now);
      return Math.max(0, now + n * 1000 - now);
    }
    const until = parseHeaderDuration(t, now);
    if (until !== undefined) return Math.max(0, until - now);
  }
  return undefined;
}

export function createAccountCooldown(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const defaultMs = Number.isFinite(options.defaultMs) ? options.defaultMs : 60_000;
  const maxMs = Number.isFinite(options.maxMs) ? options.maxMs : 30 * 60_000;
  const minMs = Number.isFinite(options.minMs) ? options.minMs : 1000;
  const riskBaseMs = Number.isFinite(options.riskBaseMs) ? options.riskBaseMs : 30_000;
  const riskMaxMs = Number.isFinite(options.riskMaxMs) ? options.riskMaxMs : 10 * 60_000;
  const maxKeys = Number.isFinite(options.maxKeys) ? options.maxKeys : DEFAULT_MAX_KEYS;
  const rows = new Map(); // key -> { until, strikes, lastRiskAt, epoch }

  function rowOf(key) {
    let r = rows.get(key);
    if (!r) {
      r = { until: 0, strikes: 0, lastRiskAt: 0, epoch: 0 };
      rows.set(key, r);
      cleanMap(rows, maxKeys);
    } else {
      rows.delete(key);
      rows.set(key, r);
    }
    return r;
  }

  function get(key) {
    const r = rows.get(key);
    return r
      ? { until: r.until, strikes: r.strikes, lastRiskAt: r.lastRiskAt, epoch: r.epoch }
      : { until: 0, strikes: 0, lastRiskAt: 0, epoch: 0 };
  }

  function clamp(ms) {
    if (!Number.isFinite(ms)) return minMs;
    return Math.min(maxMs, Math.max(minMs, Math.floor(ms)));
  }

  function blocked(key) {
    const r = rows.get(key);
    if (!r) return null;
    const t = now();
    if (r.until <= t) {
      if (r.until) r.until = 0;
      if (r.strikes && t - r.lastRiskAt > riskMaxMs) r.strikes = 0;
      return null;
    }
    return { until: r.until, retryAfterSeconds: Math.max(1, Math.ceil((r.until - t) / 1000)), epoch: r.epoch };
  }

  function noteLimit(key, headers) {
    const t = now();
    const ms = clamp(retryAfterMsFromHeaders(headers, t) ?? defaultMs);
    const r = rowOf(key);
    r.epoch += 1;
    r.until = t + ms;
    return { until: r.until, retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)), epoch: r.epoch };
  }

  function noteRisk(key) {
    const t = now();
    const r = rowOf(key);
    // A new risk signal long after the backoff cap has elapsed starts over at
    // the base delay instead of continuing an old strike chain.
    if (r.strikes && t - r.lastRiskAt > riskMaxMs) r.strikes = 0;
    r.epoch += 1;
    r.strikes = Math.min(20, r.strikes + 1);
    r.lastRiskAt = t;
    const ms = Math.min(riskMaxMs, riskBaseMs * 2 ** (r.strikes - 1));
    r.until = t + ms;
    return { until: r.until, retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)), strikes: r.strikes, epoch: r.epoch };
  }

  // clear without an epoch clears unconditionally (old callers). With an
  // epoch it only clears when no newer limit/risk note arrived since it was
  // read, so an in-flight success cannot wipe a fresher cooldown.
  function clear(key, epoch) {
    const r = rows.get(key);
    if (!r) return false;
    if (epoch !== undefined && epoch !== null && r.epoch !== epoch) return false;
    r.until = 0;
    r.strikes = 0;
    r.lastRiskAt = 0;
    return true;
  }

  function sweep() {
    const t = now();
    for (const [k, r] of rows) {
      if (r.until <= t && (r.strikes === 0 || t - r.lastRiskAt > riskMaxMs)) rows.delete(k);
    }
  }

  return {
    blocked,
    get,
    noteLimit,
    noteRisk,
    clear,
    sweep,
    size: () => rows.size,
    reset() { rows.clear(); },
  };
}
