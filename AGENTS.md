# AGENTS.md —— 给 AI 执行者的入口

本仓库是 AutoClaw（智谱）magpie 供应商插件的私有维护版，一个包注册 `autoclaw`（国际）与 `autoclaw-cn`（国内）两个 provider。

## 命令

```sh
npm test           # node --test：离线单元与契约测试（tests/unit、tests/contract）
npm run check      # 形状 / 选项 / 文档事实检查（输出 CHECK_OK）
npm run doctor     # 离线只读体检，输出 JSON
npm run probe      # 默认 dry-run；node scripts/probe-live.mjs --live 才读 3426 shim /v1/models
```

## 仓库布局

| 路径 | 管什么 |
|---|---|
| `index.mjs` | 钩子装配、登录、目录、额度、签到、节流冷却 |
| `opencode.mjs` / `opencode2.mjs` | OpenCode 1.x / 2.x 入口（原样保留） |
| `echo.mjs` | 2xx 回显归一、SSE `[DONE]` 安全网、reasoning 桥接 |
| `pacing.mjs` | 每账号节流闸与本地冷却 |
| `redact.mjs` | 错误文本脱敏 |
| `captcha-auto.mjs` | 国际版登录阿里滑块自动完成（无头浏览器 + CDP） |
| `docs/protocol.md` | 上游端点、头、目录字段、错误码 |
| `tests/upstream/` | 上游 bun 测试归档，不随 `node --test` 运行 |

## 不能改坏的规则

1. **不碰宿主与凭据**：不改 `~/.config/magpie/**` 任何文件（测试用 `_internal.setUsageStatePath` 指到临时目录）；不打印 token / refresh / 手机号；上游请求头不带 `x-magpie-*`、`x-stainless-*`。
2. **上下文与 tag**：>= 1,000,000 写 `1_000_000`；< 1M 保留真实值并写 `tag = Math.round(context/1000)+"K"`；tag <= 16 字且不拆代理对；未知不猜。
3. **2xx 才改回显**：只改协议已知位置的 `model`（顶层 / `message.model` / `response.model`），归一到请求的公开 id；非 2xx 原样返回；SSE 逐帧保留分隔符；`[DONE]` 后停读。
3b. **模型 id**：公开 id 去 `zai_` / `zaicoding_` 前缀（`glm-5.4`、`glm-5.3-flash` 等），`api.id` 留上游 raw id；旧 raw id 是请求别名，转发前 `body.model` 映射回 raw；显示名须含公开 id 的字母数字串；check 断言只加严不能删弱。
4. **安全默认**：`signin` 默认 false；`dump406` 默认 false；原生签到开关由宿主控制。
5. **风控**：节流闸与冷却只在内存、有界；冷却期内不发上游；合成 429 的按模型额度不记账号冷却；403 指纹拒绝风控退避 30 秒起翻倍封顶 10 分钟，2xx 清零。停用账号另记 `usageState.banned`（同一 autoclaw-usage.json，0600，不存令牌；6 小时本地短路，403 kept，2xx 写墓碑清除）；停用检查先于冷却与 401 expired。
6. **验证码全自动**：国际版滑块用无头浏览器自动完成，失败回退引导页，不抛异常；`AUTOCLAW_AUTO_CAPTCHA=0` 关闭自动。CN 短信码人工输入。
7. **错误分类**：401/403/410004/810000/406 的语义与 `X-Magpie-Sign-In` 头照旧；新增停用本地短路 403 `account_banned`（文案统一 `账号已停用（原话）— 上游封禁，重新登录无效`，不写「请重新登录」）；错误文本经 `redactText`。
8. **上游归档不动**：`tests/upstream/` 不改内容。

## 禁止项

- 不把 magpie / 宿主名称写进发往上游的请求头。
- 不删除或改写上游错误的业务语义（只脱敏凭据模式、截断长度）。
- 不把真实凭据、手机号、JWT 写进仓库、测试夹具与日志。
- 不在测试里发真实网络请求。
