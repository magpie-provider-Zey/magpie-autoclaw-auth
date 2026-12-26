<div align="center">

<img src="assets/icon.svg" width="112" alt="AutoClaw (Zhipu)">

# AutoClaw (Zhipu) for magpie

### Overseas web OAuth with automatic slider verification, CN phone sign-in, live model catalog, credits, per-model quota and daily check-in.

[![version](https://img.shields.io/badge/version-0.2.47--local-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-AutoClaw%20web-2f81f7)](#channels)
[![models](https://img.shields.io/badge/models-1M%20context-6ea8fe)](#model-catalog)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>Private repository · invited members only · based on <code>magpie-community/plugins</code> packages/autoclaw 0.2.47 · maintained by <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> Unofficial plugin; not affiliated with Zhipu AI / AutoClaw. Private repository, do not redistribute.

Connects [magpie](https://usemagpie.ai) (and OpenCode) to AutoClaw. Package `@magpie-community/opencode-autoclaw-auth` registers two providers: `autoclaw` (overseas) and `autoclaw-cn` (CN). One sign-in gives model access and credits; multi-account, failover, token rotation, credit balance and daily check-in are supported.

## Channels

| Provider id | Sign-in | Host | Chat endpoint |
|---|---|---|---|
| `autoclaw` | Google / z.ai web OAuth (Aliyun slider automatic), pasted accessToken | `autoglm-api.autoglm.ai` | `POST /autoclaw-proxy/proxy/autoclaw/v1/chat/completions` (`X-Authorization: Bearer <AT>`) |
| `autoclaw-cn` | CN phone SMS, pasted accessToken | `autoglm-api.zhipuai.cn`, chat via `autoglm-acceleration-api.zhipuai.cn` | `POST /autoclaw-proxy/proxy/autoclaw/chat/completions` |

- Official client fingerprints on chat: AutoClaw 2.0.3 (`official`) overseas, 2.1.0 (`AutoClaw26`) CN; host `x-magpie-*` / `x-stainless-*` headers are stripped.
- Request shaping: official system prefix, drop `max_tokens`/`max_completion_tokens`, rewrite external harness identity lines. A `406` returns a redacted hint plus a request-shape summary (no content).
- Endpoints: see [docs/protocol.md](docs/protocol.md).

## Model catalog

Read live from the managed gateway (`GET {gateway}/autoclaw-proxy/proxy/autoclaw-model-config`) with a 10-minute cache and single-flight; falls back to the built-in table. `creditCostFactor` becomes the model row `rate`.

Built-in table (public ids drop the vendor prefix `zai_` / `zaicoding_`; the upstream raw routeModelId stays on `api.id` and keeps working as a request alias):

| Public id | Display name | Upstream raw id (`api.id`) | Context | Capabilities |
|---|---|---|---|---|
| `glm-auto` | GLM Auto | `zai_auto` | 200K (`tag: 200K`) | text · reasoning |
| `glm-auto-fast` | GLM Auto Fast | `zai_auto-fast` | 200K (`tag: 200K`) | text · reasoning |
| `glm-5.3` | GLM-5.3 | `zaicoding_glm-5.3` | 1M | text · reasoning |
| `glm-5.4` | GLM-5.4 | `zai_glm-5.4` | 1M | text + image · reasoning (low / high / max) |
| `glm-5.3-flash` | GLM-5.3-Flash | `zai_glm-5.3-flash` | 1M | text · reasoning |

`autoclaw-cn` uses the same public ids with 1M context. Other models in the live catalog follow the same rule: the public id drops the `zai_` / `zaicoding_` prefix, `api.id` keeps the raw id, and the display name carries the public id's letters and digits (otherwise `(public id)` is appended) so the card never repeats the id beside the name. Requests may send the public id, the old raw alias or `api.id`; `body.model` is mapped back to the raw id upstream and 2xx echoes are normalized to the requested public id.

### Context and tag rules

- Real context ≥ 1,000,000 is written as `limit.context = 1000000` (shown as 1M), no context tag.
- Below 1,000,000 the real value is kept with `tag = Math.round(context / 1000) + "K"`; existing tags merge into `K · tag`, at most 16 chars (code-point safe truncation).
- Unknown context: no `limit`, never guessed.

### Echo and SSE

- Every 2xx response (JSON or SSE) rewrites `model` at known protocol positions to the requested public id: top-level `model`, `message.model`, `response.model`. Non-2xx passes through.
- SSE is processed frame by frame, keeping the original separators and newline style (LF / CRLF); multi-line `data:` is joined before parsing; non-JSON frames pass through.
- `reasoning_content` ↔ `reasoning` is bridged only when the other side is empty.
- Chat streams missing `data: [DONE]` get one appended; on `[DONE]` upstream reading stops and the reader is cancelled.

## Sign-in and renewal

```sh
magpie plugin add github:magpie-provider-Zey/magpie-autoclaw-auth
magpie plugin login autoclaw "AutoClaw 网页登录（Google / z.ai）"
magpie plugin login autoclaw-cn "AutoClaw 手机验证码登录（国内）"
magpie plugin login autoclaw "AutoClaw 粘贴 accessToken 登录"
magpie provider test autoclaw glm-auto
```

**Overseas web OAuth**: the plugin takes one of the official callback ports on loopback (18432 / 19654 / 19723 / 53699), asks upstream whether a captcha is needed, and when it is, opens the local guide page in a hidden headless Edge/Chrome, drags the Aliyun slider along a human-like path, and exchanges the receipt for the authorize URL. The host opens it for Google / z.ai sign-in; the callback code is captured automatically. If the automatic slider fails the guide page opens for manual completion. `AUTOCLAW_AUTO_CAPTCHA=0` disables the automatic slider. The callback code must match the `state` issued with the authorize URL; every local request except the callback needs the `?k=` key from the guide URL; `AUTOCLAW_OAUTH_HOST` changes the listen address.

**CN**: phone SMS code (entered by the user).

**Pasted accessToken**: verified upstream before saving; `Bearer ` is stripped. Without a refresh token the account re-pastes after expiry.

**Renewal**: in-flight refreshes for the same refresh token are shared (60 s), rotated once, with an in-memory fallback when writing back fails.

## Captcha and risk control

- Overseas slider is completed automatically by the local headless browser; drag failures retry, then fall back to the manual guide page.
- Per-account pacing: at least 250 ms between request starts (±30% jitter), at most 2 in-flight requests per account.
- Local cooldown: upstream 429 uses `Retry-After` / `x-ratelimit-reset*` (default 60 s, cap 30 min); 403 fingerprint refusal backs off exponentially (30 s doubling, cap 10 min; other 4xx/5xx do not count); any 2xx clears it. During cooldown the plugin answers `429 account_cooldown` with `Retry-After` without calling upstream.
- Banned accounts: once any route returns the vendor's ban words (e.g. 账号已被停用), the plugin records it under the `banned` node of `autoclaw-usage.json` (no tokens); for 6 hours chat, catalog, refresh and check-in short-circuit locally (403 kept, `account_banned`), usage no longer says to sign in again, and any 2xx clears the record.
- Per-model quota exhaustion (403 `810000`) is recorded only for the requested model.
- Auto check-in is off by default; error text and logs are redacted (`redactText`).

## Credits and check-in

- **Credits window**: the same progress-bar shape WorkBuddy's card uses (`used`/`amount`/`limit`/`unit: "积分"`). Pure credits via `v2/wallets` (fallback `v1/wallet-instances`); sub-wallets are shown in parentheses. The upstream has no total, so the denominator is the local peak observed this round (any rise starts a new round; used = peak − current); a zero balance reports `used: 100` so the account sinks. `points/expiring-instances` (1-minute cache) supplies `runsOutAt`/`runsOut`.
- **Per-model free quota**: only an exhausted model gets a `used: 100` window (`models: [id]`); recheck interval doubles from 15 min up to 6 h; one 200 clears it.
- **Daily check-in**: native `auth.checkin` hook (magpie Settings → Usage → Plugins, off by default). Both the check-in card (2.6 client) and the task route are claimed; a retired task route is not a failure. Only the native hook calls `user-info` for sign-in campaign rewards.
- **Campaign credits window**: a progress bar appended to the quota windows when activity exists (`aside`; limit = total credited in the window, used = claimed − remaining; `ledgers_std?wallet_scope=campaign`, 10-minute cache).

## Options

| Option | Default | Meaning |
|---|---|---|
| `signin` | `false` | Legacy auto check-in master switch (does not affect native checkin) |
| `signinOnUsage` | `false` | Legacy auto check-in on usage / refresh |
| `signinHour` | `null` | Limit check-in hour, `8` = local 8:00–8:59 only |
| `dump406` | `false` | 406 diagnostic dump (off by default; system/developer text and shape summary only, 0600, last 10) |

## Error classes

See [ERROR-CODES.md](ERROR-CODES.md). Summary:
- 401: sign-in expired (`X-Magpie-Sign-In: expired`).
- 403 banned (410004 etc.) or fingerprint refusal with a valid sign-in: sign-in kept (`X-Magpie-Sign-In: kept`); bans hold for 6 hours locally (see above), fingerprint refusals back off.
- 403 `810000` quota exhausted becomes a synthetic 429 for the requested model only.
- 406: redacted hint with request-shape summary.
- Cooldown: `429 account_cooldown` with `Retry-After`.

## Install and test

```sh
magpie plugin add github:magpie-provider-Zey/magpie-autoclaw-auth
npm test           # node --test, offline unit + contract tests
npm run check      # shape / options / doc facts
npm run doctor     # offline read-only health check
npm run probe      # dry-run by default; --live reads the 3426 shim /v1/models
```

## Layout

| Path | Content |
|---|---|
| `index.mjs` | Plugin body: hooks, sign-in, catalog, usage, check-in, pacing and cooldown |
| `opencode.mjs` / `opencode2.mjs` | OpenCode 1.x / 2.x entry points |
| `echo.mjs` | 2xx echo normalization and SSE safety net |
| `pacing.mjs` | Per-account pacing gate and local cooldown |
| `redact.mjs` | Error text redaction |
| `captcha-auto.mjs` | Automatic Aliyun slider (headless browser + CDP) |
| `assets/icon.svg` | Plugin icon (same source as the data URI in `package.json`) |
| `docs/protocol.md` | Upstream endpoints, headers, catalog fields, error codes |
| `scripts/` | `check.mjs`, `doctor.mjs`, `probe-live.mjs` |
| `tests/unit/`, `tests/contract/` | Offline tests |
| `tests/upstream/` | Upstream bun tests archive (`*.upstream.mjs`, not run by `node --test`) |

## Known limits

- The automatic slider needs a local Edge or Chrome and the captcha CDN; without either it falls back to the manual guide page.
- CN SMS codes are entered by the user.
- The refresh token is shared with the AutoClaw desktop app and rotates; do not sign in to both at once.
- Upstream protocol can change; endpoint paths and client versions may need updates.

## License

MIT, see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
