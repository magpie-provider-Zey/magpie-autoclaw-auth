# NOTICE

本仓库是面向 magpie / OpenCode 的 AutoClaw（智谱）供应商插件私有维护版，基于上游仓库
`magpie-community/plugins` 的 `packages/autoclaw`（`@magpie-community/opencode-autoclaw-auth` 0.2.47，MIT，2026-12-23 导入）改造。
本仓库包名保持 `@magpie-community/opencode-autoclaw-auth`，对外 provider id 保持 `autoclaw` 与 `autoclaw-cn`。

## 上游

- 上游来源：`magpie-community/plugins` packages/autoclaw 0.2.47；许可证 MIT（版权行 `Copyright (c) 2026 magpie-community contributors`），全文见 [LICENSE](LICENSE)。
- 上游测试归档在 `tests/upstream/`（bun:test，文件名 `*.upstream.mjs`），不随 `node --test` 运行。
- 本 fork 不跟随上游自动更新；本仓库是事实来源，变更见 [CHANGELOG.md](CHANGELOG.md) 与 [PROVENANCE.md](PROVENANCE.md)。

## 本地修改（相对上游 0.2.47）

- 上下文与 tag 归一：真实上下文 >= 1,000,000 统一写 `1_000_000`；< 1M 保留真实值并写 `tag = Math.round(context/1000)+"K"`；已有 tag 合并成 `K · 原tag` 且 <= 16 字（码点/代理对安全）；未知不猜。
- 新增模型 `zai_glm-5.4`（GLM-5.4）；模型目录增加 TTL 缓存、single-flight 与容量上限。
- 2xx 响应回显归一（JSON 顶层 / message / response 的 `model`；SSE 逐帧改写、`[DONE]` 安全网、reasoning 双向桥接）；错误文本与日志脱敏。
- 每账号节流闸（最小间隔带抖动、并发上限 2）与本地冷却（429 按 Retry-After，403 风控指数退避，2xx 清零）；冷却期内直接返回 `429 account_cooldown`。
- 国际版登录的阿里云滑块由本机 headless Edge/Chrome 自动完成（验证码全自动、用户无感）；失败回退到引导页手动完成。可用 `AUTOCLAW_AUTO_CAPTCHA=0` 关闭。
- 自动补签开关 `signin` 默认 **false**（原生签到钩子不受影响）。
- 包元数据、README、CHANGELOG、NOTICE、PROVENANCE、ERROR-CODES、AGENTS、docs/protocol.md、registry-entry.json、scripts/check|doctor|probe-live.mjs、离线测试与图标文件。

## 声明

本插件为非官方插件，与智谱 / AutoClaw 没有隶属或合作关系。上游协议随时可能变化，使用风险自负。
真实凭据与账号数据只保存在 magpie 自己的配置目录，仓库、日志与测试不保存明文凭据。
私人仓库，仅限受邀成员使用，请勿外传或公开分发。
