# Provenance

This repository is an independent private fork maintained under the GitHub organization
[magpie-provider-Zey](https://github.com/magpie-provider-Zey). It no longer follows upstream
updates automatically; this repository is the source of truth.

- Upstream origin (baseline import, commit 1): github:magpie-community/plugins packages/autoclaw @ 0.2.47 (`f6b39fe`)
- Local polish (commit 2): 2026-12-23, against the magpie plugin standards (context 1M/K tags, SSE echo, redaction, pacing/cooldown, full-auto captcha)
- Current package: `@magpie-community/opencode-autoclaw-auth` 0.2.47-local.20261223-r2, repo `github:magpie-provider-Zey/magpie-autoclaw-auth`
- Upstream test archive: `tests/upstream/` (bun:test, `*.upstream.mjs`, not run by `node --test`)
- Offline test suite: `node --test` (offline unit + contract tests; no network, no credentials)
- Live acceptance: not run from this repository; the magpie 3426 shim `/v1/models` is checked by `scripts/probe-live.mjs --live`
- Maintainer: Zey0829 (org member)
