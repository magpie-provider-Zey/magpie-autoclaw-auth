# CHANGELOG

## 0.2.47-local.20261227-r2 — 2026-12-27 额度窗口改成 WorkBuddy 同款进度条（国内 & 国际）

- 卡片 UI：`auth.usage` 的窗口改成 WorkBuddy 卡片同款进度条（`used`/`amount`/`limit`/`unit: "积分"`，`quotaLeft` 下显示「当前 / 总量 积分 · 剩余%」）。
  - `积分`：原「积分余额」文字窗口（`balance` 钱包型）+ 仅在有过消耗时才出现的「本轮消耗」行，合并成一条常驻进度条；分母用本进程观察到的本轮峰值（`balanceObserve`，余额任何上涨即新一轮），已用 = 峰值 − 当前；余额 0 报 `used: 100` 沉底；到期批次（`runsOutAt`/`runsOut`）挂在这条上。
  - `活动积分`：原本纯文字 `display` 行改成 `aside` 进度条，总量 = 窗口内累计入账（`claimed`），已用 = `claimed − remaining`，带活动名（如「活动积分（每日签到奖励）」）与最早到期批次的 `runsOutAt`/`runsOut`；只有过期、没有入账时退回文字行。
  - 路由口径随之从 `balance` 钱包型（#3950 按余额绝对值排序）变成 `used` 占比（按本轮已用比例排序）。
- 测试：新增两条 contract 用例（两条窗口字段/百分比/到期；余额 0 → `used: 100`、不编 `limit`）；`node --test` 85/85；`node scripts/check.mjs` CHECK_OK。

## 0.2.47-local.20261227-r1 — 2026-12-27 修复连续签到卡片被误报「无响应」

- 根因：2026-12-23 停用短路提交（40381f4）把 `checkinCall` 里正常响应的 `return { env, status: res.status };` 替换成了只处理 `banned` 的分支（`if (banned) return { env, status: res.status, banned };`），code 0 的正常信封没有 return，循环走完落进 `{ unreachable: true }`。从 2026-12-24 00:10 首次签到起每次都被判「连续签到卡片无响应」（`plugin-checkin.json`：12-24/25/26/27 均 failed，连签断在 12-23）；走同一 `checkinCall` 的 `readCheckinCard`（用量卡今日签到状态）与 `fetchExpiring`（到期批次）同样拿不到数据。
- 修复：`checkinCall` 补回 `return { env, status: res.status };`，`banned` 分支保留。
- 测试：新增两条回归用例（卡片已领 → done；未领 → claim → claimed）；`node --test` 83/83；`node scripts/check.mjs` CHECK_OK。

## 0.2.47-local.20261224-r1 — 2026-12-24 模型 id 映射排查与旧目录事实归一

- 排查全插件：内置表 5 个公开 id ↔ 上游 raw id 一一对上（`glm-auto`→`zai_auto`、`glm-auto-fast`→`zai_auto-fast`、`glm-5.3`→`zaicoding_glm-5.3`、`glm-5.4`→`zai_glm-5.4`、`glm-5.3-flash`→`zai_glm-5.3-flash`）；无静态不可用/已下线模型列表，只有 `overseasModels` 上一行「zai_glm-5-turbo / tdpsk_deepseek-* 已下线」的旧探测注释（模型从未进过内置表，不构成屏蔽），改为事实描述。上游 400/404/429 正文原样透传，不做改写。
- 修复：`autoclaw-usage.json` 的 `catalog` 节点里改名前的旧格式事实（键 = raw id、无 `raw` 字段，2026-12-23 海外写入）此前未归一：`catalogFactsOf` 原样返回，导致 `rawOfRequested` 认不到只存在于实时目录的模型（`glm-5.3-flashx-legal` 查 raw 回自己）、`normalizeModelTable` 回退表 `api.id` 停在公开 id。新增 `normalizeCatalogFacts`（键归一为公开 id、从 `zai_`/`zaicoding_` 旧键补 `raw`），`catalogFactsOf` 与 `modelQuotaSyncFromDisk` 读盘时都过一遍。
- 测试：新增旧格式目录事实归一用例（`catalogFactsOf` / `rawOfRequested` / `publicOfRequested` / `provider.models` 回退）；`node --test` 81/81；`node scripts/check.mjs` CHECK_OK；`check.mjs` marker 增 `normalizeCatalogFacts`。

验证：3426 `/v1/models` 见 `autoclaw-cn/glm-5.4`、`autoclaw-cn/glm-5.3`、`autoclaw-cn/glm-5.3-flash`（`glm-5.3-flash` 是内置表没有、只在实时目录里的模型，公开 id 正确）；3426 实发 `autoclaw-cn/glm-5.3-flash`、`glm-5.4`、`zai_glm-5.4`（旧 raw 别名）均被宿主挡在积分不足 402（账号余额 0，未到上游），无法据此验证上游 id。

未验证：海外 `autoclaw` 账号已停用（403 account_banned），本轮无法实发；上游对模型 id 的 200/429 响应未实测（离线 mock 与「宿主 402」已落盘）。

## 0.2.47-local.20261223-r4 — 2026-12-23 小改进批次

- 验证码回执失败闭合：`/captcha` 空回执回 400 `{ok:false}`；引导页只在 `response.ok && body.ok===true` 置通过并解锁「继续授权」，失败/超时保持禁用并提示重试。
- 登录码翻译：631001/631002/630014 在 refresh、`agent-send-code`、oauth-login 错误里翻成可执行中文提示（保留上游原话）；401001 归入 `signIn:"expired"`。
- 额度用尽 403→429 带 `Retry-After`：有官方重置时刻报到那时（封顶 6h），没有按首档复核间隔 15 分钟（900 秒）。
- 冷却 epoch：`createAccountCooldown` 的 `noteLimit/noteRisk` 递增 epoch，`blocked/get` 带 epoch；`loader.fetch` 用读到的 epoch 调 `clear`，在途旧成功不清新风控；无 epoch 的 `clear(key)` 照旧。
- 810001 瞬时高峰限流：聊天自动按 Retry-After 短退避（≤2s）重试一次，仍失败回 429 保留上游文案，不记账号冷却。
- SSE 首字前每 4 秒 `: keepalive` 注释（仅在 `desiredSize>0` 时写），首字/结束/取消即停；非流式不动。
- 写回失败的续期在用量卡片挂「续期成功但还没写进存储，请重新登录或检查存储权限」提示行（写回恢复后消失），`auth.refresh` 返回值带 `message`。
- 跨进程续期锁：`auth.refresh`/`refreshShared`/checkin `renewOnce` 接 `client.auth.lock`；锁内重读存储，另一进程刚轮换的新 RT 直接采用；锁内拿到的新令牌在释放锁之前写回存储（`afterRenew`，签到 `renewOnce` 与 `auth.refresh` 都走这条），别的进程拿到锁时读到的是新 RT；锁存在但 fn 前失败时抛 `lockFailed` 不无锁续期；无 lock 宿主走旧路。

验证：`node --test` 80/80；`node scripts/check.mjs` CHECK_OK。

未验证：3426 实机；真实阿里滑块/810001/锁的跨进程实测（均为离线 mock）。

## 0.2.47-local.20261223-r3 — 2026-12-23 停用账号提示与本地短路

- 停用记录：任一出口看到上游停用原话（refresh 信封 message「您在使用过程中多次违规，账号已被停用…」、聊天 401/403、积分 401/403/410000、签到卡片 410004 等）就在 `autoclaw-usage.json` 的 `banned` 节点按账号键记 `{ at, until, said, providerId }`（脱敏原话，不存令牌；`bannedNote/bannedBlocked/bannedUntil/bannedClear`）。6 小时（`BANNED_HOLD_MS`）有效，跨宿主进程按 `at` 较大者合并；任一真实 2xx 写 `{ cleared: true, until: 0 }` 墓碑清除（无记录不写盘）；超过保留期（6h15m）自动清行。
- 本地短路：有效期内 `loader.fetch` 直接回 403 kept（`error.code: "account_banned"`，文案 `AutoClaw: 账号已停用（原话）— 上游封禁，重新登录无效；可在 AutoClaw 官方申诉`），先于 429 冷却与 401 expired；`refreshShared/refreshTokens/auth.refresh` 不打上游直接抛同文案 kept 错误；`catalogModels` 不发请求、`provider.models` 回退表挂 `Symbol.for("magpie.fellBack")/("magpie.fellBackWhy")` 说明停用；`checkin` 直接抛同文案。
- 检测扩面：`accountRefusal` 记录并统一文案；`signInHolds` 读钱包 401/403 正文里的停用原话；`walletRead` 的 410000 也读停用原话；`taskList/signinStatus/checkinCall/checkinCard/dailySignin` 的停用响应记下并统一抛出；`usage` 有停用记录时 410000 不再说「请重新登录」。无停用记录的 410000 仍是原文案。
- 并发：`usageStateSave` 写前强制重读磁盘再合并，避开 Windows 时间戳粒度导致另一进程刚写的行（含停用记录）被旧内存态覆盖。
- 文档与检查：ERROR-CODES、docs/protocol.md、README/README.en、AGENTS 同步；`scripts/check.mjs` 增停用函数与文档断言。

验证：`node --test` 69/69；`node scripts/check.mjs` CHECK_OK；`node scripts/doctor.mjs` ok。

未验证：3426 实机（重载后另跑）；归档 `tests/upstream/index.upstream.mjs` 的英文精确断言与本版中文统一文案不再逐字一致（归档不运行、不改）。

## 0.2.47-local.20261223-r2 — 2026-12-23 模型名按标准对齐

按模型命名标准（先看指纹、公开 id 去厂商前缀、显示名含公开 id 字母数字串）改名：

- 公开 id：`zai_auto` → `glm-auto`、`zai_auto-fast` → `glm-auto-fast`、`zaicoding_glm-5.3` → `glm-5.3`、`zai_glm-5.4` → `glm-5.4`、`zai_glm-5.3-flash` → `glm-5.3-flash`；显示名 `GLM Auto`、`GLM Auto Fast`、`GLM-5.3`、`GLM-5.4`、`GLM-5.3-Flash`。没指纹不改版本号，只去厂商前缀。
- 映射分离：`PUBLIC_ID_BY_RAW` / `publicIdOf` / `rawOfRequested` / `publicOfRequested` / `displayNameFor`（`index.mjs`）；内置表与实时目录行都以公开 id 为键，`api.id` 留上游 raw id；请求可发公开 id、旧 raw 别名或 `api.id`，loader 转发前把 `body.model` 映射回 raw，2xx JSON/SSE 回显归一到请求的公开 id。
- provider.models 回退归一：宿主给的旧 raw 键缓存表（改名前的 `autoclaw` 缓存）经 `normalizeModelTable` 变成公开 id 键、`api.id` 留 raw、显示名含公开 id；实测海外号被封目录读不到时，回退表不再退回旧 id。
- 实时目录：条目 id 去 `zai_` / `zaicoding_` 前缀作公开 id；目录事实（`autoclaw-usage.json` 的 `catalog`）按公开 id 记账并记 `raw` 供别名查找；按模型额度账本统一用公开 id 作键。`displayNameFor` 在目录名缺公开 id 字母数字串时附加 `(公开 id)`。
- 检查加严：`scripts/check.mjs` 增「公开 id 纯 slug 无厂商前缀」「`api.id` 是 raw 且与公开 id 不同」「显示名含公开 id 字母数字」「映射往返」「目录行公开键 / raw api.id / 去前缀」断言；测试同步更新并加旧 raw 别名回显用例。
- 文档：README / README.en 模型表、docs/protocol.md、AGENTS.md 同步。

验证：`node --test` 50/50；`node scripts/check.mjs` CHECK_OK；`node scripts/doctor.mjs` ok。

未验证：改名后的 3426 实机显示与 `--live` 探测（部署重载后另跑）。

## 0.2.47-local.20261223-r1 — 2026-12-23 私有 fork 首版

基线：`@magpie-community/opencode-autoclaw-auth` 0.2.47（上游 `magpie-community/plugins` packages/autoclaw）。

- 上下文与 tag：真实 `>= 1,000,000` 统一写 `1_000_000`；`< 1M` 保留真实值并写 `tag = Math.round(context/1000)+"K"`；已有 tag 合并为 `K · 原tag` 且 `<= 16` 字（码点/代理对安全）；未知不写 `limit`。新增 `zai_glm-5.4`（GLM-5.4，1M，文本+图片，low/high/max）。
- 目录缓存：`catalogModels` 加 10 分钟 TTL、按账号哈希隔离的 single-flight 与 64 条上限；失败不缓存。
- 回显：新增 `echo.mjs`，2xx JSON/SSE 把顶层 `model`、`message.model`、`response.model` 改写为请求的公开 id；SSE 逐帧保留分隔符、reasoning 双向桥接、chat 流补 `[DONE]` 并在见到 `[DONE]` 后停读。
- 风控：新增 `pacing.mjs`，每账号节流（最小间隔 250ms ± 30% 抖动、最多 2 在途）与本地冷却（429 按 Retry-After，403 封号/指纹拒绝 30s 起翻倍封顶 10 分钟，2xx 清零）；冷却期返回 `429 account_cooldown` + `Retry-After`，不发上游。
- 脱敏：新增 `redact.mjs`，错误文本、日志、`replySaid` 等输出经 `redactText`（Bearer/Basic/JWT/凭据键值/手机号）。
- 验证码全自动：新增 `captcha-auto.mjs`，国际版登录用无头 Edge/Chrome + CDP 拟人轨迹自动完成阿里滑块，拿到回执直接换授权页；失败回退引导页手动完成；`AUTOCLAW_AUTO_CAPTCHA=0` 关闭自动。
- 安全默认：`signin` 默认 false（原生 checkin 不受影响）；`signinTriedLocal` 有界（1000）。
- 元数据：`package.json` 版本 `0.2.47-local.20261223-r1`、author/engines/repository/homepage/bugs/files/scripts、`magpie.name`、`magpie.icon` data URI、`magpie.maxConcurrency: 4`、options 默认值；新增 LICENSE、NOTICE、PROVENANCE、ERROR-CODES、AGENTS、docs/protocol.md、registry-entry.json、assets/icon.svg、scripts/check|doctor|probe-live.mjs、离线测试。

### 初版之后的复审修复

- 冷却：只有上游 429 记限流冷却，普通 4xx/5xx 不记风控；403 封号（410004 等）与 403 指纹拒绝才记风控退避；风控窗口过期后计数归零。
- 节流：定时器唤醒排队请求，修掉在途占满后的永久挂起；串行请求也遵守最小间隔，空闲时不清零下一放行时间。
- 回显：SSE 最后一帧 `[DONE]` 无尾空行时只补一个 `[DONE]`；见到 `[DONE]` 停读并丢弃尾部多余帧。
- 验证码全自动：引导页 25 秒、等滑块 12 秒、单次拖动结果 4 秒、最多 2 次；失败立刻回退到手动引导页，不阻塞登录；自动路径用已收到的回执直接换授权页地址，成功后返回的登录对象带 `localUrl`（本地回调监听器，清理用）；`openAuth` 提到请求处理器外，自动路径能直接调用。
- 脱敏：`x-api-key` / `password` / `passwd` 键值也脱敏。
- 检查：README 中英文过期文案扫描；`magpie.icon` 与 `assets/icon.svg` 同源校验。

验证：`node --test`（离线单元 + 契约）通过；`node scripts/check.mjs` 输出 CHECK_OK；`node scripts/doctor.mjs` 通过；`probe-live.mjs` 默认 dry-run。

未验证：真机 headless 滑块自动通过（需 Edge/Chrome + 外网验证码 CDN）；真上游 chat / 登录 / 签到（离线 mock 与静态检查覆盖）。
