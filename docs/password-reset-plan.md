# EasyOffice 密码找回（邮件验证码）方案

> 状态：已实施（2026-12-24，版本 0.3.12）。目标：在网页登录页和桌面端「设置 → 账户」的登录界面提供「忘记密码」，通过腾讯云邮件推送（SES）发送验证码，验证后重设密码。

## 1. 现状与约束

- 账号以邮箱为唯一索引（`eo_users` + `eo_users_email_unique_idx`），密码以 scrypt 哈希存 `passwordHash`；已有 `registerWithPassword` / `loginWithPassword`、永不过期的会话（`eo_sessions`），退出/禁用才会失效。
- 现有邮件验证码服务 `server/src/services/email-code.ts`：`eo_login_codes` 集合存 HMAC 派生 id、HMAC 校验码、10 分钟过期、60 秒邮件冷却、IP 限流、最多 5 次尝试；但它是**登录验证码**专用（id/hash 未区分用途），而且受 `EMAIL_LOGIN_ENABLED` 控制。
- 现有 SES 发信 `server/src/services/email-ses.ts`：调腾讯云 `SendEmail`，支持 `Simple` 或 `SES_TEMPLATE_ID` 模板（模板变量只有 `{code}`），默认 `EMAIL_PROVIDER=console`，线上目前未切 SES。
- 前端：官网 `/login/` 有登录/注册 tab；桌面端在「设置 → 账户」内嵌登录/注册表单；目前都没有「忘记密码」入口。

## 2. 用户流程与交互

### 2.1 桌面端「设置 → 账户」

未登录状态、密码输入框下方增加「忘记密码？」链接，点击后在同一账户页内切换到找回流程（不关闭设置弹窗）：

1. 输入邮箱 → 点击「获取验证码」；
2. 提示「如果该邮箱已注册，4 位验证码已发送」；按钮进入 60 秒倒计时，期间不可重复点；
3. 输入 4 位验证码 → 点击「确认」（调用 `/api/auth/password-reset/verify` 校验但不消费验证码）；
4. 校验通过后进入设置新密码界面：输入新密码、确认新密码 → 点击「重置密码」；
4. 成功后：显示「密码已重置」，自动用新密码登录并写入本机会话（或切回登录 tab 并预填邮箱）；同时保留「去网页登录」兜底链接；
5. 失败展示通用错误（验证码无效/过期、尝试过多、稍后再试），不提示邮箱是否存在。

实现上建议通过新增的 `service-auth` IPC（如 `requestPasswordReset(email)`、`confirmPasswordReset(email, code, password)`）调用后端，不把密码/验证码放到网页；也可在桌面端只放「在浏览器中打开找回密码」按钮，推荐前者并同时提供官网页面。

### 2.2 官网 `/login/`

- 登录表单密码框右侧加「忘记密码？」链接，点击切到找回面板（或 `?mode=reset`），流程同上；
- 成功后可展示新会话并显示已登录，或回到登录 tab 预填邮箱；
- 仅在服务端开启找回能力时展示链接（接口或站点元信息里返回开关）；否则提示「密码找回暂未开放」。

## 3. 后端接口设计

新增两个公开接口（不需要登录，不带 `EMAIL_LOGIN_ENABLED` 门槛，另有找回开关）：

### 3.1 `POST /api/auth/password-reset/request`

请求：`{ email }`（复用现有邮箱校验/归一化，trim + lower）。

处理：
1. 校验格式；检查 `EMAIL_PASSWORD_RESET_ENABLED`（或等价配置）开启，否则 403 `password_reset_disabled`。
2. 限流：同一邮箱 60 秒冷却 + 每小时发送上限（建议 5）；同一 IP 每小时上限（建议 10）；沿用现有 `RateLimiter` 风格。
3. 查 `eo_users` 邮箱：
   - 不存在、已禁用、或从未设置密码的账号：**不发送邮件**，但仍返回相同的 200 响应，避免邮箱枚举；
   - 可选策略：允许无 `passwordHash` 的历史账号通过邮件证明后设置密码（等同于找回/首次设密码），本方案建议允许，但需你确认。
4. 生成 6 位随机数字验证码，写入 `eo_login_codes`（用途 `reset`，见第 4 节）；
5. 通过 `EmailSender` 发送「密码找回验证码」邮件；
6. 返回 `{ ok: true, ttlMin: 10 }`；仅非生产且 `EMAIL_PROVIDER=console` 时可附带 `devCode` 便于调试。

### 3.2 `POST /api/auth/password-reset/confirm`

请求：`{ email, code, password, deviceId? }`（密码规则与注册一致：6~128 位，不含空格；`deviceId` 可选 UUID）。

处理：
1. 限流：同 IP 10 分钟 20 次；同邮箱验证失败计数在验证码记录上（最多 5 次，超过删除记录要求重新获取）。
2. 校验 `purpose=reset` 的验证码（过期/不存在/错误 → 通用 `invalid_code`；尝试超限 → `too_many_attempts`）。
3. 查用户并要求存在且 `status=active`；不存在/禁用/无密码记录时统一返回 `invalid_code`（不泄露账号状态）。
4. 使用现有 scrypt `hashPassword` 生成新 `passwordHash` 并更新 `eo_users`；**同时删除该邮箱的所有 reset/login 验证码**，记录可选 `passwordChangedAt`。
5. **撤销该用户全部现有会话**（无论之前是否登录、是否永不过期），防止旧会话在密码泄露/共用设备场景继续有效。
6. 可选：创建新会话并绑定传入的 `deviceId`，返回 `{ token, user: toPublicUser(...) }`（推荐，这样桌面端重置后直接登录）；若不自动登录则只返回 `{ ok: true }` 并让用户回登录页。

建议错误码：

| HTTP | code | 含义 |
| --- | --- | --- |
| 403 | `password_reset_disabled` | 找回功能未开启 |
| 429 | `rate_limited` | 发送/尝试过于频繁 |
| 400 | `invalid_request` | 邮箱或密码格式错误 |
| 400 | `invalid_code` | 验证码错误或已过期 |
| 400 | `too_many_attempts` | 验证码错误次数过多，需要重新获取 |
| 502 | `email_send_failed` | 邮件服务暂时不可用（向用户展示通用提示） |

## 4. 数据存储：复用 `eo_login_codes`，区分用途

不新增表/集合；给 `LoginCodeDoc` 增加可选 `purpose?: 'login' | 'reset'`，并给 id/hash 加入用途前缀，避免登录验证码和找回验证码互相使用：

- 现有登录码：`id = HMAC(pepper, 'login-code:' + email)`、`hash = HMAC(pepper, 'login-code-value:' + email + ':' + code)`（保持原样，兼容已存在记录）；
- 找回码：`id = HMAC(pepper, 'reset-code:' + email)`、`hash = HMAC(pepper, 'reset-code-value:' + email + ':' + code)`，`purpose: 'reset'`；
- 记录字段：`expiresAt`（建议 10 分钟，可配置）、`tries`、`ip`、`createdAt`；重复请求覆盖同用途旧记录；
- 过期/超限记录清理：在请求时覆盖并删除旧记录，验证时沿用现有逻辑；可选加 `expiresAt` 索引清理（现有表已有 `expiresAt` 索引）。
- 不需要修改 CloudBase PostgreSQL 表结构（JSONB 数据），无需迁移。

安全：验证码只存 HMAC，不存明文；比较使用 `safeEqualHex`；`TOKEN_PEPPER` 必须保持高熵且不轮换（否则所有验证码/索引用派生值失效，账号 id 也会变，需谨慎）。

## 5. 邮件发送层改动（SES）

当前 `EmailSender = (to, code, ttlMin) => Promise<void>` 无法区分「登录验证码」与「找回密码验证码」，且 SES 发送内容固定为登录文案、未传 `TriggerType`。建议改为带用途的对象或分别提供方法，例如：

```
type EmailPurpose = 'login-code' | 'password-reset'
type EmailSender = (to: string, message: { code: string; ttlMin: number; purpose: EmailPurpose }) => Promise<void>
```

- 登录验证码：现有 `SES_TEMPLATE_ID`（模板变量 `{code}`），标题「EasyOffice 登录验证码」；
- 密码找回：新增 `SES_PASSWORD_RESET_TEMPLATE_ID`（模板变量 `{code}`），标题「EasyOffice 密码找回验证码」，文案说明「如非本人操作请忽略，重置后旧设备会被登出」；
- **`TriggerType: 1`**：SendEmail 请求加 `TriggerType: 1`（触发类/验证码，腾讯云默认只允许模板发信，Simple 发送在多数账号会报错）；模板必须为「触发类」模板并审核通过；
- 模板缺少时：生产环境应直接判定找回不可用（或发信失败返回 502）；不要在无模板时静默使用 `console` 导致用户收不到邮件；
- 保留 `console` 仅用于开发/测试；生产 `EMAIL_PROVIDER=console` 时密码找回应返回 403/未配置，不应暴露 `devCode`。

## 6. 安全设计

- **防枚举**：`request` 对已注册/未注册/禁用/无密码统一返回 200 同文案；只在服务端日志记录真实发送结果（不记录验证码明文）；
- **频率限制**：按邮箱冷却+小时上限、按 IP 小时上限；同邮箱验证最多 5 次；
- **验证码绑定**：绑定用途 + 邮箱；一次性消费；10 分钟过期；不可用注册/登录验证码替代；
- **密码重置后撤销全部会话**：`removeUserSessions`（现有管理员禁用逻辑已用）清空 `eo_sessions`；同时清除该邮箱登录/找回验证码；
- **不泄露账号状态**：禁用账号、未知邮箱、验证码错误都返回通用错误；
- **传输**：全部走 HTTPS（`api.easyoffice.top` 已配证书），密码在前端不落盘；服务端 scrypt 哈希；
- **管理员账号**：如果找回允许 `ADMIN_EMAILS` 邮箱，会通过邮箱控制权重设用户密码并可通过 `password-login` 获得管理员权限；如希望管理员只能通过管理密码登录，应排除 `ADMIN_EMAILS` 或要求管理后台重置。建议你确认这一策略；
- **审计**：可选给用户增加 `passwordChangedAt` 并在管理员用户详情展示（不展示密码），方便排查。

## 7. 配置项

后端环境变量（`/opt/easyoffice-server/.env` 或 `server/.env`）：

```
# 邮件发送
EMAIL_PROVIDER=ses
EMAIL_PASSWORD_RESET_ENABLED=true
SES_REGION=ap-guangzhou
SES_FROM_EMAIL=no-reply@easyoffice.top
SES_FROM_NAME=EasyOffice
SES_TEMPLATE_ID=<登录验证码模板 ID>
SES_PASSWORD_RESET_TEMPLATE_ID=<找回密码模板 ID>
# 复用现有腾讯云 API 密钥（需具备 SES 发送权限）
TENCENTCLOUD_SECRET_ID=...
TENCENTCLOUD_SECRET_KEY=...
```

- 可选：`EMAIL_LOGIN_ENABLED=true` 才开启邮箱验证码登录；密码找回不受它的限制，由 `EMAIL_PASSWORD_RESET_ENABLED` 单独控制；
- 建议在 `GET /api/site/meta` 或新增 `GET /api/auth/methods` 返回 `passwordResetEnabled`，前端据此显示/隐藏「忘记密码？」入口。

## 8. 腾讯云邮件推送（SES）还需完成的设置

你已在 SES 的「发信域名」里登记 `easyoffice.top`，还需完成：

1. **发信域名 DNS 验证**：在腾讯云 SES 控制台打开 `easyoffice.top` 的验证记录，按控制台给出的主机记录/记录值到 DNSPod 添加：
   - 域名所有权验证 TXT；
   - SPF TXT（腾讯云要求 `include:qcloudmail.com`，如已有其他 SPF 请合并成一个，不要新增互相冲突的 SPF）；
   - DKIM 记录（CNAME 或 TXT，按控制台实际显示）；
   - DMARC TXT（建议 `v=DMARC1; p=none; rua=mailto:...`）；
   - 控制台要求的 MX 记录（仅影响邮件收发解析，**不要改动 easyoffice.top 现有的 A 记录**，网站仍指向 `43.142.52.28`）；
   回 SES 控制台点击「验证」，确认发信域名状态为「验证通过」。DNS 生效可能需要几分钟到几十分钟。
2. **发信地址**：在「发信地址」添加并验证 `no-reply@easyoffice.top`（或自定地址），填写为 `SES_FROM_EMAIL`；发信地址域名应与已验证域名一致。
3. **邮件模板**：在 SES 控制台创建两个触发类模板并提交审核：
   - 登录验证码模板（`SES_TEMPLATE_ID`），正文包含 `{{code}}` 变量；
   - 密码找回模板（`SES_PASSWORD_RESET_TEMPLATE_ID`），正文包含 `{{code}}` 变量并说明非本人操作忽略、重置后旧会话退出；
   - 记录模板 ID；模板未通过审核前发信会失败。
4. **API 密钥与权限**：确认 `TENCENTCLOUD_SECRET_ID/KEY` 对应账号已开通 SES，且密钥有 `ses:SendEmail` 权限（建议用子账号策略只开 SES 发信 + 现有 CloudBase/COS 所需权限；若复用现有密钥，需给该密钥补 SES 权限）。`SES_REGION` 必须与 SES 控制台所在地域一致（代码默认 `ap-guangzhou`）。
5. **额度和测试**：确认账号已完成实名/发信配额解限，先用控制台「发送测试邮件」或 API 给自己的邮箱发一封；检查 SPF/DKIM/DMARC 通过（避免进垃圾箱）。注意触发类模板与发信量逐步提升，频繁大量群发会被限制。
6. **服务端切换**：把 `EMAIL_PROVIDER=ses` 及相关变量写入服务器 `.env`（先用测试值/测试收件人验证），重启 `easyoffice-server`；`console` 模式下不要指望真实收信。

## 9. 代码改动清单（实施时）

后端：

- `server/src/services/email-code.ts`：增加 purpose 版本的 `issuePasswordResetCode` / `verifyPasswordResetCode`（复用限流、HMAC、过期、tries），或给 issue/verify 加 purpose 参数；扩展 `EmailSender` 签名。
- `server/src/services/email-ses.ts`：按 purpose 选择模板/主题/文案，`SendEmail` 加 `TriggerType: 1`；支持两个模板环境变量；保持 console dev 行为。
- `server/src/routes/auth.ts`：新增 `POST /api/auth/password-reset/request` 与 `/confirm` 路由和 schema；检查找回开关；confirm 成功后更新密码、撤销会话、返回新 token/user。
- `server/src/services/auth.ts`：新增 `resetPasswordWithCode`/`setPasswordAndLogin` 服务；复用 `removeUserSessions`（可从 admin.ts 抽公共函数）与 `hashPassword`。
- `server/src/config.ts`：新增 SES 模板/找回开关配置，更新 `.env.example`；`site.ts` 可返回 `passwordResetEnabled`。
- `server/src/types.ts`：`LoginCodeDoc` 加 `purpose`，`UserDoc` 可选加 `passwordChangedAt`。

前端：

- `server/public/login/index.html`、`app.js`、`style.css`：加「忘记密码？」入口与找回面板；通用成功文案；倒计时；成功后自动登录或切回登录。
- 桌面端 `apps/shell/src/shared/service-auth-api.ts` / `home-api.ts` / `preload/index.ts` / `main/service-auth.ts` / `SettingsModal.tsx`：新增找回密码 IPC、账户页「忘记密码？」链接、验证码/新密码表单、倒计时与错误提示；同步更新 `CloudFilesView`（如有登录表单）和官网入口文案。
- 登录帮助/文档：更新「邮箱验证码登录待邮件服务开通后再提供」等过时说明。

## 10. 验收清单

- 官网与桌面端：输入不存在邮箱、禁用邮箱、已注册邮箱，界面上都得到同样的「如已注册，验证码已发送」反馈；
- 有效邮箱收到 SES 验证码邮件，邮件中验证码 10 分钟内有效，60 秒内不能重发，5 次输错后必须重新获取；
- 验证码只能用于密码找回，不能用于登录接口；登录验证码也不能用于找回；
- 重置成功后可立即用新密码登录；旧密码失效；该账号在所有设备上的旧会话立即失效；
- 旧 `eo_login_codes` 登录验证码记录仍可正常使用（方案兼容旧 id/hash）；
- SES 控制台日志可查到触发类邮件发送成功；生产环境未配置 SES 时，找回入口隐藏或接口返回明确未开启提示，不泄露 devCode。

## 11. 需要你确认

1. 桌面端找回采用「设置页内嵌表单」还是「点击跳到官网 `/login/` 找回」？（建议内嵌 + 保留官网链接）
2. 没有设置过密码的历史账号（例如只用验证码/管理员登录创建的账号）是否允许通过找回邮件设置第一个密码？（建议允许）
3. `ADMIN_EMAILS` 管理员账号是否允许走该用户密码找回，还是必须用管理密码登录？
4. 验证码有效期 10 分钟、发送冷却 60 秒、每邮箱每小时 5 次、每 IP 每小时 10 次是否合适？
5. 是否同时开启邮箱验证码登录（`EMAIL_LOGIN_ENABLED=true`），还是只开启密码找回？
