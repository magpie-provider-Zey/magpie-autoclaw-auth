# CHANGELOG

## 0.2.47-local.20261223-r1 — 2026-12-23 私有 fork 首版

基线：`@magpie-community/opencode-autoclaw-auth` 0.2.47（上游 `magpie-community/plugins` packages/autoclaw）。

- 上下文与 tag：真实 `>= 1,000,000` 统一写 `1_000_000`；`< 1M` 保留真实值并写 `tag = Math.round(context/1000)+"K"`；已有 tag 合并为 `K · 原tag` 且 `<= 16` 字（码点/代理对安全）；未知不写 `limit`。新增 `zai_glm-5.4`（GLM-5.4，1M，文本+图片，low/high/max）。
- 目录缓存：`catalogModels` 加 10 分钟 TTL、按账号哈希隔离的 single-flight 与 64 条上限；失败不缓存。
- 回显：新增 `echo.mjs`，2xx JSON/SSE 把顶层 `model`、`message.model`、`response.model` 改写为请求的公开 id；SSE 逐帧保留分隔符、reasoning 双向桥接、chat 流补 `[DONE]` 并在见到 `[DONE]` 后停读。
- 风控：新增 `pacing.mjs`，每账号节流（最小间隔 250ms ± 30% 抖动、最多 2 在途）与本地冷却（429 按 Retry-After，403 风控 30s 起翻倍封顶 10 分钟，2xx 清零）；冷却期返回 `429 account_cooldown` + `Retry-After`，不发上游。
- 脱敏：新增 `redact.mjs`，错误文本、日志、`replySaid` 等输出经 `redactText`（Bearer/Basic/JWT/凭据键值/手机号）。
- 验证码全自动：新增 `captcha-auto.mjs`，国际版登录用无头 Edge/Chrome + CDP 拟人轨迹自动完成阿里滑块，拿到回执直接换授权页；失败回退引导页手动完成；`AUTOCLAW_AUTO_CAPTCHA=0` 关闭自动。
- 安全默认：`signin` 默认 false（原生 checkin 不受影响）；`signinTriedLocal` 有界（1000）。
- 元数据：`package.json` 版本 `0.2.47-local.20261223-r1`、author/engines/repository/homepage/bugs/files/scripts、`magpie.name`、`magpie.icon` data URI、`magpie.maxConcurrency: 4`、options 默认值；新增 LICENSE、NOTICE、PROVENANCE、ERROR-CODES、AGENTS、docs/protocol.md、registry-entry.json、assets/icon.svg、scripts/check|doctor|probe-live.mjs、离线测试。

验证：`node --test`（离线单元 + 契约）通过；`node scripts/check.mjs` 输出 CHECK_OK；`node scripts/doctor.mjs` 通过；`probe-live.mjs` 默认 dry-run。

未验证：真机 headless 滑块自动通过（需 Edge/Chrome + 外网验证码 CDN）；真上游 chat / 登录 / 签到（离线 mock 与静态检查覆盖）。
