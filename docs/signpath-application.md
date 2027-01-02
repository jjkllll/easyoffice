# SignPath Foundation 申请填写清单

对应页面：https://signpath.org/apply 。以下按页面字段顺序整理，可直接复制。

## 表单字段

| 页面字段 | 是否必填 | 建议填写内容 |
| --- | --- | --- |
| **Project Name** | 必填 | `EasyOffice` |
| **Repository URL** | 必填 | `https://github.com/jjkllll/easyoffice` |
| **Homepage URL** | 必填 | `https://easyoffice.top` |
| **Download URL** | 选填（建议填） | `https://github.com/jjkllll/easyoffice/releases/tag/v0.3.23`，该 Release 说明包含 SignPath 署名；官网 footer 部署后也可填 `https://easyoffice.top/#version` |
| **Privacy Policy URL** | 有用户数据时必填 | `https://github.com/jjkllll/easyoffice/blob/main/PRIVACY.md` |
| **Wikipedia URL** | 选填 | 留空 |
| **Tagline** | 必填 | `The open-source, AI-native desktop office suite with local models and bring-your-own-key AI.` |
| **Category** | 必填 | 选择 `Productivity` |
| **Description** | 必填 | 见下方 Description |
| **Reputation** | 必填 | 见下方 Reputation |
| **Maintainer Type** | 选填 | 选择 `Individual maintainer(s)`；若按社区项目填写可选 `Independent community project (no formal organization)` |
| **Build System** | 必填 | 选择 `GitHub Actions` |
| **First Name** | 必填 | 你的名字/账号名（例如 `jjkllll`） |
| **Last Name** | 必填 | 你的姓/账号后缀（例如 `EasyOffice`；也可填真实姓名） |
| **Email** | 必填 | 你的邮箱，用于 SignPath 账号和审核通知 |
| **Company Name** | 选填 | 个人维护则留空 |
| **Primary Discovery Channel** | 必填 | 按实际选择；如通过 AI 助手了解到 SignPath，可选 `AI / LLM tools` |
| **Please specify the exact source (optional)** | 选填 | 如 `DeepSeek AI assistant`，或其他真实来源 |

### Description（可复制）

```text
EasyOffice is an Apache-2.0 licensed, open-source desktop office suite for Windows, macOS and Linux. It opens, edits and saves real Office formats (.docx, .xlsx, .pptx), PDF, Markdown, HTML and images locally, with an AI assistant integrated into every editor. It is an official GitHub fork of GenOffice and supports local GGUF models as well as user-provided AI providers.
```

### Reputation（可复制）

```text
EasyOffice is a new open-source fork of GenOffice, an active project with more than 16,000 GitHub stars and 2,200 forks (https://github.com/genspark-ai/genoffice). EasyOffice publishes public releases with checksums and build provenance at https://github.com/jjkllll/easyoffice/releases and keeps its source code and CI/build workflows public at https://github.com/jjkllll/easyoffice and https://github.com/jjkllll/easyoffice/actions. The project website and demo are at https://easyoffice.top. We do not have independent press coverage yet.
```

### 页面下拉选项（核对用）

- **Category：** Accessibility / AI Tools / Audio / Developer Tools / Educational / Gaming / Graphics / Productivity / Science / Other
- **Maintainer Type：** Independent community project (no formal organization) / Non-profit foundation or research/educational institution / For-profit company or corporate-backed project / Individual maintainer(s) / Other (please specify)
- **Build System：** GitHub Actions / GitLab CI/CD
- **Primary Discovery Channel：** Organic search / AI / LLM tools / Developer platforms (e.g. GitHub) / Community platforms / Social media / Events / Referral / Direct contact

### 页面底部勾选项

- [x] `I have read and agree to the SignPath Foundation Code of Conduct and I understand that certificates are issued in SignPath Foundation’s name and may be revoked if terms are violated.*` — 必须勾选
- [ ] `I agree to receive other communications from SignPath.` — 选填，可不勾选
- [x] `I agree to allow SignPath to store and process my personal data.*` — 必须勾选

## 相关链接

- Code signing policy：https://github.com/jjkllll/easyoffice/blob/main/CODE_SIGNING.md
- Privacy policy：https://github.com/jjkllll/easyoffice/blob/main/PRIVACY.md
- Security policy：https://github.com/jjkllll/easyoffice/blob/main/SECURITY.md
- Contributing：https://github.com/jjkllll/easyoffice/blob/main/CONTRIBUTING.md
- 最新 Release：https://github.com/jjkllll/easyoffice/releases/tag/v0.3.23
- 待签名产物：`EasyOffice.Setup.0.3.23.exe`（NSIS，Windows x64）

## 关系说明（若审核邮件/补充材料需要）

EasyOffice is an official GitHub fork of GenOffice (https://github.com/genspark-ai/genoffice, Apache-2.0, Copyright 2026 Mainfunc, Inc.). The upstream LICENSE, NOTICE and copyright statements are preserved. Upstream publishes signed Windows builds (DigiCert EV); EasyOffice adds its own branding, BYOK AI, local model management, decision routing and an Image editor. The repository is public, has no paid/enterprise-only edition, and every signing request is manually approved by the maintainer.

## 前提条件（提交前确认）

- GitHub 账号 `jjkllll` 已开启 MFA；SignPath 账号也要开启 MFA。
- 仓库是公开的、Apache-2.0、无付费/企业闭源目录。
- 官网/Release/Code signing policy 页面可见；线上官网 footer 需部署后才会显示 policy 链接，当前可直接用 Release 作为 Download URL。
- 审核通过后在 SignPath 创建 `windows-nsis` artifact configuration，限制 product name `EasyOffice`、版本与构建一致；并配置 GitHub Variables：`SIGNPATH_ORGANIZATION_ID`、`SIGNPATH_PROJECT_SLUG`、`SIGNPATH_SIGNING_POLICY_SLUG`，Secret：`SIGNPATH_API_TOKEN`。
