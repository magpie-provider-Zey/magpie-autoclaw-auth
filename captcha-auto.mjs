// captcha-auto.mjs — automatic AliyunCaptcha slider for the AutoClaw guide page.
//
// The overseas sign-in guide page (guidePageHtml) hosts AliyunCaptcha 2.0 in a
// popup. This module opens that page in a private headless Edge/Chrome window
// (no account data, throwaway profile), drives the slider with CDP mouse events
// along a human-like trajectory (ported from the verified Raccoon claim flow),
// and waits for the page's own captchaVerifyCallback to POST the receipt to
// the local /captcha endpoint. No npm dependencies: Node >= 22 globals
// (fetch, WebSocket) + node:child_process / node:fs / node:http / node:os.

import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { get as httpGet } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const GUIDE_CAPTCHA_DEFAULTS = {
  // Worst case stays short so a failed auto attempt falls back to the manual
  // guide page quickly instead of holding the sign-in card.
  timeoutMs: 25_000,
  sliderWaitMs: 12_000,
  // Desktop UA matching the installed Edge; never leave HeadlessChrome in it.
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
  sliderSettleMs: 300,
  dragResultWaitMs: 4_000,
  maxDrags: 2,
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Serialize browser runs: one guide captcha at a time (two concurrent sign-ins
// would fight over the popup and Aliyun scores concurrent sessions worse).
let chain = Promise.resolve()
function withLock(fn) {
  const p = chain.then(fn, fn)
  chain = p.then(
    () => {},
    () => {},
  )
  return p
}

// Resolve the Edge/Chrome binary; returns null when none is installed.
export function findBrowser(explicit, env = process.env) {
  const candidates = [
    explicit,
    env?.AUTOCLAW_CAPTCHA_BROWSER,
    env?.EDGE_PATH,
    env?.CHROME_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  ].filter(Boolean)
  for (const c of candidates) {
    try {
      if (existsSync(c)) return c
    } catch {}
  }
  return null
}

// Human drag trajectory: easeInOutCubic, 3-cycle sine wobble on y, a short
// pause past 55%, small final correction, ~90-115 mousemove points over
// 800-1200ms. A sparse drag produces a ticket the verifier rejects.
export function humanDragSteps(sx, sy, dist, rand = Math.random) {
  const rnd = (a, b) => a + rand() * (b - a)
  const totalMS = Math.floor(rnd(800, 1200))
  let elapsed = 0
  let pending = 0
  let paused = false
  const steps = []
  for (;;) {
    const p = Math.min(1, elapsed / totalMS)
    let e
    if (p < 0.5) e = 4 * p * p * p
    else {
      const q = -2 * p + 2
      e = 1 - (q * q * q) / 2
    }
    let x = sx + dist * e
    if (p > 0.96) x = rand() < 0.5 ? sx + dist : sx + dist - rnd(0.5, 1.5)
    const y = sy + Math.sin(p * Math.PI * 3) * rnd(0.6, 1.8)
    let delayMS = pending
    if (!paused && p > 0.55) {
      paused = true
      delayMS += Math.floor(rnd(35, 75))
    }
    steps.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, delay: delayMS })
    if (p >= 1) break
    pending = Math.floor(rnd(7, 13))
    elapsed += pending
  }
  return steps
}

// ---- page scripts -----------------------------------------------------------

// Runs before any page script: records the sliding handle, and wraps
// initAliyunCaptcha so the first (traceless) callback is refused until the
// slider has actually been rendered — the refusal is what makes the SDK fall
// into its slide step. Once the slider was seen, the real callback runs and
// the receipt is captured here for the Node side to read.
const HOOK_JS = `(() => {
  window.__acSliderSeen = false;
  window.__acCapturedReceipt = '';
  let wrapped = null;
  const wrap = (fn) => {
    if (typeof fn !== 'function' || fn.__acWrapped) return fn;
    const w = function (opts) {
      if (opts && typeof opts.captchaVerifyCallback === 'function') {
        const cb = opts.captchaVerifyCallback;
        opts = Object.assign({}, opts, {
          captchaVerifyCallback(params) {
            if (!window.__acSliderSeen) return Promise.resolve({ captchaResult: false, bizResult: false });
            try {
              window.__acCapturedReceipt = typeof params === 'string'
                ? params
                : (params && typeof params.captchaVerifyParam === 'string' ? params.captchaVerifyParam : JSON.stringify(params || {}));
            } catch (e) { window.__acCapturedReceipt = ''; }
            return cb(params);
          },
        });
      }
      return fn.call(this, opts);
    };
    w.__acWrapped = true;
    return w;
  };
  try {
    let real;
    Object.defineProperty(window, 'initAliyunCaptcha', {
      configurable: true,
      get() { return wrapped || real; },
      set(v) { real = v; wrapped = wrap(v); },
    });
  } catch (e) {}
  setInterval(() => {
    const f = window.initAliyunCaptcha;
    if (typeof f === 'function' && !f.__acWrapped) {
      try { window.initAliyunCaptcha = f; } catch (e) {}
    }
    const el = document.getElementById('aliyunCaptcha-sliding-slider') || document.querySelector('.aliyunCaptcha-sliding-slider');
    if (el) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) window.__acSliderSeen = true; }
  }, 100);
  return true;
})()`

const FIND_SLIDER_JS = `(() => {
  const pick = (id, cls) => document.getElementById(id) || document.querySelector(cls);
  const el = pick('aliyunCaptcha-sliding-slider', '.aliyunCaptcha-sliding-slider');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return null;
  const track = pick('aliyunCaptcha-sliding-text-box', '.aliyunCaptcha-sliding-text-box')
    || pick('aliyunCaptcha-sliding-body', '.aliyunCaptcha-sliding-body')
    || pick('aliyunCaptcha-sliding-wrapper', '.aliyunCaptcha-sliding-wrapper');
  const tr = track ? track.getBoundingClientRect() : null;
  let dist = 320;
  if (tr && tr.width > 0) dist = (tr.x + tr.width) - (r.x + r.width);
  if (!(dist > 0)) return null;
  return { sx: r.x + r.width / 2, sy: r.y + r.height / 2, dist: dist };
})()`

// ---- CDP plumbing -----------------------------------------------------------

class CdpPage {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.seq = 1
    this.pending = new Map()
    this.ready = new Promise((ok, fail) => {
      this.ws.addEventListener("open", ok, { once: true })
      this.ws.addEventListener("error", () => fail(new Error("cdp ws error")), { once: true })
    })
    this.ws.addEventListener("message", (e) => {
      let m
      try {
        m = JSON.parse(e.data)
      } catch {
        return
      }
      if (m.id && this.pending.has(m.id)) {
        const { ok, fail } = this.pending.get(m.id)
        this.pending.delete(m.id)
        if (m.error) fail(new Error(`cdp ${m.error.message || JSON.stringify(m.error)}`))
        else ok(m.result)
      }
    })
  }
  send(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = this.seq++
      this.pending.set(id, { ok, fail })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (e) {
        this.pending.delete(id)
        fail(e)
      }
    })
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (r?.exceptionDetails) {
      throw new Error("page eval: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text || "error").slice(0, 200))
    }
    return r?.result?.value
  }
  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

function localJson(port) {
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: "127.0.0.1", port, path: "/json/list", timeout: 2000 }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => {
        body += chunk
        if (body.length > 1_000_000) req.destroy()
      })
      res.on("end", () => {
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on("timeout", () => req.destroy(new Error("cdp list timeout")))
    req.on("error", reject)
  })
}

function attachTarget(port, isDead) {
  return new Promise((resolve, reject) => {
    void (async () => {
      for (let i = 0; i < 75; i++) {
        if (isDead && isDead()) return reject(new Error("browser exited before debugging target appeared"))
        try {
          const list = await localJson(port)
          const target = Array.isArray(list) ? list.find((x) => x.type === "page") : null
          if (target?.webSocketDebuggerUrl) return resolve(target.webSocketDebuggerUrl)
        } catch {}
        await sleep(300)
      }
      reject(new Error("browser debugging target did not appear"))
    })()
  })
}

// ---- mint -------------------------------------------------------------------

/**
 * Complete the slider on the local AutoClaw guide page in a hidden headless
 * browser. The page's own captchaVerifyCallback posts the receipt to the
 * plugin's local /captcha endpoint; this function returns it once captured.
 *
 * @param {{ guideUrl: string, timeoutMs?: number, browser?: string, env?: Record<string,string>, onLog?: (s: string) => void }} opts
 * @returns {Promise<{ ok: true, receipt: string, drags: number } | { ok: false, reason: string }>}
 */
export async function mintGuideCaptcha(opts = {}) {
  const o = { ...GUIDE_CAPTCHA_DEFAULTS, ...opts }
  const log = typeof o.onLog === "function" ? o.onLog : () => {}
  const guideUrl = String(o.guideUrl || "")
  if (!guideUrl) return { ok: false, reason: "no_guide_url" }
  const browserPath = findBrowser(o.browser, o.env)
  if (!browserPath) return { ok: false, reason: "no_browser" }
  return await withLock(() => mintLocked(o, browserPath, guideUrl, log))
}

async function mintLocked(o, browserPath, guideUrl, log) {
  const profile = mkdtempSync(join(tmpdir(), "autoclaw-guide-captcha-"))
  const port = 9400 + Math.floor(Math.random() * 500)
  const args = [
    "--headless=new",
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-blink-features=AutomationControlled",
    "--window-size=1280,900",
    "--lang=zh-CN",
    "--user-agent=" + o.userAgent,
    "about:blank",
  ]
  const child = spawn(browserPath, args, { stdio: "ignore", windowsHide: true })
  let spawnError = null
  child.on("error", (e) => {
    spawnError = e
  })
  let page = null
  const cleanup = () => {
    try {
      page?.close()
    } catch {}
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
    } catch {}
    try {
      child.kill()
    } catch {}
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {}
  }

  const deadline = Date.now() + o.timeoutMs
  try {
    const wsUrl = await attachTarget(port, () => spawnError || child.exitCode !== null)
    page = new CdpPage(wsUrl)
    await page.ready
    await page.send("Page.enable")
    await page.send("Runtime.enable")
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_JS })

    const mouse = (type, x, y, button = "none", buttons = 0, clickCount = 0) =>
      page.send("Input.dispatchMouseEvent", { type, x, y, button, buttons, clickCount })
    const dragHuman = async (g) => {
      const rnd = (a, b) => a + Math.random() * (b - a)
      await mouse("mouseMoved", g.sx - rnd(20, 40), g.sy + rnd(-6, 6))
      await sleep(Math.floor(rnd(60, 140)))
      await mouse("mouseMoved", g.sx + rnd(-1, 1), g.sy + rnd(-1, 1))
      await sleep(Math.floor(rnd(40, 120)))
      await mouse("mousePressed", g.sx, g.sy, "left", 1, 1)
      await sleep(Math.floor(rnd(40, 100)))
      const steps = humanDragSteps(g.sx, g.sy, g.dist)
      let lastX = g.sx
      for (let i = 0; i < steps.length; i++) {
        const st = steps[i]
        if (i > 0 && st.delay > 0) await sleep(st.delay)
        await mouse("mouseMoved", st.x, st.y, "left", 1, 0)
        lastX = st.x
      }
      await sleep(Math.floor(rnd(30, 90)))
      await mouse("mouseReleased", lastX, g.sy, "left", 0, 1)
      return steps.length
    }

    // auto=1 tells the guide page this is the hidden auto run: its unload must not signal a user cancel.
    const navUrl = guideUrl + (guideUrl.includes("?") ? "&" : "?") + "auto=1"
    const nav = await page.send("Page.navigate", { url: navUrl })
    if (nav?.errorText) return { ok: false, reason: "navigate: " + nav.errorText }

    let drags = 0
    while (Date.now() < deadline - 500 && drags < o.maxDrags) {
      // Wait for the handle to show up (SDK load + 2.3s warmup happen in the page).
      let geom = null
      const sliderUntil = Math.min(deadline - 500, Date.now() + o.sliderWaitMs)
      while (Date.now() < sliderUntil) {
        const r = await page.eval("window.__acCapturedReceipt || ''").catch(() => "")
        if (r) return { ok: true, receipt: String(r), drags }
        const g = await page.eval(FIND_SLIDER_JS).catch(() => null)
        if (g && g.dist > 0) { geom = g; break }
        await sleep(200)
      }
      if (!geom) break
      await sleep(o.sliderSettleMs)
      const settled = await page.eval(FIND_SLIDER_JS).catch(() => null)
      if (settled && settled.dist > 0) geom = settled
      drags += 1
      const nsteps = await dragHuman(geom)
      log(`autoclaw-captcha: drag ${drags} (${nsteps} steps)`)
      const dragStart = Date.now()
      while (Date.now() < Math.min(deadline - 300, dragStart + o.dragResultWaitMs)) {
        const r = await page.eval("window.__acCapturedReceipt || ''").catch(() => "")
        if (r) return { ok: true, receipt: String(r), drags }
        // Rejected drag: the SDK resets/closes the slider within a few seconds.
        if (Date.now() - dragStart > 2500 && !(await page.eval(FIND_SLIDER_JS).catch(() => null))) break
        await sleep(150)
      }
    }
    return { ok: false, reason: drags ? "slider_not_accepted" : "slider_not_found" }
  } catch (e) {
    return { ok: false, reason: String(e?.message || e).slice(0, 160) }
  } finally {
    cleanup()
  }
}
