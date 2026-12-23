# 错误码规范

每条错误说清三件事：**状态码**（宿主决定换号/换模型/退避）、**稳定 code**（机器读）、**message**（人读，已脱敏）。

## 本插件对外错误

| 场景 | 状态 | code | 头 / 说明 |
|---|---|---|---|
| 账号被上游停用/封禁 | 403 | `account_banned`（本地短路）；直接来自上游的封禁响应保留上游 code（如 410004） | `X-Magpie-Sign-In: kept`；文案 `AutoClaw: 账号已停用（<上游原话>）— 上游封禁，重新登录无效；可在 AutoClaw 官方申诉`；任一出口看到停用原话后写入 `autoclaw-usage.json` 的 `banned` 节点，有效期内（6 小时）对话/目录/刷新/签到直接本地回它，不打上游；任一 2xx 写墓碑清除；先于 429 冷却与 401 expired 判定 |
| 登录被上游拒绝 | 401 | — | `X-Magpie-Sign-In: expired`：两个 host 都拒绝该 token，或本区网关 401/403/410000 且不是封号、也没有停用记录 |
| 登录仍有效（指纹拒绝） | 403 | — | `X-Magpie-Sign-In: kept`：指纹被拒而登录仍有效；记风控退避 |
| 上游拒绝客户端指纹 | 403 | — | message 说明登录仍然有效；`X-Magpie-Sign-In: kept`（`signInHolds === true` 时） |
| 按模型免费额度用尽 | 403 → 合成 429 | — | 上游 810000「免费额度已用完」：只给被请求的那个模型出 `used:100` 窗口，不改账号登录态 |
| 请求形状被上游拒绝 | 406 | — | 插件按官方客户端形状改写请求后仍被拒：返回脱敏后的拒绝提示 |
| 本地账号冷却中 | 429 | `account_cooldown` | `Retry-After: <秒>`：冷却期内不发上游（429 按上游 Retry-After，403 指纹拒绝 30s 起翻倍封顶 10 分钟，任何 2xx 清零，其它 4xx/5xx 不计）；有停用记录时回 403 `account_banned` 而不是本行 |
| 自动安全验证失败回退 | — | `captcha_required`（引导页文案） | 自动滑块失败时回退到本地引导页手动完成；不抛异常、不锁死登录 |
| 上游 5xx / 网络失败 / 超时 | 原状态或 502/504 | — | `callEnvelope` 超时 20s；消息经 `redactText` 脱敏后截断 |
| 未登录 / 登录态缺失 | — | — | 不进入 loader；刷新时缺 refresh token 直接判过期，请重新粘贴登录；有停用记录时先说停用 |

## 脱敏规则（`redact.mjs`）

`Bearer`/`Basic` 令牌、JWT（`eyJ...`）、`access_token|refresh_token|id_token|token|api_key|apikey|x-api-key|secret|cookie|authorization|auth|password|passwd` 键值对、11 位手机号 → `[redacted]`。
错误文本先脱敏再截断；上游错误正文的业务语义保留。

## 状态码 → 宿主行为

| 状态 | 含义 | magpie 的行为 |
|---|---|---|
| 401 | 登录失效 | 标记账号 `signIn: expired`，引导重新登录 |
| 403 | 账号被拒 / 指纹 / 模型级 | 依 `X-Magpie-Sign-In` 决定保留或失效；不轻易丢号 |
| 429 | 限流 / 冷却 | 按 `Retry-After` 退避或换号 |
| 5xx / 504 | 上游异常 / 超时 | 可重试、可换号 |
