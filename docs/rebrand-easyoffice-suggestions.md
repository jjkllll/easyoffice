# 将 Genspark / GenOffice 信息替换为 EasyOffice 的建议

> 本文是迁移建议，不包含代码改动。目标：把仍以 Genspark / GenOffice 作为产品身份或指向其域名/服务的内容，统一改为 EasyOffice 或删除；同时保留法律要求的开源归属声明。

## 1. 总原则

1. **合规声明不能删**：GenOffice 是 Apache-2.0 上游，NOTICE、README、LICENSE、版权/商标声明、软著材料中的 GenOffice/Mainfunc 归属必须保留。除此之外的用户可见文案尽量改为 EasyOffice。
2. **不把 Genspark 专属能力伪装成 EasyOffice**：如果功能依赖 Genspark 托管账号/积分/云工具/gsk，且 EasyOffice 已有自己的账号或 BYOK，正确做法是删入口、改错误文案或接自有服务，而不是仅做字符串替换。
3. **按风险从外到内**：优先改用户能看到的 UI/错误/链接，其次是 provider/同步等代码依赖，最后清理内部 key、注释、CSS 类名和测试。
4. **不要一次全局替换**：strings.ts 里有大量 key 名含 Genspark（如 `loginGenspark`），只改 value 不改 key 影响最小；CSS/组件/API 名可在模块下线时顺手改。

## 2. 替换映射建议

| 场景 | 当前示例 | 建议替换 |
| --- | --- | --- |
| 产品/登录身份 | `Genspark`、`登录 Genspark`、`Sign in to Genspark` | `EasyOffice`、`登录 EasyOffice 账号` / `使用 EasyOffice 账号登录` |
| 账号状态 | `已登录 Genspark`、`Genspark account` | `已登录 EasyOffice` / 自有 service-auth 状态；旧账号机制可移除 |
| 积分与充值 | `EasyOffice 积分已用完，请前往 genspark.ai/pricing 充值` | 当前 EasyOffice 账号没有积分体系：删除该提示或改为通用“额度不足/请检查模型或账号配置”，**不要保留 genspark.ai 链接** |
| 托管 AI provider | provider id `genspark`、`GENSPARK_LLM_BASE_URLS`、`https://www.genspark.ai/api/...` | 下线/隐藏该 provider；读取旧设置时兼容 `genspark` 并提示改用 BYOK；只保留用户自己的 OpenAI 兼容/商业 API 配置 |
| 云端能力/项目 | `Genspark cloud tools`、`Cloud (Genspark web) projects`、Genspark 项目同步 | 若无对应功能：删除入口、IPC、同步逻辑与文案；若要保留云功能：改接自有云文件/COS 接口 |
| CLI/搜索包装 | `@genspark/cli`、`gsk`、`packages/ai-search/src/gsk.ts` | `@genspark/cli` 已不在依赖和 lock 文件里，相关包装/探测是死代码，建议删除或替换为自有搜索配置 |
| 外部链接 | `https://www.genspark.ai/credit-usage`、`genspark.ai/pricing` | 改为 `https://easyoffice.top/...` 的实际页面；没有对应页面就删除按钮/链接，不要留死链 |
| 错误提示 | `Genspark account is not logged in...`、`Genspark cloud tools are turned off...` | `请先登录 EasyOffice 账号` / `请先在 设置→AI 配置模型或关闭云端工具` |
| 图标/品牌标记 | `GensparkMark` 组件、`.genspark-badge` CSS 类 | 改成 `EasyOfficeMark` / `.easyoffice-badge`，并同步测试与样式 |

## 3. 分优先级清单

### P0：用户可见、最容易暴露品牌残留

- `apps/shell/src/renderer/src/strings.ts`：117 行含 Genspark；其中多语言 `aiCreditsExhausted` 等仍带 `genspark.ai/pricing`，报错 `confirmSignOutTitle`、搜索/生图说明等也有 Genspark 字样。只替换 value，key 先保留。
- `apps/pdf/src/renderer/i18n/strings.ts`、`apps/markdown/src/renderer/i18n/strings.ts`：各 23 行，主要是 23 种语言的 `aiCreditsExhausted` 仍指向 `genspark.ai/pricing`，建议直接下线积分文案或改写为 EasyOffice 通用提示。
- `apps/docs/src/main/docs-main.ts`：本地化登录错误提示当前写“未登录 Genspark，点击登录 Genspark…”，改为 `登录 EasyOffice 账号` / 自有账号逻辑。
- `packages/ai-search/src/media-tools.ts`：AI 工具返回给模型的错误文案包含 Genspark 登录/cloud tools，用户会在 AI 对话中看到；改成 EasyOffice 账号或 BYOK 提示。
- `apps/shell/src/renderer/src/SettingsModal.tsx`、`apps/shell/src/renderer/src/Home.tsx`：确认是否仍有 Genspark 登录/积分/云项目入口残留；设置→账户已换成自有账号，旧入口应删除或改为 EasyOffice 登录。
- `apps/shell/src/main/index.ts`：`CREDIT_USAGE_URL = https://www.genspark.ai/credit-usage` 与对 genspark.ai 的代理探测 URL；改为 EasyOffice 实际页面或移除。

### P1：代码依赖清理（功能层面）

- `packages/ai-provider/src/providers.ts`、`types.ts`、`registry.ts`、`protocols/*`：Genspark 托管 LLM provider、`GENSPARK_LLM_BASE_URLS` 与协议分支。建议下线该 provider，并做旧设置兼容（旧保存的 `genspark` 自动回退到 BYOK 或禁用状态），删除对应测试；不要留下指向 `www.genspark.ai` 的请求入口。
- `packages/ai-search/src/gsk.ts`、`media-tools.ts`：Genspark CLI 探测/调用包装。`@genspark/cli` 已不在 package.json / package-lock 中，如确认没有外部注入 `gsk`，这些分支可删除，搜索走配置的 Serper/Tavily/Parallel 等官方来源。
- `apps/docs/src/main/docs-main.ts`、`apps/shell/src/shared/home-api.ts`、`apps/shell/src/main/index.ts`、`apps/shell/src/renderer/src/Home.tsx`：Genspark login、Cloud Projects 同步、账号 IPC、云项目视图。确认无业务需求后删除；若保留“云文件/项目”，接到自有 `service-auth` + COS 云文件接口。
- 上述模块删除后，清理遗留的 gsk/登录/积分测试（如 `packages/ai-search/tests/*`、`apps/docs/tests/*`）与不需要的临时 IPC。

### P2：内部标识、注释与工具（低风险）

- 内部 i18n key：`loginGenspark`、`loggedInGenspark`、`setAiGensparkHint` 等。可等对应模块稳定后再批量改名（注意同步 23 种语言与测试）；只改 value 更稳。
- CSS/组件：`apps/slides|sheets|docs/src/renderer/styles.css` 的 `.genspark-badge`、组件 `GensparkMark`、注释中的 “Genspark brand/style” 等；改样式/组件时同步测试。
- `tools/brand/rebrand-strings.mjs`、`replace-labels.mjs`、`replace-mark.mjs`、`restore-keys.mjs`：历史一次性重构脚本，保留会在 grep 中不断出现 Genspark；建议归档到 `archive/` 或删除（本次已删除无引用的 `rebuild-shell-strings.mjs`）。
- `tools/gen-help-screenshots.ts` 注释、`tools/gen-third-party-notices.mjs` 中 `@genspark/cli` 声明：确认发布包不再包含该依赖后移除对应声明/注释；若仍打包则按许可证保留声明。
- 测试里的 Genspark 字样（如 `ops.test.ts` 中 Genspark 文本夹具、登录 URL allowlist 测试）随对应功能下线一并删除，不要只做字符串替换。

## 4. GenOffice 当前处理建议（本次检查结果）

- **已处理**：官网主页 footer 中的 GenOffice 文案已改为“开源（Apache-2.0）本地优先 AI 办公套件”并部署；无引用的 `tools/brand/rebuild-shell-strings.mjs` 和旧构建目录 `apps/shell/release-next` 已删除。
- **必须保留（法律归属）**：`NOTICE`、`README.md` / `README.zh-CN.md`、`CONTRIBUTING.md`、`docs/legal.md`、`docs/open-source-and-attribution.md`、`docs/signpath-application.md`、`ruanzhu/` 材料与 `ruanzhu/许可证与声明/NOTICE`。这些是 Apache-2.0 衍生作品的声明和软著/商标隔离所需，不应改成 EasyOffice 或删除。
- **内部技术标识（不建议简单替换）**：
  - `packages/docx-engine/src/parse-props.ts` 的 `LINK_MARK_INSTR_RE` 与 `link-fields.ts` 的 `GENOFFICE.LINKBEGIN/END`：运行时内存字段标记，注释说明不会写入文件；若要改名，应同时修改读写两端并回归 docx 往返测试。
  - `packages/docx-engine/src/lazy-media.ts` 的 `GENOFFICE-LAZY-MEDIA`：图片懒加载占位符，传给渲染进程的临时数据；改名需确认旧缓存/占位兼容并重跑 `lazy-media`、`zip-splice*` 测试。
  - `packages/cli/tests/*`、`packages/docx-engine/tests/link-fields.test.ts` 中的 `GENOFFICE` 只是测试替换样例/断言文本，随引擎清理一起处理即可。
- 若要求“源码中彻底 0 个 GENOFFICE（除法律文件）”：建议单独一轮改内部标记为 `EASYOFFICE` 并保留旧标记读取兼容，然后重新构建 docs/shell、上传新安装包；不要裸替换字符串后直接发版。

## 5. 推荐实施顺序

1. **提交 1（文案层）**：P0 的 23 语言字符串/错误提示/链接清理；跑 `check:help-langs`、相关 UI 测试与 `strings.ts` 类型检查。
2. **提交 2（功能层）**：下线 Genspark provider、积分、cloud projects、gsk 包装及 IPC；保留旧设置兼容迁移测试；删除不再需要的测试与第三方声明条目。
3. **提交 3（内部清洁）**：i18n key、CSS 类、组件名、注释、tools 历史脚本、测试夹具；`git grep -i genspark` 应收敛到法律/归属文档。
4. **提交 4（GenOffice 内部标记，可选）**：引擎内 GENOFFICE 标记改为 EASYOFFICE + 兼容读取；重跑 `@easyoffice/docx-engine` 测试与 fixture 回放。
5. 重新执行 `build:all` 与 shell 打包；建议下一版把版本号从 0.3.10 升到 0.3.11（文案/代码变更，也方便更新策略识别）；上传新安装包并在服务器发布策略。

## 6. 验收标准

- 正常界面/错误弹窗/帮助页中不再出现 `Genspark` 或 `genspark.ai`（法律/商标声明页除外）。
- 设置中不再展示 Genspark 托管 AI/积分/云项目入口；旧设置文件里的 `genspark` 不会造成崩溃，能被兼容忽略或提示重新配置。
- 模型/图片/搜索只使用 EasyOffice 自有账号或用户 BYOK 配置；不再向 `www.genspark.ai`、`api.genspark.ai` 发请求。
- `git grep -i genspark` 只剩 README/legal/trademark 等归属声明（及可能的历史测试文档）；`genoffice` 只剩法律归属、内部引擎兼容标记（如未改名）。
- 安装包可启动、自动更新指向 `https://easyoffice.top/easyoffice/`，服务地址指向 `https://api.easyoffice.top`。
