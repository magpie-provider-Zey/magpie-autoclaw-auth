<div align="center">

<img src="assets/icon.svg" width="112" alt="AutoClaw (Zhipu)">

# AutoClaw (Zhipu) for magpie

### 国际版网页 OAuth（滑块自动完成）+ 国内手机号登录，实时模型目录、积分与按模型额度、每日签到。

[![version](https://img.shields.io/badge/version-0.2.47--local-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-AutoClaw%20web-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-1M%20context-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>magpie-community/plugins</code> packages/autoclaw 0.2.47 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与智谱 AI / AutoClaw 没有隶属或合作关系。私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai)（同时兼容 OpenCode）接到 AutoClaw（智谱 OpenClaw 云端账号体系）。包名 `@magpie-community/opencode-autoclaw-auth`，一个包注册两个供应商：`autoclaw`（国际）与 `autoclaw-cn`（国内）。登录后同时拿到模型调用与积分额度，支持多账号、故障切换、token 自动轮换、积分余额与每日签到。

## 通道

| 供应商 id | 登录方式 | 上游 host | 对话端点 |
|---|---|---|---|
| `autoclaw` | Google / z.ai 网页 OAuth（阿里滑块自动完成）、粘贴 accessToken | `autoglm-api.autoglm.ai` | `POST /autoclaw-proxy/proxy/autoclaw/v1/chat/completions`（`X-Authorization: Bearer <AT>`） |
| `autoclaw-cn` | 手机短信验证码（+86）、粘贴 accessToken | `autoglm-api.zhipuai.cn`，对话走 managed 网关 `autoglm-acceleration-api.zhipuai.cn` | `POST /autoclaw-proxy/proxy/autoclaw/chat/completions` |

- 对话请求带头部官方客户端指纹：国际版 AutoClaw 2.0.3（`official` 渠道），国内版 2.1.0（`AutoClaw26` 渠道）；自动剔除宿主自己的 `x-magpie-*` 与 `x-stainless-*` 头。
- 请求整形：补官方 system 前缀、剔除 `max_tokens`/`max_completion_tokens`、遮蔽外部 Harness 身份句。形状不合被上游 `406` 时返回脱敏后的提示与请求形状摘要（不含正文）。
- 模型目录、积分、按模型额度、签到卡片的端点见 [docs/protocol.md](docs/protocol.md)。

## 模型目录

模型表跟官方客户端一样从托管网关实时读取（`GET {gateway}/autoclaw-proxy/proxy/autoclaw-model-config`），带 10 分钟缓存与 single-flight；读不到时回退到内置表。按客户端版本或渠道隐藏的模型、Anthropic 协议的模型不列出。目录里的 `creditCostFactor` 写进模型行 `rate`。

内置表（公开 id 去厂商前缀：`zai_` / `zaicoding_` 不进公开 id；上游 raw routeModelId 留在 `api.id` 并作为请求别名继续可用）：

| 公开 id | 显示名 | 上游 raw id（`api.id`） | 上下文 | 能力 |
|---|---|---|---|---|
| `glm-auto` | GLM Auto | `zai_auto` | 200K（`tag: 200K`） | 文本 · 思考 |
| `glm-auto-fast` | GLM Auto Fast | `zai_auto-fast` | 200K（`tag: 200K`） | 文本 · 思考 |
| `glm-5.3` | GLM-5.3 | `zaicoding_glm-5.3` | 1M | 文本 · 思考 |
| `glm-5.4` | GLM-5.4 | `zai_glm-5.4` | 1M | 文本 + 图片 · 思考（low / high / max） |
| `glm-5.3-flash` | GLM-5.3-Flash | `zai_glm-5.3-flash` | 1M | 文本 · 思考 |

`autoclaw-cn` 的内置表同公开 id，上下文统一 1M。实时目录里的其它模型按同一规则呈现：公开 id 去掉 `zai_` / `zaicoding_` 前缀，`api.id` 留 raw id，显示名须包含公开 id 的字母数字串（不含时附加 `(公开 id)`），避免卡片上重复显示 id。请求可以发公开 id、旧的 raw id 别名或 `api.id`，转发时 `body.model` 一律映射回 raw id；2xx 回显归一到请求的公开 id。

### 上下文与 tag 规则

- 真实上下文 ≥ 1,000,000 一律写 `limit.context = 1000000`（前端显示 1M），不写上下文 tag。
- < 1,000,000 保留真实值并写 `tag = Math.round(context / 1000) + "K"`；已有 tag 合并为 `K · 原tag`，不超过 16 个字（按码点截断，不拆代理对）。
- 未知上下文不写 `limit`，不猜。

### 响应回显与 SSE

- 所有 2xx 响应（JSON 与 SSE）把协议已知位置的 `model` 改写为请求的公开模型 id：顶层 `model`、`message.model`、`response.model`。非 2xx 原样返回。
- SSE 逐帧处理并保留原分隔符与换行风格（LF / CRLF）；多行 `data:` 先拼接再解析；非 JSON 帧原样透传。
- reasoning 双向桥接：`reasoning_content` 与 `reasoning` 只有另一边为空时补写，不覆盖不同值。
- chat 流缺 `data: [DONE]` 时自动补一帧；见到 `[DONE]` 停止读取上游并取消 reader。

## 登录与续期

```sh
magpie plugin add github:magpie-provider-Zey/magpie-autoclaw-auth
magpie plugin login autoclaw "AutoClaw 网页登录（Google / z.ai）"
magpie plugin login autoclaw-cn "AutoClaw 手机验证码登录（国内）"
magpie plugin login autoclaw "AutoClaw 粘贴 accessToken 登录"
magpie provider test autoclaw glm-auto
magpie quota
```

**国际版网页 OAuth**：插件在回环地址取官方回调端口池（18432 / 19654 / 19723 / 53699）之一起临时服务，先向服务端确认本次登录是否需要安全验证；需要时在隐藏的无头 Edge/Chrome 里打开本地引导页，按拟人轨迹拖完阿里滑块，拿到回执后直接换授权页地址，宿主打开即可去 Google / z.ai 登录，回调自动捕获 code 换 token。整个过程用户无感；自动验证失败时回退到引导页手动完成滑块。设 `AUTOCLAW_AUTO_CAPTCHA=0` 可关闭自动滑块。回调 code 必须匹配授权页下发的 `state`；本地写接口只接受本机来源；除回调外每个请求要带引导页地址里的 `?k=` 密钥。`AUTOCLAW_OAUTH_HOST` 可改监听地址（容器/远程场景）。

**国内版**：手机短信验证码登录（需要收到短信，属账号身份认证，人工输入）。

**粘贴 accessToken**：贴入已有 AT（`Bearer ` 前缀自动剥掉），先向上游确认有效才保存；refreshToken 可留空，没 RT 的账号到期后重新粘贴。

**续期**：token 过期前自动轮换；同一 refreshToken 的刷新在途共享（single-flight，60 秒内复用），refresh token 一次一换不双花；写回失败的续期在内存兜底。只带 AT 的账号到期直接判过期。

## 验证码与风控

- 国际版登录的阿里滑块由本机无头浏览器自动完成（见上），拖动失败自动重试，仍失败则回退到引导页手动完成；不锁死登录、不抛异常。
- 每账号节流闸：两次请求起始间隔至少 250ms（±30% 抖动），同一账号最多 2 个在途请求。
- 本地冷却：上游 429 按 `Retry-After` / `x-ratelimit-reset*` 记录（上限 30 分钟，缺省 60 秒）；403 指纹拒绝按风控指数退避（30 秒起翻倍，封顶 10 分钟；其它 4xx/5xx 不计）；任何 2xx 清零。冷却期内直接返回 `429 account_cooldown` + `Retry-After`，不发上游。
- 停用账号：任一出口看到上游的停用原话（如「账号已被停用」）就记在 `autoclaw-usage.json` 的 `banned` 节点（不存令牌）；6 小时内对话、目录、刷新、签到本地短路（403 kept，`account_banned`），额度不再说「请重新登录」，任一 2xx 清除。
- 按模型额度用尽（403 `810000`）只记在被请求的模型上，不连坐账号其它模型。
- 自动补签开关默认关；错误文本、日志经 `redactText` 脱敏（Bearer / JWT / token 字段 / 手机号）。

## 额度与签到

- **积分窗口**：WorkBuddy 卡片同款进度条（`used`/`amount`/`limit`/`unit: "积分"`，`quotaLeft` 下显示「余额 / 总量 积分 · 剩余%」）。纯积分制，`v2/wallets` 优先、`v1/wallet-instances` 兜底；细分钱包附在余额行括号里。上游没有「总额」字段，分母取本进程观察到的本轮峰值（余额任何上涨即新一轮，已用 = 峰值 − 余额），余额 0 时给 `used: 100` 沉底。「积分何时作废」读 `points/expiring-instances`（1 分钟缓存），带 `runsOutAt`/`runsOut` 供路由先花快过期的。
- **按模型的免费额度**：上游只给「用尽」文案不给数值；只在真用尽时为被请求的模型出一行 `used: 100` 窗口（`models: [id]`），复核间隔 15 分钟起翻倍封顶 6 小时，一次 200 清账。
- **每日签到**：原生签到钩子 `auth.checkin`（magpie Settings → Usage → Plugins 的 Daily check-in，默认关）。连签卡片（2.6 客户端）与任务接口两套都领；任务接口下线时不算失败。只有原生签到链路会调 `user-info` 领登录类活动奖励。
- **活动积分窗口**：有活动流水时在额度窗口末尾追加一条进度条（`aside`，总量 = 窗口内累计入账，已用 = 已领 − 剩余，数据来源 `ledgers_std?wallet_scope=campaign`，10 分钟缓存）。

## 插件选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `signin` | `false` | 旧链路自动补签总开关（不影响原生 checkin） |
| `signinOnUsage` | `false` | 查额度 / 刷新时自动补签 |
| `signinHour` | `null` | 限定补签小时：`8` = 仅本地时间 8:00–8:59 补签；`null` 不限 |
| `dump406` | `false` | 406 诊断落盘（默认关；只写 system/developer 与形状摘要，0600，留最近 10 份） |

旧链路开关两个通道：插件 options 优先，配置文件 `~/.config/magpie/autoclaw.json` 兜底（热读取）；原生签到开关只在 GUI Settings 里。

## 错误分类

状态码、稳定 code 与中文提示的完整表见 [ERROR-CODES.md](ERROR-CODES.md)。要点：
- 401：登录失效（`X-Magpie-Sign-In: expired`）。
- 403 停用/封禁（410004 等）或指纹拒绝而登录仍有效：保留登录（`X-Magpie-Sign-In: kept`）；停用记 6 小时本地短路（见上），指纹拒绝记风控退避。
- 403 `810000` 额度用尽：转合成 429，只挡被请求的模型。
- 406：返回脱敏提示与请求形状摘要。
- 冷却中：`429 account_cooldown` + `Retry-After`。

## 安装与测试

```sh
magpie plugin add github:magpie-provider-Zey/magpie-autoclaw-auth
npm test           # node --test，离线单元与契约测试
npm run check      # 形状 / 选项 / 文档事实检查
npm run doctor     # 离线只读体检
npm run probe      # 默认 dry-run；--live 才读 3426 shim /v1/models
```

## 目录结构

| 路径 | 内容 |
|---|---|
| `index.mjs` | 插件主体：钩子、登录、目录、额度、签到、节流与冷却 |
| `opencode.mjs` / `opencode2.mjs` | OpenCode 1.x / 2.x 入口 |
| `echo.mjs` | 2xx 回显归一与 SSE 安全网 |
| `pacing.mjs` | 每账号节流闸与本地冷却 |
| `redact.mjs` | 错误文本脱敏 |
| `captcha-auto.mjs` | 国际版登录阿里滑块自动完成（无头浏览器 + CDP） |
| `assets/icon.svg` | 插件图标（与 `package.json` 的 data URI 同源） |
| `docs/protocol.md` | 上游端点、请求头、目录字段、错误码 |
| `scripts/` | `check.mjs`、`doctor.mjs`、`probe-live.mjs` |
| `tests/unit/`、`tests/contract/` | 离线测试 |
| `tests/upstream/` | 上游 bun 测试归档（`*.upstream.mjs`，不随 `node --test` 运行） |

## 已知限制

- 自动滑块依赖本机 Edge 或 Chrome 与外网验证码 CDN；找不到浏览器或缺网时回退到引导页手动完成。
- 国内版短信验证码需人工输入。
- refresh token 与 AutoClaw 桌面端共用会互踢，勿同时登录。
- 上游协议可能随时变更，端点路径与客户端版本号可能需随官方客户端更新。

## 许可

MIT，见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
