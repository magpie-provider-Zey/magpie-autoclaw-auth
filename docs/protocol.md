# AutoClaw 上游协议摘要

## 端点

| 用途 | 方法 | 路径 | host |
|---|---|---|---|
| 认证 envelope（oauth-url / oauth-login / captcha-config 等） | POST/GET | `/userapi/overseasv1/{vendor}-oauth-url`、`/userapi/overseasv1/{vendor}-oauth-login`、`/userapi/overseasv1/oauth-captcha-config` | 国际 `https://autoglm-api.autoglm.ai`；国内 `https://autoglm-api.zhipuai.cn` |
| 国际对话 | POST | `/autoclaw-proxy/proxy/autoclaw/v1/chat/completions` | `autoglm-api.autoglm.ai`（失败换 `autoglm-api.zhipuai.cn`） |
| 国内对话（managed） | POST | `/autoclaw-proxy/proxy/autoclaw/chat/completions` | `autoglm-acceleration-api.zhipuai.cn` |
| 模型目录 | GET | `/autoclaw-proxy/proxy/autoclaw-model-config` | 国际 `autoglm-api.autoglm.ai`；国内 `autoglm-acceleration-api.zhipuai.cn` |
| 积分钱包 v2 | GET | `/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw` | 本区 identity_gateway |
| 积分钱包 v1 兜底 | GET | `/agent-assetmgr/api/v1/wallet-instances?wallet_type=all` | 本区 identity_gateway |
| 活动积分流水 | GET | `/agent-assetmgr/api/v1/ledgers_std?biz_app_id=autoclaw&page_size=200&wallet_scope=campaign` | 本区 identity_gateway |
| 积分到期实例 | GET | `/agent-assetmgr/api/v1/points/expiring-instances?biz_app_id=autoclaw&window_seconds=2678400&page_size=100` | 本区 identity_gateway |
| 连续签到卡片 | GET | `/asset-operation/api/v1/checkin/card` | 国际 `autoglm-api.autoglm.ai`；国内加速域名 / `autoglm-api.zhipuai.cn` 备用 |
| 连续签到领取 | POST | `/asset-operation/api/v1/checkin/claim`（`{client_request_id}`） | 同上 |
| 用户资料 / 活动活跃 | POST | `/userapi/v1/user-info` | 本区 gateway（仅原生签到链路调用） |

业务 envelope：`{ code: 0, msg, data }`。认证 envelope 的签名头见 `index.mjs` 的 `bizHeaders()`。

## 请求头

- **国际对话**：AutoClaw 2.0.3 官方客户端指纹，`X-Channel: official`、`X-Version: 2.0.3`、`X-Lang: en`、`X-Client-Type: pc`、`X-Product: autoclaw`、`x_trace_id: autoclaw-desktop`、`X-Auth-Appid/X-Auth-TimeStamp/X-Auth-Sign`、`X-Request-Id`、`X-Session-Id`，以及 OpenAI SDK 6.26.0 的 `User-Agent` / `X-Stainless-*`。`X-Tm` 为 `mac`/`win`；Linux 省略。
- **国内对话**：AutoClaw 2.1.0，`X-Channel: AutoClaw26`、`X-Version: 2.1.0`、`X-Lang: zh-CN`、`User-Agent: AutoClaw/2.1.0 (...)`；请求体补官方 system 前缀、剔除 `max_tokens`。
- **目录**：`Accept: */*`，`X-Version` / `X-Channel` / `X-Lang` 同上，`X-Authorization: Bearer <AT>`。
- **签到卡片 / 领取**：AutoClaw 2.6 客户端头，`X-Channel: official`、`X-Version: 2.6.0`（国内）/ `2.6.1`（国外）、`X-Request-ID`。
- **user-info（活动）**：`X-Channel: AutoClaw20`、`X-Version: 2.2.0`、`User-Agent: AutoClaw/2.2.0 (win-x64)`、`X-Tm: win-x64`、`X-Product`。
- 插件从宿主带来的 `x-magpie-*`、`x-stainless-*` 头一律删除后再发上游。

## 模型目录字段

`GET /autoclaw-proxy/proxy/autoclaw-model-config` 返回 `{ models: [...] }`（最多 128 条），每条 `id`、`name`、`api`、`reasoning`、`input`、`contextWindow`、`maxTokens`、`reasoningLevels`、`metadata.gates`（`entitlement` / `experiment` / `channel`）、`metadata.forbiddenNotice`、`creditCostFactor`。

- 隐藏（`gates` 不满足）、Anthropic 协议（`api` 含 anthropic）不列出。
- 公开 id：目录条目 id 去 `zai_` / `zaicoding_` 前缀作为公开 id（在册五个模型有显式映射）；`api.id` 留上游 raw id，转发时 `body.model` 映射回 raw；2xx 回显归一到请求的公开 id。显示名须含公开 id 的字母数字串（`displayNameFor` 缺时附加 `(公开 id)`）。
- 上下文：`contextWindow` 经 `normalizeContextLimit`（>= 1,000,000 → 1,000,000；< 1M 保留并写 K tag；<= 0/缺 不写 `limit`）。
- `creditCostFactor` → 行 `rate`（0 或非数不写）。
- 目录缓存：TTL 10 分钟，key = providerId + token 哈希前 16 位，上限 64 条；同 key 在途共享；成功写缓存，失败回退内置表不写缓存。
- 目录事实（`autoclaw-usage.json` 的 `catalog` 节点）按公开 id 记账，并记 `raw` 原始 id 供别名查找；读盘时经 `normalizeCatalogFacts` 归一，旧格式（键 = raw id、无 `raw` 字段）也能映射回 raw。

## 错误码

- `810000`：按模型免费额度用尽（403 → 合成 429，只记被请求的模型）。
- `410004`：账号被封（403，`X-Magpie-Sign-In: kept`）；直接来自上游时保留上游 code，本地短路时 code 为 `account_banned`。
- `410000`：用户未登录（积分接口）；有停用记录时额度不显示「请重新登录」，改说停用。
- 401/403 裸拒绝：用积分接口确认登录是否仍有效（`signInHolds`）。
- 停用记录：refresh 信封 message、聊天 401/403、积分 401/403/410000 任一出现停用原话（`bannedSaid` 命中，如「账号已被停用」「banned」），即在 `autoclaw-usage.json` 的 `banned` 节点按账号键记 `{ at, until, said, providerId }`（不存令牌）；6 小时内对话/目录/刷新/签到本地短路（403 kept），任一 2xx 写 `{ cleared: true, until: 0 }` 墓碑清除。两个宿主进程按 `at` 较大者合并。
- 406：请求形状被拒（返回脱敏提示 + 形状摘要）。
- 404：任务接口已下线（签到卡片仍然可用）。

## 回显与上下文规则

- 2xx：顶层 `model`、`message.model`、`response.model` 改写为请求的公开 id（不是 raw id）。
- SSE：逐帧保留分隔符与换行；`reasoning_content` ↔ `reasoning` 空值桥接；chat 流缺 `data: [DONE]` 补齐；见到 `[DONE]` 停读并取消上游 reader。
- 上下文：见上「模型目录字段」。

## 登录流程（国际）

1. 本地起临时服务器（端口 18432 / 19654 / 19723 / 53699 之一），`?k=` 页面密钥。
2. 服务端问 `oauth-captcha-config` 是否需要滑块。
3. 需要 → `mintGuideCaptcha` 用无头浏览器打开引导页，拒掉第一次无痕回调逼出滑块，拟人轨迹拖过后页面 `captchaVerifyCallback` POST `/captcha` 写回执。
4. 用回执调 `{vendor}-oauth-url` 拿授权页地址，记下 `state`。
5. 宿主打开授权页 → 回调 `/auth/callback-{vendor}` 带 `code` + `state` → 调 `{vendor}-oauth-login` 换 token。
