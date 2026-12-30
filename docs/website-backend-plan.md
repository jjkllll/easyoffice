# 官网与服务后端方案（CloudBase 数据 + 临时服务器部署）

> 注：文中 `jjkllll.top` 临时域名为历史规划记录；当前线上统一使用 `https://easyoffice.top`（主页/后台）、`https://api.easyoffice.top`（后端）、`https://easyoffice.top/easyoffice/`（下载与更新 feed），详见 `docs/updates.md`。

> 对接现有 EasyOffice（Electron + React + TypeScript）项目。目标：官网 + 版本更新 + 客户记录 + 模型调用 + 费用记录。数据库用腾讯云开发 CloudBase（后续可迁 MySQL）；临时环境部署在 `43.142.52.28` + `jjkllll.top`，正式域名 `easyoffice.top` 备案通过后切换。

## 0. 现状：项目里已经能用什么

| 能力 | 现状（代码位置） | 本方案怎么用 |
| --- | --- | --- |
| 自动更新 | electron-updater 已编译进程序；feed 由构建期 `EASYOFFICE_UPDATE_URL` 决定，产物为 `latest.yml` / `beta.yml` / 安装包 / `.blockmap`（`docs/updates.md`，`apps/shell/electron-builder.cjs`）；`.github/workflows/release.yml` 目前传空串 | 直接用 COS + CDN 静态托管，**不需要后端代码** |
| 桌面登录 | 设备码流程已实现：`POST /api/office_addin_auth/device_code` → 浏览器批准 → 轮询 `/token` → `/session` → `/api/api_tokens/create`（`packages/ai-search/src/easyoffice-auth.ts`）。基址取运行时 `EASYOFFICE_AUTH_BASE_URL`，**未设置时默认指向 genspark**，且没有像 GA 那样通过 `extraMetadata` 打进安装包 | 官网自己实现邮箱注册；桌面端复用这个设备码壳做登录/绑定（M3）。M1 需要把服务地址按 `extraMetadata` 方式打进包 |
| AI 模型 | 仅 BYOK；`packages/ai-provider` 已支持“自定义”OpenAI 兼容端点（`baseUrl` + `apiKey` + 协议 profile，见 `registry.ts` custom 适配器） | 后端网关就是一个 OpenAI 兼容端点，桌面端**不用改协议** |
| 设备标识 | 已有随机安装 ID `analyticsClientId`（`apps/shell/src/main/analytics.ts`，存 `userData/app-settings.json`，GA4 匿名统计用，可关闭） | 直接复用它的值作为 `deviceId`，不新增第二个安装标识 |
| 统计 | GA4，只发事件 + 版本 + 平台 + 语言，不含文档内容（`PRIVACY.md`） | 保留；自建后端记录另走一套 |
| 服务端目录 | `server/` 为空目录 | 后端代码放这里；官网另建 `site/` |

**结论：更新、登录壳、模型协议都能复用。真正要新写的是：官网、一个 Node 服务（API + 模型网关）、客户端心跳/设备号上报（+ 可选登录整合）、发布流水线改造。**

## 1. 总体架构

> 部署分两阶段：**临时环境**用服务器 `43.142.52.28` + 域名 `jjkllll.top`；**正式环境**在 `easyoffice.top` 备案通过后切换（`www` / `api` / `dl` 子域）。域名统一由环境变量和部署配置注入，代码里不硬编码。

```
 浏览器（官网/控制台）        桌面客户端 EasyOffice
        │  https                 │  https
        ▼                        ▼
 官网静态站                ┌───────────────────────────┐
 （临时 jjkllll.top，      │ api.jjkllll.top（临时）     │
  → 正式 www.easyoffice.top）│ → api.easyoffice.top       │
        │  fetch API       │ 服务器 43.142.52.28         │
        └─────────────────▶│ Docker + Nginx/Caddy       │
                           │  • /api/*  账号/心跳/记录   │
                           │  • /v1/*   模型网关(SSE)    │
                           │  单个 Node/TS 服务          │
                           └───────────┬───────────────┘
                                       │ @cloudbase/node-sdk（服务端）
                                 ┌─────▼─────┐
                                 │ CloudBase │ users/devices/model_calls/
                                 │ 文档数据库 │ accounts/ledger/orders ...
                                 └───────────┘
  更新文件（安装包/latest.yml/releases.json）→ 服务器静态目录，dl.jjkllll.top（后期迁 COS+CDN / dl.easyoffice.top）
  使用简介视频 → B 站官方 iframe 外链（不占自家带宽）
```

- **数据用 CloudBase**：文档数据库权限设为“仅服务端可读写”，浏览器和桌面端永远拿不到 DB 凭据，所有读写走 HTTPS API。云托管/静态托管留到正式环境按需启用。
- **API 与模型网关合并成一个 Node/TS 服务**（Hono），首期用 Docker 跑在 `43.142.52.28`，Nginx/Caddy 反代 + HTTPS。SSE 长连接要注意反代配置：`proxy_buffering off`、`proxy_read_timeout` ≥ 300s、`X-Accel-Buffering: no`；服务端等待上游时每 15 秒发 `: ping` 保活。
- **官网静态站**先与后端共用服务器（Nginx 直接托管 `site/` 构建产物），正式域名备案后再迁 CloudBase 静态托管/CDN。
- **更新文件**先放服务器静态目录（发布脚本上传），正式环境可迁 COS + CDN；官网版本页读 `releases.json`。
- **邮箱验证码**优先用 CloudBase 身份认证自带的“邮箱 + 验证码”能力，不够用再换腾讯云 SES；不要自建 SMTP。
- **在线支付**：充值订单 `orders` + 支付回调验签 + `ledger` 幂等入账；商户号随 `easyoffice.top` 备案同步申请，首期可先完成代码并用沙箱/手工入账联调。
- **余额扣减与流水**用 CloudBase 文档数据库的服务端事务（`startTransaction` / `runTransaction`）。
- 实现上把集合名和 DB 访问收在 `server/src/db.ts` 一个文件，之后迁 MySQL 只改这一层。

## 2. 数据模型（CloudBase 文档数据库）

金额一律用**整数“微元”**（1 元 = 1,000,000 微元），杜绝浮点误差。时间用服务端 `Date`。

| 集合 | `_id` | 主要字段 | 说明 / 索引 |
| --- | --- | --- | --- |
| `users` | userId | email(小写)、status、createdAt、lastLoginAt | email 唯一索引。无密码 |
| `devices` | deviceId (UUID) | userId?、firstSeenAt、lastSeenAt、launches、heartbeats、activeSec、lastIp、lastVersion、platform、osVersion、boundAt | 未注册/注册设备都只此一条，`_.inc` 原子累加。索引 userId、lastIp |
| `ip_buckets` | `sha256(ip)` | firstSeenAt、lastSeenAt、hits、activeSec、lastDeviceId | 没有 deviceId 的请求按 IP 兜底记录 |
| `login_codes` | `sha256(email)` | codeHash、expiresAt、tries、ip | 10 分钟过期，定时清理 |
| `sessions` | `sha256(token)` | userId、deviceId?、createdAt、expiresAt、revokedAt | 30 天有效；退出即删 |
| `api_keys` | `sha256(key)` | prefix（前 8 位，仅展示）、userId?、deviceId?、name、status、createdAt、lastUsedAt | 只存哈希；明文只在创建时返回一次 |
| `accounts` | userId | balanceMicro、updatedAt | 只有注册用户有余额；首版不提供匿名免费额度，匿名设备不建账户 |
| `orders` | orderId | userId、amountMicro、provider(`wechat`/`alipay`/...)、status(`pending`/`paid`/`closed`/`refunded`)、providerTradeNo、createdAt、paidAt、closedAt | 在线充值订单；回调校验订单号+金额，入账走 `ledger` 幂等。索引 userId+createdAt、status |
| `ledger` | 自动 | accountId、ts、kind(`grant`/`recharge`/`consume`/`refund`/`adjust`)、amountMicro（带符号）、balanceAfterMicro、refType、refId、note、operator | 余额的唯一凭据；`(refType, refId, kind)` 唯一索引做幂等（充值：`refType='order'`、`refId=orderId`），余额可随时由流水重算 |
| `model_calls` | requestId | ts、userId、deviceId?、keyHash、ip、model、upstream、promptTokens、completionTokens、cacheTokens?、estimated?、costMicro、chargeMicro、status(`pending`/`ok`/`failed`/`aborted`)、durationMs、error? | 索引 ts、userId+ts、deviceId+ts、status |
| `prices` | model | upstream、upstreamModel、costInPerM、costOutPerM、priceInPerM、priceOutPerM、active、effectiveAt | 单位：微元 / 百万 token（例：2 元/百万 token = 2,000,000） |
| `quota_daily` | `d:<deviceId>:<YYYY-MM-DD>`、`i:<sha256(ip)>:<YYYY-MM-DD>` | count | **预留**：首版不启用，后续 free 额度方案再开启 |

索引：users.email 唯一、api_keys 用 `_id`（哈希）即主键、orders.userId+createdAt、model_calls 四个组合索引、devices.userId、quota_daily 自动过期清理。表量小，不需要额外汇总表；日报表以后用定时任务从 `model_calls` 聚合。

## 3. 客户记录与身份

识别优先级：**userId（邮箱注册）> deviceId（机器号）> IP 哈希**。

- **deviceId**：首次启动生成随机 UUID，存 `userData/app-settings.json`（直接复用现有 `analyticsClientId` 的值）。客户端在请求里带 `X-Device-Id`，服务端只校验 UUID 格式。
- **IP**：从反代（Nginx/Caddy）覆盖写入的可信头取（上线时确认 `x-forwarded-for` 还是 `x-real-ip`，**不信任客户端自带的头**）。存 `devices.lastIp` 和 `model_calls.ip`，只用于防刷与兜底识别，不当主键（NAT 后多人共 IP）。
- **未注册**：启动与运行时心跳只更新 `devices` 文档：`launches`（使用次数，冷启动 +1）、`heartbeats`、`activeSec`（使用时长）、`lastSeenAt`、版本、平台、IP。`activeSec` 由服务端按相邻两次心跳间隔累加并封顶 10 分钟（心跳每 5 分钟一次），**不写事件流水**，避免每台设备每天 288 条垃圾数据，也不信任客户端自报时长。没有 deviceId 的老客户端走 `ip_buckets`：按 `hits` 计次数、按首末时间与命中次数估算时长。
- **注册**：邮箱 + 6 位验证码即可（免密，首次登录自动建用户）。注册后把已绑定的 deviceId 的匿名记录归属到 userId（`devices.userId` 改挂即可，历史 `model_calls` 保留 deviceId，按用户聚合时按该用户名下全部 deviceId 查）。客户视图以 `users.email` 为主：一条注册客户聚合展示其名下全部设备的启动次数、使用时长、最近活跃、模型调用、费用与余额；未绑定用户的设备与 `ip_buckets` 单独作为“未注册客户”列出。
- **绑定设备**：桌面端“登录”按钮打开浏览器 `${PUBLIC_SITE_URL}/login?device=<deviceId>`（临时 `https://www.jjkllll.top`，正式 `https://www.easyoffice.top`），用户在页面用邮箱登录，成功后页面调 `POST /api/me/devices/bind {deviceId}`。桌面上也可显示 6 位配对码，页面输码绑定。deviceId 本身是随机 UUID、未公开暴露，作为初级持有证明；后续可升级为设备密钥签名。
- **客户记录页**是聚合视图，不另建宽表：注册客户按 userId 列出其设备、启动次数、近 7 天活跃、模型调用数、消费、余额、最近 IP；未注册客户按 deviceId / lastIp 列出同样字段。管理端查询用 CloudBase 聚合管道或分页查询。
- **客户端上报只当事件**：次数、在线时长、消费全部服务端计算，忽略客户端传的任何计数字段。

**隐私边界**：新增采集 deviceId、IP、版本、平台、邮箱。需同步更新 `PRIVACY.md` 与网站隐私政策，说明用途、保留期（建议原始调用记录 180 天），并提供删除渠道（先管理员手工删，后续自助）。继续沿用现有“匿名使用统计”开关语义：关闭 = 不发心跳、不记录匿名客户；官方托管模型/免费额度要求开启统计或登录账号。不采集文档内容、文件名、路径。

## 4. 账号与会话

- `POST /api/auth/code {email}`：校验邮箱格式；同一邮箱 60 秒内不可重发，同一 IP 每小时 ≤ 10 次；6 位码哈希入库，10 分钟过期，最多试 5 次。
- `POST /api/auth/login {email, code}`：验码；不存在则创建 `users`；生成 32 字节随机 session token，DB 只存 `sha256(token)`，返回 `{token, user}`。
- 之后 `Authorization: Bearer <token>`。`POST /api/auth/logout` 删会话。无密码、无找回密码、首版无第三方登录。
- 管理员 = 环境变量 `ADMIN_EMAILS` 白名单，不建 RBAC 表。

## 5. 模型调用网关

客户端用法（现有能力，零协议改动）：设置 → AI → 自定义服务商：Base URL `${PUBLIC_API_URL}/v1`（临时 `https://api.jjkllll.top/v1`，正式 `https://api.easyoffice.top/v1`），API Key 为控制台签发的 `eo_...`，协议 OpenAI 兼容，模型填价目表里的 id。

- 接口：`POST /v1/chat/completions`（流式 + 非流式透传）、`GET /v1/models`（返回 `prices.active` 列表）。
- 上游首版只接 1–2 家 OpenAI 兼容厂商（如 DeepSeek），上游 key 只放服务器/云托管环境变量；**上游地址是服务端固定表，不接受客户端传 URL**（天然防 SSRF）；模型白名单来自 `prices` 生效行。
- 认证与额度：Bearer key 哈希查 `api_keys`；首版网关 key **只归属注册用户**（未登录设备只记心跳，不签发网关 key），调用走 `accounts.balanceMicro` 余额。转发前检查（余额 ≤ 0 返回 402），流结束后结算扣费；并发少量透支可接受，后续再加预扣。
- 免费额度：**首版不提供**。数据模型保留 `quota_daily` 集合与 `/api/devices/register` 接口位置，后续做 free 额度方案（如上游免费额度池、活动赠送次数）时再启用，不改变现有接口结构。
- 流式：透传 SSE；上游是 OpenAI/DeepSeek 时注入 `stream_options: {include_usage: true}` 拿 usage；拿不到时按字符估算并在 `model_calls.estimated=true` 标注；等待上游首个 token 期间每 15 秒发 `: ping` 保活，避免 60 秒空闲断连；无论正常结束、取消还是上游报错都写回 `model_calls`（失败/中断 `chargeMicro=0`）。
- 计费：`costMicro = ceil(promptTokens × costInPerM / 1e6) + ceil(completionTokens × costOutPerM / 1e6)`；对客户 `chargeMicro` 同式用 `price*` 字段。数据库事务内：`accounts.balanceMicro` 扣减 + 追加 `ledger(consume)` + 更新 `model_calls`。`requestId` 做幂等。
- 首版不做：embeddings / 语音 / 生图 / 搜索代理、Anthropic/Gemini 协议转换、多上游自动兜底。等有明确用户需求再加。

## 6. 费用记录

- 两个视角同一份数据：客户看自己的 `model_calls` 与 `ledger`（消费明细、余额、充值记录）；运营方看上游成本 `costMicro` 与客户收入 `chargeMicro` 的日/模型汇总（毛利）。
- **支持在线支付**：新增 `orders` 充值订单与支付回调。首期接微信支付 Native（扫码）或支付宝当面付/电脑网站支付；商户号随 `easyoffice.top` 备案同步申请。回调流程：验签 → 校验 `orderId` 与金额 → 事务内把订单置 `paid` 并写 `ledger(kind='recharge', refType='order', refId=orderId, amountMicro=订单金额)`；`(refType, refId, kind)` 唯一索引保证重复回调不重复入账，同时 `orders` 状态更新做幂等。若商户号短期办不下来，可先用已备案主体可用的第三方聚合支付过渡，但需评估合规与费率。
- 管理员后台保留 `POST /api/admin/ledger {accountId, amountMicro, note}` 手工入账，用于测试、补偿与兑换码入账。
- `accounts.balanceMicro` 是缓存值，`ledger` 的合计是真相；发现不一致时按流水重算。

## 7. 更新与版本

- 不改现有自动更新机制。CI（`release.yml`）在打包后把安装包、`latest.yml`/`beta.yml`、`.blockmap` 上传到服务器静态目录 `easyoffice/` 前缀，临时地址 `https://dl.jjkllll.top/easyoffice/`，构建时传 `EASYOFFICE_UPDATE_URL`（当前 workflow 传的是空串）；正式域名备案后切 `https://dl.easyoffice.top/easyoffice/` 或迁 COS + CDN。
- 同时生成并上传 `releases.json`（版本、渠道、平台、日期、大小、sha512、下载地址、更新说明），官网版本页直接读它，**更新不需要进数据库**。
- 缓存策略：安装包长缓存（文件名带版本、不可变）；`*.yml` / `releases.json` 短缓存（Nginx 设 `Cache-Control: no-cache` 或短 max-age），后期接 CDN 时发布后刷新 CDN，否则 electron-updater 可能读到旧清单。保留旧版安装包（客户端 `allowDowngrade=false`，坏版本只能靠更高版本修）。
- 公开发布前补安装包签名并在 `electron-builder` 配 `win.publisherName`，否则更新器只校验 sha512、不校验安装包签名（`docs/updates.md` 已注明）。

## 8. 官网主页与后台管理页

- 静态 SPA（与仓库同栈 Vite + React，复用 `packages/ui` 主题 token），首期由服务器 Nginx 托管（正式备案后迁 CloudBase 静态托管）。路由：`/` 首页、`/download`、`/versions`、`/login`、`/console`（设备、用量、费用、充值、API Key）、`/admin`。
- 首页内容（简介、功能、截图、版本、下载）放仓库 JSON/Markdown，CI 构建时生成页面，**不做 CMS**。版本号从 `releases.json` 读。
- 使用简介视频：直接用 B 站官方外链 `https://player.bilibili.com/player.html?bvid=BVxxxxxxxxxx&page=1`，附“在 B 站打开”链接和封面图（部分网络/系统屏蔽 iframe 时兜底）。
- 控制台鉴权用 Bearer token 存 `localStorage`（CORS 由 `CORS_ORIGINS` 配置，临时允许 `https://www.jjkllll.top`，正式切 `https://www.easyoffice.top`）；首页纯静态不依赖 API。

### 8.1 后台管理页（先做用户登录管理系统）

首版后台管理页放在 `server/` 内置静态资源 `server/public/admin/`，由同一服务托管在 `/admin`（纯 HTML/CSS/JS，无构建步骤，先跑通功能；后期再并入官网 SPA）。同一套邮箱验证码登录，`ADMIN_EMAILS` 白名单内的账号登录后进入后台，非管理员返回 403。

| 模块 | 能做什么 |
| --- | --- |
| 登录 | 邮箱 + 验证码登录；开发环境（`EMAIL_PROVIDER=console`）响应带 `devCode` 方便本地联调；token 存 `localStorage` |
| 概览 | 注册用户数（总数/启用/禁用/今日新增）、未注册设备数、IP 兜底记录数、有效会话数、累计启动次数与使用时长 |
| 注册用户管理 | 列表搜索（邮箱）、按状态筛选；展示注册时间、最近登录、登录次数、名下设备数/启动次数/使用时长、有效会话数；可查看详情、禁用/启用（禁用即拒绝登录并清除全部会话）、按会话踢下线、删除用户（解绑设备并清除会话，设备回归未注册列表） |
| 会话管理 | 查看全部/有效会话（所属邮箱、设备、IP、创建时间、过期时间）；可强制下线（删除会话） |
| 未注册设备管理 | 查看未绑定 `userId` 的设备（`deviceId`、启动次数、心跳次数、使用时长、最近活跃、最近 IP、版本、平台）；支持按 `all/unregistered/registered` 切换与搜索；可删除记录 |
| IP 兜底记录 | 查看无 `deviceId` 客户端按 IP 哈希聚合的 `ip_buckets`（命中次数、估算时长、首末时间、最近设备）；可删除 |

## 9. 接口清单

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/auth/code`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/me` | 邮箱验证码登录 |
| `POST /api/devices/heartbeat` | 匿名/登录设备心跳：`{deviceId, appVersion, platform, osVersion, seq?}`；无限流凭据，按 IP+deviceId 限频 |
| `POST /api/devices/register` | **预留**：匿名设备申请网关 key/免费额度，首版不启用 |
| `POST /api/me/devices/bind` | 登录后绑定 deviceId |
| `GET /api/me/devices`、`GET /api/me/usage?from&to`、`GET /api/me/fees`、`GET /api/me/balance`、`GET /api/me/ledger` | 控制台数据 |
| `POST /api/me/recharge/orders`、`GET /api/me/recharge/orders/:orderId` | 创建充值订单（返回二维码/支付参数）、查询订单状态 |
| `POST /api/payments/notify/:provider` | 支付回调（验签 + 幂等入账，非用户接口） |
| `GET/POST /api/me/keys`、`DELETE /api/me/keys/:prefix` | 网关 key 管理（仅注册用户） |
| `POST /v1/chat/completions`、`GET /v1/models` | 模型网关（OpenAI 兼容，Bearer 为网关 key） |
| `GET /api/admin/overview` | 后台概览：注册/未注册/会话等汇总 |
| `GET /api/admin/users?q&status&page&limit`、`GET /api/admin/users/:userId`、`PATCH /api/admin/users/:userId`、`DELETE /api/admin/users/:userId` | 注册用户管理：列表、详情、禁用/启用、删除（解绑设备并清会话） |
| `GET /api/admin/sessions?userId&activeOnly`、`DELETE /api/admin/sessions/:id` | 会话查看与踢下线 |
| `GET /api/admin/devices?scope&q&page&limit`、`DELETE /api/admin/devices/:deviceId` | 设备管理（默认 `scope=unregistered` 即未注册设备） |
| `GET /api/admin/ip-buckets`、`DELETE /api/admin/ip-buckets/:id` | IP 兜底记录查看与删除 |
| （M2/M4）`GET /api/admin/model-calls`、`POST /api/admin/ledger` | 模型调用与手工入账（管理端，`ADMIN_EMAILS` 白名单） |
| （M3）`/api/office_addin_auth/{device_code,token,session}`、`/api/api_tokens/create`、`/api/api_tokens/revoke` | 复用桌面端现有设备码登录壳 |

## 10. 部署配置（临时服务器 → 正式域名）

1. **临时环境**：服务器 `43.142.52.28` + 域名 `jjkllll.top`。先解析 `www` / `api` / `dl` 到该服务器并配 HTTPS 证书（腾讯云免费证书或 acme.sh）。登录用 SSH 密钥，不使用明文密码；服务器密码和腾讯云密钥都不入仓库/文档。
2. **正式环境**：`easyoffice.top` 备案通过后解析 `www` / `api` / `dl` 到服务器，切换环境变量与构建配置即可，代码不硬编码域名；旧临时域名保留一段时间做 301。
3. **CloudBase 环境**（按量计费）：实际为 PostgreSQL 实例（无文档数据库），服务端统一通过腾讯云 API `ExecutePGSQL` 访问，业务集合映射为 `eo_<collection>` 表（`id TEXT PRIMARY KEY, data JSONB`）；`@cloudbase/node-sdk` 文档库接口不可用。
4. **表与索引**：`migrations/init-collections.mjs` 通过 `ExecutePGSQL` 幂等建表/建索引（用法 `node --env-file=.env migrations/init-collections.mjs`）。
5. **后端部署（与服务器现有网页隔离）**：服务器无 Docker，实际采用 **systemd 独立服务**：系统用户 `easyoffice`，目录 `/opt/easyoffice-server`（`dist/ public/ migrations/ package*.json .env`，`npm ci --omit=dev`），unit `/etc/systemd/system/easyoffice-server.service` 以 `/usr/bin/node dist/index.js` 运行并只监听 `127.0.0.1:3000`；复用已有 `api.jjkllll.top` server 块（`/etc/nginx/conf.d/jjk-image.conf`，改前备份 `jjk-image.conf.bak-easyoffice`），仅将其 `location /` 替换为 `include /etc/nginx/snippets/easyoffice-api-proxy.conf`（保留原 `jjk-image.service` 的 `/admin-http`、`/favicon.ico`）；`nginx -t` 通过后 reload。SSE 路径 `/v1/` 关闭缓冲、读超时 300s；健康检查 `GET /healthz`。环境变量见第 14 节。`deploy/docker-compose.yml`（`name: easyoffice-server`、`EO_HOST_PORT`）保留为有 Docker 环境时的备选。
6. **官网静态站**：Nginx 直接托管 `site/` 构建产物（`www.jjkllll.top` / `jjkllll.top`）；正式备案后可迁 CloudBase 静态托管。
7. **更新文件**：发布脚本上传到服务器静态目录 `easyoffice/`（`dl.jjkllll.top`），正式后切 `dl.easyoffice.top` 或迁 COS + CDN。
8. **邮件**：登录验证码/邮箱找回使用腾讯云 SES（`EMAIL_PROVIDER=ses`，`SES_REGION` + `SES_FROM_EMAIL`/`SES_FROM_NAME`/`SES_TEMPLATE_ID`，TC3 签名调用 `SendEmail`）；需在 SES 控制台完成发信域名或发信地址验证。实测可用地域为 `ap-hongkong`，该地域已有发信域名 `easyoffice.top` 但未验证、无发信地址：需在 DNSPod 为 `easyoffice.top` 添加 MX `mxbiz1.qq.com.`、TXT SPF `v=spf1 include:qcloudmail.com ~all`、TXT DKIM（`qcloudhk2048._domainkey.easyoffice.top`，完整值取 `GetEmailIdentity`）、TXT DMARC `_dmarc.easyoffice.top` `v=DMARC1; p=none`，验证后 `CreateEmailAddress` 创建 `noreply@easyoffice.top`，并将 `SES_REGION` 改为 `ap-hongkong`、`SES_FROM_EMAIL` 改为 `noreply@easyoffice.top`。未配置时本地用 `console`。**当前线上临时采用 `EMAIL_PROVIDER=console`**：验证码写入服务日志（`journalctl -u easyoffice-server`），生产环境响应不返回 `devCode`；SES 验证完成后再切回 `ses`。
9. **本地开发**：`server/` 独立 `package.json`；非机密配置放 `.env`，密钥/密码（`TENCENTCLOUD_SECRET_ID`、`TENCENTCLOUD_SECRET_KEY`、`TOKEN_PEPPER`、`ADMIN_PASSWORD`、`RELEASE_TOKEN`）以明文单独存放在 `server/secrets.env`，两者均被根 `.gitignore` 忽略、严禁上传 GitHub；服务启动时自动加载这两个文件（显式环境变量优先）；`DB_DRIVER=cloudbase` 直连云端 PostgreSQL 或 `memory` 本地调试。

## 11. 安全与防刷清单

- DB 不暴露给客户端；key、session、验证码只存哈希；明文 key 只在签发时返回一次。
- 邮箱验证码与心跳按 IP 限频；网关按 key + IP 限流；请求体大小、`max_tokens` 上限、模型白名单。
- 网关上游固定表；日志不打印 key/token/邮件正文；错误透传只返回上游 HTTP 状态与脱敏消息。
- 未注册统计可能被伪造 deviceId 刷次数：服务端只把上报当事件、按 IP+deviceId 限频并封顶心跳时长；后续 free 额度方案启用前必须补 IP 限额/风控。
- 支付：金额由服务端套餐表计算、不接受客户端传金额；回调必须验签并校验订单号+金额+商户号；重复回调靠 `ledger` 唯一索引幂等；回调 URL 走 HTTPS，不把未验签的回调当结果。
- 隐私：更新 `PRIVACY.md`、网站隐私政策、删除入口（先人工）。

## 12. 里程碑与你要做的事

| 阶段 | 内容 | 客户端/仓库改动 | 完成标志 |
| --- | --- | --- | --- |
| M0 基础设施 | 服务器 `43.142.52.28` + 临时域名 `jjkllll.top` 的 DNS/HTTPS、CloudBase 环境与集合、发布上传步骤、首页骨架含 B 站视频 | `release.yml` 上传步骤、`EASYOFFICE_UPDATE_URL` 指向 `dl.jjkllll.top` | 官网可访问，更新 feed 可拉取 |
| M1 记录 + 账号 + 官网 | 服务骨架、集合、心跳接口、邮箱登录与会话、后台管理页（概览/用户/会话/未注册设备/IP）及管理端 API、隐私文本更新 | 新增 `server/`、`site/`；桌面端 `deviceId` + 心跳（`apps/shell/src/main` 新模块，复用 `analyticsClientId`），服务地址用 `extraMetadata` 打进包 | 心跳入库，管理端能看到并管理注册/未注册客户 |
| M2 模型网关 + 费用 | `/v1/*` 网关、key 签发（仅注册用户）、价目表、usage 结算、余额/流水、控制台用量与费用页、管理员入账 | 桌面端：把网关 key/base URL 自动写入“自定义端点”或让用户手动填（现有设置页支持）；验证云服务器反代真实流式请求 60 秒保活 | 流式调用完成并正确扣费入账 |
| M3 桌面端整合 | 桌面登录沿用设备码壳：`device_code` 带 deviceId、`auth_url` 指向官网登录页，签发网关 key；`extraMetadata` 写入 `authBaseUrl`/`serviceBaseUrl`，不再默认 genspark | `easyoffice-auth.ts` 小改、`electron-builder.cjs` 注入、AI 里“官方服务”适配到自己的网关 | 桌面端从官网登录并自动拿到 key |
| M4 在线支付与运营 | 微信/支付宝充值（`orders` + 回调 + 幂等入账）、自助删除账号、日汇总报表、告警（上游花费/5xx/余额异常） | 官网充值页、支付回调路由；商户号随备案申请，先沙箱/手工入账联调 | 回调入账与流水一致、订单状态正确 |
| M5（后续） | free 额度方案：启用 `quota_daily`、`/api/devices/register`、上游免费额度池/活动赠送与 IP 风控 | 网关额度分支、官网活动页 | 免费额度可控且不被轻易刷 |

**已确认的决定**：
1. 桌面端登录**沿用现有设备码壳**（`easyoffice-auth.ts` 外壳），官网 `/login` 承接，不重写登录 UI。
2. 首版**不提供匿名免费额度**；后续 free 方案再启用 `quota_daily` 与 `/api/devices/register` 预留位。
3. **支持在线支付**，设计见第 6 节；商户号与 `easyoffice.top` 备案并行申请。
4. 临时环境：服务器 `43.142.52.28` + 域名 `jjkllll.top`；正式域名 `easyoffice.top` 备案中，通过后切换；服务器密码不入库。
5. 心跳统计**沿用现有“匿名使用统计”开关**，并更新隐私条款。

**还需你提供**：B 站使用简介视频的 BV 号/链接；首批上游模型厂商与 key；支付商户号（备案后）。

## 13. `server/` 代码结构（Node/TS + Hono + CloudBase Node SDK）

单个服务同时承载 `/api/*` 与 `/v1/*`，代码全部放 `server/`，独立 `package.json`（不加入根 workspaces，避免 Electron 打包/根测试脚本扫描它）。

```
server/
├─ package.json            # 依赖：hono、@hono/node-server、@cloudbase/node-sdk、zod；dev：tsx、vitest、typescript
├─ tsconfig.json
├─ .env.example            # 只列变量名；真实值放服务器环境变量 / 本地 .env（已被根 .gitignore 忽略）
├─ Dockerfile              # 临时服务器镜像（node:22-alpine，npm run build 后 node dist/index.js）
├─ public/admin/           # 后台管理页静态资源（index.html、app.js、style.css），由服务托管在 /admin
├─ deploy/
│  ├─ docker-compose.yml   # 临时服务器部署（只监听 127.0.0.1）
│  └─ nginx.conf.example   # HTTPS 反代 + SSE 关闭缓冲 + 官网静态站 + 更新文件目录
├─ migrations/
│  └─ init-collections.mjs # 幂等创建集合、索引、权限（仅服务端可读写）
└─ src/
   ├─ index.ts             # 入口：加载配置、创建 DB、监听端口
   ├─ app.ts               # createApp({config, db})：Hono 实例、CORS、体大小限制、挂载路由、/healthz、/admin 静态页
   ├─ config.ts            # 读取并校验环境变量（缺必填项直接启动失败）；DB_DRIVER=cloudbase|memory
   ├─ db.ts                # 数据库入口：集合名常量、Database 接口、CloudBase 驱动 + 内存开发驱动（未来迁 MySQL 只改这里）
   ├─ lib/
   │  ├─ crypto.ts         # sha256、HMAC pepper、随机 token / 6 位码
   │  ├─ ip.ts             # 从可信转发头取客户端 IP
   │  └─ errors.ts         # 统一错误结构与脱敏
   ├─ middleware/
   │  ├─ auth.ts           # 解析 Bearer session（后台）与网关 key（/v1）
   │  ├─ admin.ts          # ADMIN_EMAILS 白名单
   │  └─ rate-limit.ts     # 按 IP / key / 邮箱的频控（对话/验证码/心跳）
   ├─ routes/
   │  ├─ health.ts         # GET /healthz
   │  ├─ site.ts           # GET /api/site/meta：简介、版本、B 站 BV 号/地址（官网首页读）
   │  ├─ releases.ts       # GET /api/releases：读/转发 releases.json（官网版本页读）
   │  ├─ auth.ts           # POST /api/auth/{code,login,logout}，GET /api/me
   │  ├─ devices.ts        # POST /api/devices/heartbeat；register 预留不启用
   │  ├─ me.ts             # /api/me/{devices,usage,fees,balance,ledger,keys}
   │  ├─ payments.ts       # 创建/查询充值订单、POST /api/payments/notify/:provider
   │  ├─ gateway.ts        # GET /v1/models、POST /v1/chat/completions（SSE 透传 + 保活 + 结算）
   │  ├─ admin.ts          # /api/admin/{overview,users,sessions,devices,ip-buckets}；model-calls/ledger 留到 M2/M4
   ├─ services/
   │  ├─ email-code.ts     # 验证码生成/哈希/过期/频控；发信优先 CloudBase 身份认证
   │  ├─ customers.ts      # 客户聚合：注册用户（邮箱为主，聚合名下设备）> 未注册设备 > IP 兜底
   │  ├─ billing.ts        # 微元计费公式、事务扣费、ledger 幂等、余额重算
   │  ├─ payment.ts        # 订单、微信/支付宝适配、回调验签、幂等入账
   │  └─ upstream.ts       # 上游厂商固定表、SSE 解析、usage 提取/估算、15s ping 保活
   └─ tests/               # 计费公式、身份优先级、幂等、支付回调、SSE 解析等单测
```

分层规则：`routes/*` 只做 HTTP 解析/鉴权/响应；`services/*` 放业务规则与事务；`db.ts` 是唯一数据库入口。官网首页/版本页只读 `site/meta` 与 `releases.json`，后端不可用时首页仍能由静态内容兜底。

## 14. 环境变量（服务器/本地 `.env`，`.env.example` 同名单）

| 变量 | 用途 |
| --- | --- |
| `PORT` | 服务监听端口，默认 `3000`（容器只映射到 `127.0.0.1`） |
| `DB_DRIVER` | `cloudbase`（生产）或 `memory`（本地开发/测试）；`memory` 可配 `MEMORY_DB_FILE` 持久化到 JSON |
| `EMAIL_PROVIDER` | `console`（开发：验证码打印到日志，并在响应里返回 `devCode`）或 `ses`（腾讯云邮件推送，生产） |
| `SES_REGION` / `SES_FROM_EMAIL` / `SES_FROM_NAME` / `SES_TEMPLATE_ID` | SES 地域、已验证发信地址、显示名、可选模板 ID（模板变量 `code`） |
| `TCB_ENV_ID` | CloudBase 环境 ID（PostgreSQL 实例环境） |
| `TENCENTCLOUD_SECRET_ID` / `TENCENTCLOUD_SECRET_KEY` | 访问 CloudBase（`ExecutePGSQL`）与 SES（`SendEmail`）；自建服务器必填，仅存于 `.env` |
| `EO_HOST_PORT` | 服务器 compose 映射的本机端口（只绑定 127.0.0.1，默认 3000，避免与现有网页冲突） |
| `ADMIN_EMAILS` | 管理员邮箱白名单，逗号分隔 |
| `TOKEN_PEPPER` | session / key / 验证码哈希的 HMAC 盐（必填，高熵随机串） |
| `PUBLIC_SITE_URL` | 官网地址：临时 `https://www.jjkllll.top`，正式 `https://www.easyoffice.top` |
| `PUBLIC_API_URL` | API 地址：临时 `https://api.jjkllll.top`，正式 `https://api.easyoffice.top` |
| `PUBLIC_DL_URL` | 更新文件基址：临时 `https://dl.jjkllll.top/easyoffice/`，正式 `https://dl.easyoffice.top/easyoffice/` |
| `CORS_ORIGINS` | 允许的官网源，临时 `https://www.jjkllll.top`，正式 `https://www.easyoffice.top` |
| `TRUSTED_IP_HEADER` | 反代透传的真实 IP 头（Nginx 覆盖写入，如 `x-real-ip`；不信任客户端自带） |
| `UPSTREAM_<NAME>_BASE_URL` / `UPSTREAM_<NAME>_API_KEY` | 上游模型厂商固定地址与密钥（如 DeepSeek） |
| `PAYMENT_PROVIDER` + 微信/支付宝商户号与密钥 | 备案后填；未配置时只走管理员手工入账/沙箱 |
| `FREE_QUOTA_DEVICE_PER_DAY` / `FREE_QUOTA_IP_PER_DAY` | **预留**：首版不启用（free 方案 M5 再开） |
| `SITE_BILIBILI_BV` / `SITE_BILIBILI_URL` | 首页使用简介视频的 B 站 BV 号与跳转链接 |
| `HEARTBEAT_INTERVAL_SEC` | 心跳间隔（默认 300），用于 `activeSec` 上限计算 |

## 15. 实施顺序（代码落点）

1. **M0 部署准备**：初始化服务器 `43.142.52.28`（SSH 密钥、Docker、Nginx/Caddy、HTTPS），`jjkllll.top` 解析 `www`/`api`/`dl`；建 CloudBase 环境并执行 `migrations/init-collections.mjs`；落 `deploy/nginx.conf.example`、`deploy/docker-compose.yml`。
2. **M1a `server/` 骨架 + 心跳**：`index.ts`、`config.ts`、`db.ts`、`health.ts`、`site.ts`、`releases.ts`、`devices.ts`、`customers.ts`；桌面端把 `analyticsClientId` 复用为 `deviceId` 并上报心跳；官网静态骨架 + B 站视频 + 版本页。
3. **M1b 邮箱注册 + 后台管理页**：`auth.ts`、`devices.ts`（心跳）、`email-code.ts`、`me.ts`、`admin.ts`、`public/admin/`；后台管理页含登录、概览、注册用户管理、会话管理、未注册设备、IP 兜底（先在 `DB_DRIVER=memory` 下跑通，再切 CloudBase）。
4. **M2 模型网关 + 费用**：`gateway.ts`、`billing.ts`、`upstream.ts`、`prices` 集合、`/v1/*`、key 签发、`ledger` 与余额、控制台用量/费用页；首版不启用匿名免费额度。
5. **M3 桌面端整合**：设备码登录接入官网、`extraMetadata` 注入服务地址与更新地址、CI 发布上传到服务器 `dl.jjkllll.top`。
6. **M4 在线支付与运营**：`payments.ts`、`payment.ts`、订单/回调验签/幂等入账；备案通过拿到商户号后接真实支付；自助删号、日汇总、告警。
7. **后续**：`easyoffice.top` 备案通过后切正式域名与静态托管/CDN；free 额度方案再启用 `quota_daily` 与 `/api/devices/register`。
