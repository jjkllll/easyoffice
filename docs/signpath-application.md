# SignPath Foundation application notes

Copy-paste answers for the application at https://signpath.org/apply. Keep this file in sync with the repository before submitting.

## Project

- **Project name:** EasyOffice
- **Repository:** https://github.com/jjkllll/easyoffice
- **License:** Apache License 2.0 (OSI-approved), with upstream copyright Copyright 2026 Mainfunc, Inc. and modification copyright Copyright 2026 jjkllll; see LICENSE and NOTICE.
- **Maintainer / GitHub account:** jjkllll (https://github.com/jjkllll)
- **Project type:** Open-source desktop office suite for Windows, macOS and Linux (Docs, Sheets, Slides, PDF, Markdown, HTML, Image) with a bring-your-own-key AI assistant and local GGUF model support.
- **Relationship to upstream:** EasyOffice is a fork of GenOffice (https://github.com/genspark-ai/genoffice, Apache-2.0). The GitHub repository is an official GitHub fork of genspark-ai/genoffice. The upstream LICENSE, NOTICE and copyright statements are preserved; EasyOffice adds branding, BYOK AI, local model management, a decision-routing layer and an Image editor. See README.md for the full list.

## Artifact to sign

- **Platform:** Windows
- **Artifact:** NSIS installer `EasyOffice.Setup.0.3.23.exe` (release asset name; built by electron-builder from `apps/shell`, productName `EasyOffice`, version 0.3.23).
- **Artifact configuration slug (to create in SignPath):** `windows-nsis`
- **Signing policy slug (recommended):** `release-signing`
- **Build workflow:** `.github/workflows/release.yml` on tag push `v*`; builds from the tagged commit, computes SHA256SUMS, attests build provenance, submits the unsigned installer to SignPath and publishes the signed installer to the GitHub Release after approval.
- **Release used for onboarding:** https://github.com/jjkllll/easyoffice/releases/tag/v0.3.23

## Policy links

- **Code signing policy:** https://github.com/jjkllll/easyoffice/blob/main/CODE_SIGNING.md
- **Privacy policy:** https://github.com/jjkllll/easyoffice/blob/main/PRIVACY.md
- **Security policy:** https://github.com/jjkllll/easyoffice/blob/main/SECURITY.md
- **Contributing:** https://github.com/jjkllll/easyoffice/blob/main/CONTRIBUTING.md

## Team roles

- **Authors / committers:** jjkllll
- **Reviewers:** jjkllll (all non-committer changes are reviewed by a team member before merging)
- **Approvers:** jjkllll (every signing request requires manual approval)

All team members use multi-factor authentication on GitHub and SignPath.

## Suggested short description for the application form

EasyOffice is an Apache-2.0 open-source, AI-native desktop office suite and an official GitHub fork of GenOffice (genspark-ai/genoffice). It opens and edits real .docx/.xlsx/.pptx files, PDFs, Markdown, HTML and images locally. We request a free SignPath Foundation certificate to sign our Windows NSIS installer so users no longer see unknown-publisher warnings. The installer is built in public GitHub Actions from tagged commits, and every signing request is manually approved by the maintainer.

## After approval: GitHub repository settings

Add under Settings -> Secrets and variables -> Actions:

- Variables: `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`
- Secret: `SIGNPATH_API_TOKEN`

In SignPath create the artifact configuration `windows-nsis` for a single `.exe` installer, with metadata restrictions: product name `EasyOffice` and the release product version matching the build.
