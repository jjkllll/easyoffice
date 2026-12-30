# EasyOffice 系统更新方案（更新推送 + 强制更新）

> 注：文中 `jjkllll.top` / `dl.jjkllll.top` 临时域名为历史规划记录；当前线上下载与更新 feed 为 `https://easyoffice.top/easyoffice/`，API 为 `https://api.easyoffice.top`，详见 `docs/updates.md`。

> 状态：规划稿（已按确认决策修订），暂不写代码。基于仓库现状（`apps/shell` 已有 electron-updater、`server` 已有 CloudBase PG 与 `eo_settings`、官网/后台为静态页）制定。

## 1. 现状与目标

### 1.1 现状摘要

| 能力 | 现状 |
| --- | --- |
| 自动更新引擎 | `apps/shell/src/main/updater.ts` 已接入 `electron-updater`，支持 stable（`latest.yml`）/ beta（`beta.yml`）双通道、后台定时检查（启动 15s 后首查，之后每 4h）、更新卡片、断点续传与 sha512 校验 |
| 更新源配置 | 打包时由 `EASYOFFICE_UPDATE_URL` 决定是否烘焙 `app-update.yml`；当前 `.github/workflows/release.yml` 传空串，正式包实际未开启自动更新 |
| 强制更新 | **完全没有**：无最低版本阈值、无策略接口；非强制的“稍后”仅内存记住，重启失效 |
| 分发 | Nginx 已规划 `dl.jjkllll.top/easyoffice/`（`/var/www/easyoffice-dl`，`*.yml/json` 不缓存、安装包长缓存），但无上传脚本/CI 步骤 |
| 服务端能力 | `GET /api/site/meta` 仅返回 `version`、`downloadUrl` 等基础信息；无更新策略接口、无发布表 |
| 管理后台 | 只有用户/设备/会话管理，无更新配置入口 |

### 1.2 目标（含已确认决策）

1. **更新推送**：发布新版本后可被客户端按通道拉取；自动检查、静默安装、检查间隔、更新说明、灰度比例可在服务端统一下发默认值，用户仍可在设置内覆盖自己的偏好。
2. **强制更新（兜底能力）**：管理员可按 **通道 + 平台 + 架构** 配置最低可用版本 `minVersion`。**命中强更时不限制、不阻断用户使用应用**：客户端在后台静默下载更新，用户正常关闭应用时自动安装（`autoInstallOnAppQuit`）。强更基本不会命中，仅作为“不得不”时的最后兜底。
3. **最省资源**：不新增数据库表；策略作为单文档存入现有 `eo_settings`；客户端/服务端均做缓存，单接口单文档读取。
4. **安全可回退**：沿用 HTTPS + 安装包 sha512 校验；策略请求失败不误伤；管理员修改有确认与生效范围提示。

## 2. 总体架构

```
发布侧（CI）                             服务端（43.142.52.28）                     桌面端
────────                                 ─────────────────────                      ──────
electron-builder (generic publish)     /api/updates/policy  → eo_settings/update_policy    启动/定时拉取策略
  ├─ latest.yml / beta.yml             /api/updates/publish → 更新 latestVersion/notes    与本地缓存比对 semver/arch
  └─ 安装包 (+blockmap)                 /api/site/meta       → 官网展示版本              ├─ 命中强更 → 后台静默下载，退出时自动安装
          │                             管理后台「更新设置」  → 写 update_policy           └─ 普通更新 → 更新卡片
          ▼                                     │
   dl.jjkllll.top/easyoffice/          CloudBase PostgreSQL (able-mackerel-...)
   （Nginx 静态目录，不经过后端；CI 通过 SSH 上传）
```

职责划分：

- **二进制与校验信息**：仍由 electron-updater 的 `latest.yml` / `beta.yml`（下载域名内）作为唯一来源；策略接口不承载安装包 hash。
- **更新策略（推送开关、强更阈值、说明、灰度）**：由服务端 `eo_settings` 单文档下发，管理后台维护；CI 只更新 `latestVersion/notes/publishedAt`，强更阈值保持人工配置。
- **客户端执行**：主进程拉取策略、做版本 + 平台 + 架构比较，决定“无更新 / 普通更新 / 强制更新”。

## 3. 更新策略模型（Policy）

### 3.1 存储

- 位置：CloudBase PostgreSQL `eo_settings` 集合，文档 `_id = 'update_policy'`（与现有 `admin_password` 同机制）。
- 无新增表、无新增索引；单文档约 2~3 KB。
- 服务端读取加 60 秒内存缓存（`updatedAt` 变化或过期刷新），正常请求不触达数据库；后台写入后立即失效缓存。
- 文件级缓存令牌 `ETag = updatedAt`，客户端带 `If-None-Match` 可得到 304。

### 3.2 字段设计（草案）

```json
{
  "_id": "update_policy",
  "updatedAt": "2026-12-19T00:00:00.000Z",
  "updatedBy": "2631147868@qq.com",

  "push": {
    "enabled": true,
    "defaultChannel": "stable",
    "checkIntervalHours": 4,
    "autoCheckDefault": true,
    "silentInstallDefault": false,
    "channels": {
      "stable": { "enabled": true, "latestVersion": "0.3.8", "notes": "…", "publishedAt": "…", "rolloutPercent": 100 },
      "beta":   { "enabled": false, "latestVersion": "0.3.8-beta.1", "notes": "…", "publishedAt": "…", "rolloutPercent": 100 }
    }
  },

  "force": {
    "enabled": true,
    "channels": {
      "stable": { "minVersion": "0.3.7" },
      "beta":   { "minVersion": "0.3.7" }
    },
    "platforms": {
      "win32":  { "x64": { "minVersion": "0.3.7" }, "arm64": { "minVersion": "0.3.7" } },
      "darwin": { "arm64": { "minVersion": "0.3.7" }, "x64": { "minVersion": "0.3.7" } },
      "linux":  { "x64": { "minVersion": "0.3.7" }, "arm64": { "minVersion": "0.3.7" } }
    },
    "blockedVersions": ["0.3.6"]
  }
}
```

字段说明：

- `push.enabled`：总开关，关闭后客户端不主动检查/提示（用户手动“检查更新”仍可触发，命中强更仍执行兜底逻辑）。
- `push.defaultChannel / checkIntervalHours / autoCheckDefault / silentInstallDefault`：仅作为**首次安装/未设置时的默认值**，用户在 设置→关于 中的选择优先并持久化。
- `latestVersion`：官网展示与客户端“已有更新”的参考（真正产物可用性仍由 feed 的 yml 决定）；管理后台保存时校验 `latestVersion >= 有效 minVersion`。
- `rolloutPercent`：灰度比例，`sha256(deviceId) % 100 < percent` 才推送普通更新；强更默认忽略灰度，避免“需要兜底却未下载”的矛盾。
- `force.enabled`：强制更新总开关（应急总闸）。
- `force.channels[channel].minVersion`：通道级最低版本。
- `force.platforms[platform][arch].minVersion`：平台 + 架构级覆写（`win32/darwin/linux` × `x64/arm64/ia32`），用于某平台专项兜底。
- **有效阈值算法**：取“通道阈值”与“平台+架构覆写阈值”中**更严格（更大）**的一个；未配置平台覆写时即通道阈值。
- `force.blockedVersions`：已知坏版本列表，命中即视为强更（即使高于 minVersion），用于紧急止损。

### 3.3 判定规则（客户端）

按顺序判定，命中即停：

1. `force.enabled === true` 且 `current < effectiveMinVersion(channel, platform, arch)` → **强制更新（兜底模式）**。
2. `current` 在 `blockedVersions` 中 → **强制更新（兜底模式）**。
3. `push.enabled === true` 且（非强制）`current < latestVersion` 且命中灰度/用户未跳过该版本 → **普通更新**。
4. 否则 → 已是最新。

版本比较统一使用 semver；通道隔离：stable 客户端只按 stable 判定，用户主动切换 beta 且 `beta.enabled === true` 才按 beta 判定；`beta.enabled === false` 时不允许切换到 beta。

**强制更新 = 兜底模式，不阻断使用**：后台静默下载 → 下载完成后在应用正常退出时自动安装（不弹阻断窗口、不禁止任何功能、不强制立即重启）。具体行为见 6.3。

## 4. 服务端接口

### 4.1 新增 `GET /api/updates/policy`

- 公开只读接口（无需登录），供桌面端拉取。
- 请求参数（可选，用于下发已解析结果，减少客户端逻辑）：`channel=stable|beta`、`platform=win32|darwin|linux`、`arch=x64|arm64|ia32`、`currentVersion=0.3.7`、`deviceId=<uuid>`（灰度哈希用）。
- 响应示例：

```json
{
  "updatedAt": "2026-12-19T00:00:00.000Z",
  "push": {
    "enabled": true,
    "checkIntervalHours": 4,
    "autoCheckDefault": true,
    "silentInstallDefault": false,
    "latestVersion": "0.3.8",
    "notes": "…",
    "rolloutPercent": 100
  },
  "force": {
    "required": true,
    "minVersion": "0.3.7",
    "reason": "below-min-version",
    "silent": true,
    "installOnQuit": true
  }
}
```

- `force.*` 由服务端按入参（含 `platform`、`arch`）解析得出；客户端仍应在本地再校验一次版本号，不盲信布尔值。
- `force.silent: true`、`installOnQuit: true` 明确兜底模式：后台下载、退出时安装。
- 响应头：`Cache-Control: public, max-age=60`、`ETag: <updatedAt>`。
- 成本：服务端内存缓存 60s，最多 1 次 `eo_settings` 读取/分钟；客户端按检查频率访问，单次响应 < 1.5KB。

### 4.2 扩展 `GET /api/site/meta`

- 增补 `latestVersion`（优先取 policy，缺省回落 `SITE_VERSION`）、`minVersion`（可选，仅展示用）、`releaseNotes`，供官网首页显示更新说明与下载。

### 4.3 管理后台接口

- `GET /api/admin/update-policy`：读取当前策略。
- `PUT /api/admin/update-policy`：整体保存（校验：版本号格式合法、`minVersion <= latestVersion`、平台/架构字段白名单、`blockedVersions` 为版本数组；写 `eo_settings/update_policy`，刷新缓存）。
- `GET /api/admin/update-policy/preview?minVersion=x&channel=stable&platform=win32&arch=x64`：预览受影响客户端数（按 `eo_devices.lastVersion` 单条聚合 SQL；`eo_devices` 已记录 `lastVersion`、`platform`，架构字段待后续心跳补充 `arch`，未上报 `arch` 时按通道+平台估算并提示精度）。

### 4.4 新增发布接口（供 CI 调用）

- `POST /api/updates/publish`，请求头 `X-Release-Token` 与环境变量 `RELEASE_TOKEN` 匹配（未配置时接口禁用，返回 403）。
- 请求体：`{ channel, version, notes?, publishedAt?, rolloutPercent? }`。
- 行为：仅更新 `push.channels[channel]` 的 `latestVersion / notes / publishedAt`（和可选 `rolloutPercent`），记录 `updatedBy = 'ci'`，刷新缓存；**不会**修改 `force` 相关字段，强更阈值始终人工在后台确认。
- 成本：单次 `eo_settings` 写入。

## 5. 管理后台「更新设置」页

在 `server/public/admin` 新增一个 tab（如「更新设置」），分为两块：

### 5.1 更新推送设置

- 推送总开关（`push.enabled`）
- 默认通道（stable / beta），beta 通道启停开关
- 自动检查默认值、静默安装默认值（仅影响未自定义的用户）
- 检查间隔（小时，默认 4）
- 各通道最新版本号、更新说明（多行文本，手工填写）、发布日期、灰度比例
- 发布前检查提示：若 `latestVersion` 对应的 yml/安装包尚未上传到 `dl.jjkllll.top`，给出警告（服务端可 HEAD 检查，非阻塞）

### 5.2 强制更新设置（兜底）

- 强制更新总开关（应急总闸）
- stable / beta 通道最低版本 `minVersion`
- 平台 + 架构覆写网格：Windows（x64 / arm64）、macOS（arm64 / x64）、Linux（x64 / arm64），留空表示不覆写
- 坏版本列表 `blockedVersions`
- 说明文案固定提示：“命中强更不会限制用户使用应用，仅在后台静默下载更新并在应用退出时自动安装”
- 保存前二次确认，展示“预计受影响设备数”（`devices.lastVersion < minVersion`）与生效时间（保存后 ≤60s 生效，客户端最迟下一轮检查/重启生效）
- 回滚方式：关闭强更或调低 `minVersion` 即可，无需改数据库

桌面端 **设置 → 关于** 保留现有：更新通道、自动检查更新、静默安装更新；新增“跳过此版本”（非强制时可用并持久化）。服务端默认值只在本地未设置时生效。

## 6. 桌面端改造方案

### 6.1 策略拉取与缓存（新模块 `update-policy.ts`）

- 服务端地址来源：构建期 `extraMetadata` 注入 `serviceBaseUrl`（如 `https://api.jjkllll.top`），或复用现有打包配置中固定域名；不信任策略里返回的任意下载域名。
- 拉取时机：应用启动完成主窗口后（异步，不阻塞）+ 每隔 `checkIntervalHours` 与自动更新检查同轮执行；手动检查前先刷新策略。
- 请求携带 `channel / platform / arch / currentVersion / deviceId`（`process.platform`、`process.arch`）。
- 超时 3~5 秒；成功写入本地缓存（`userData/update-policy.json`）；失败静默降级。
- **离线降级策略**：
  - 无本地缓存且请求失败 → 按正常启动，不做任何更新动作（fail-open）。
  - 已有本地缓存且缓存判定为强制 → 仍触发后台静默下载安装（防止断网绕过兜底），但不阻断使用。
  - 网络恢复后下一轮检查重新评估。

### 6.2 启动与运行中判定

1. 启动：先读取本地缓存策略，命中强更则直接后台触发静默下载（不弹窗、不延迟主窗口）；否则正常显示主窗口。
2. 策略拉取回来后重新评估：
   - 命中强制 → 触发兜底模式（后台静默下载，退出时安装）；主窗口保持可用。
   - 普通更新 → 遵循现有逻辑（`autoCheck`、`quietCheck`、`silentInstall`）。
3. 定时检查与手动检查复用同一判定函数，避免两套逻辑。

### 6.3 强制更新（兜底）表现

- **不限制使用**：不弹阻断式窗口，不置灰/禁用主界面，不拦截正常退出。
- 后台静默下载：
  - 无需用户确认，直接调用 `downloadUpdate()`（沿用断点续传与 sha512 校验）。
  - `autoDownload=false` 下显式触发；设置 `autoInstallOnAppQuit = true`，下载完成后用户正常关闭应用即自动安装。
  - 不强制立即重启；可在 设置→关于 / 既有更新卡片中展示“更新已下载，关闭应用时将自动安装”及更新说明，允许用户手动“立即重启安装”，也可关闭卡片。
- 下载失败：自动重试；连续失败多次后在设置→关于显示提示与“打开下载页”直链兜底，仍不阻断应用。
- 更新成功后再次启动若版本仍低于阈值（安装未生效）会再次判定为兜底模式。
- 文案：多语言沿用 `tUpd` 体系，补充 `updForcedReady`（更新已下载，退出时自动安装）、`updForcedFailed` 等键。

### 6.4 普通更新的改进

- 跳过版本持久化：`app-settings.json` 新增 `skippedUpdateVersion`；仅跳过该确切版本，出现更高版本或强更时重新提示；手动“检查更新”清除跳过。
- 更新卡片展示 `notes`（优先 policy，其次 `info.releaseNotes`，即后台手工为准、yml 兜底）。
- 兜底下载页 `DOWNLOAD_PAGE_URL` 从占位 `example.com` 改为官网/下载页正式地址。
- `electron-builder.cjs` 中 `EASYOFFICE_UPDATE_URL` 补齐 `normalizeHttpsBaseUrl` 校验。

## 7. 发布与分发流程（接入 CI 自动化）

1. 提升版本号（根与 `apps/shell` 的 `package.json`），构建时设置 `EASYOFFICE_UPDATE_URL`：
   - 当前：`https://dl.jjkllll.top/easyoffice/`；正式后：`https://dl.easyoffice.top/easyoffice/`。
2. 扩展 `.github/workflows/release.yml`：
   - 构建产物后通过 SSH（GitHub Secrets：`DL_SSH_HOST`、`DL_SSH_USER`、`DL_SSH_KEY`）上传到 `/var/www/easyoffice-dl/easyoffice/`：
     - Windows：`latest.yml`（或 beta 对应 `beta.yml`）、`EasyOffice Setup <ver>.exe`（含 `-arm64`）、`.blockmap`
     - macOS：`latest-mac.yml`、dmg、zip
     - Linux：`latest-linux.yml`、AppImage、deb
   - **上传顺序**：先传安装包/blockmap（长缓存），再传 yml（短缓存/不缓存），避免客户端拉到半成品；保留历史安装包便于回滚与手动下载。
   - 上传后校验 yml 中版本号与 sha512 与产物一致。
   - 最后调用 `POST /api/updates/publish`（GitHub Secret：`RELEASE_TOKEN`）更新对应通道的 `latestVersion / notes / publishedAt`；官网 `/api/site/meta` 随之更新。
   - 强更阈值 `force` 不在 CI 中自动修改，需发版后人工在后台确认开启。
3. 客户端最迟在下一轮检查或重启时生效。
4. 回滚：坏版本用更高版本修复并发布；紧急可在后台把坏版本加入 `blockedVersions` 或提高 `minVersion`（客户端会降级为兜底下载最新可用版本）；若仅是公告问题，调低 `minVersion` 或关闭强更。
5. 分阶段平台：CI 先支持 Windows 上传与发布接口，mac/linux 打包与上传随对应 workflow 补齐。

## 8. 兼容性与灰度

- 策略拉取与强更兜底仅对内置本功能的新版本生效（建议进入 `0.3.8+`）。旧版本只能依赖现有 `latest.yml` 自动更新，无法被服务端触发兜底。因此先发一个“带策略能力但暂不启用强更”的版本，待覆盖后再按需启用强制更新。
- 强制更新默认不做灰度（`rolloutPercent` 只作用于普通更新）；如需紧急验证，可先配置高阈值仅命中小部分版本/设备。
- 通道切换：beta 需用户主动切换且服务端 `beta.enabled=true`；现有 `allowDowngrade=false`，beta 切回 stable 不自动降级。

## 9. 安全与防误伤

- 策略与产物均走 HTTPS；客户端仅信任构建期写入的固定 API / feed 基址，下载 URL 只用于展示与打开浏览器，安装包仍由 electron-updater 按 yml + sha512 校验。
- 建议补齐 Windows 代码签名（`win.publisherName`），使安装包签名校验生效。
- 网络异常 fail-open（无缓存不符合强更）；有缓存则保持兜底下载。
- 发布接口用独立 `RELEASE_TOKEN` 鉴权，只能改 latestVersion/notes/publishedAt，不能改强更阈值；后台保存强更配置要求管理员登录 + 二次确认 + 受影响设备数预览；`force.enabled` 作为应急总闸。
- 所有策略变更带 `updatedAt / updatedBy`，必要时可在文档中追加轻量历史（最近 N 条，可选）。

## 10. 实施阶段

| 阶段 | 内容 | 说明 |
| --- | --- | --- |
| 1 | 服务端策略接口 + 存储 + 发布接口 | `eo_settings/update_policy`、`GET /api/updates/policy`（含 platform/arch）、`POST /api/updates/publish`、`/api/site/meta` 扩展 |
| 2 | 管理后台「更新设置」 | 更新推送设置 + 强制更新设置（通道 + 平台 + 架构、二次确认、预览） |
| 3 | 桌面端策略拉取 + 兜底静默更新 + 跳过持久化 | `update-policy.ts`、`updater.ts`、`app-settings.ts`、更新卡片状态、`electron-builder.cjs` 校验 |
| 4 | CI 自动化发布 | 扩展 `release.yml`：上传产物/yml 到 `dl.jjkllll.top`、校验、调用发布接口；配置 Secrets |

## 11. 验收要点

- 服务端：策略读写正常、60s 缓存生效、非法配置被拒绝、发布接口 token 校验生效、受影响设备数预览正确。
- 桌面端：
  - 无策略/断网启动不阻断；
  - 普通更新卡片可稍后、可跳过且重启后仍跳过该版本，更高版本会再提示；
  - 命中强更时主界面完全可用、无阻断弹窗，后台自动下载并在应用正常退出时自动安装；
  - 平台/架构阈值解析正确（通道与平台架构取更严格值）；
  - 连续下载失败有重试与手动下载兜底，仍不阻断；
  - 定时/手动检查与启动判定走同一套逻辑。
- 线上：`GET /api/updates/policy` 返回 < 1.5KB 且缓存命中不查库；CI 发布一次后官网与客户端可拉到新版本；管理后台修改 ≤60s 生效。

## 12. 已确认决策

1. **强更强度**：不限制使用应用；后台下载更新，项目关闭后自动安装；基本不命中，仅作最后兜底。
2. **阈值粒度**：通道 + 平台 + 架构（`win32/darwin/linux` × `x64/arm64/ia32`）；有效阈值取通道阈值与平台架构覆写的更严格者。
3. **更新说明**：后台手工填写为准，yml 的 `releaseNotes` 兜底。
4. **发布自动化**：立即接入 CI，`release.yml` 上传产物并调用发布接口更新 `latestVersion/notes/publishedAt`；强更阈值仍人工配置。
5. **宽限期/软强更**：首版不做，直接按阈值触发兜底下载。
