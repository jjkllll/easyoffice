# EasyOffice

**EasyOffice is an open-source, AI-native desktop office suite** for Windows, macOS and Linux: Docs, Sheets, Slides, PDF, Markdown, HTML and an Image editor in one tabbed app, with a reviewable AI agent next to every document. It opens and saves real Office formats (`.docx`, `.xlsx`, `.pptx`), edits PDFs and images locally, and keeps your files on your machine.

EasyOffice is a **fork of [GenOffice](https://github.com/genspark-ai/genoffice)** (Apache-2.0, Copyright 2026 Mainfunc, Inc.), rebranded, repackaged and extended. It is not affiliated with or endorsed by Mainfunc, Inc. or Genspark.

English | [简体中文](README.zh-CN.md)

## Inherited from GenOffice

EasyOffice starts from the GenOffice codebase and keeps its core architecture — Electron, React, TypeScript, a pure-TypeScript engine layer and a Rust `.xlsx` sidecar — along with:

- **Native, byte-preserving Office editing.** Docs (`.docx`, ODT imports, legacy `.doc`/`.dot`), Sheets (`.xlsx`, ODS imports, legacy `.xls`) and Slides (`.pptx`, ODP imports, legacy `.ppt`) rewrite only what you edited; untouched parts of the package survive byte-for-byte. Legacy Hancom `.hwp`/`.hwpx` files open as converted copies.
- **PDF, Markdown and HTML.** In-place PDF text editing, on-device PDF → Word/Excel/PowerPoint conversion, Markdown and HTML editors with export to Word.
- **An AI agent in every editor.** Tool-calling agents that read the open file, make the edit through the same command pipeline as the UI, and show what changed; tracked changes, snapshots and one-click rollback.
- **Local search and Ask AI.** On-device SQLite full-text index (CJK-aware) over folders, optional TypeSafe Jev reranking, and source-citing answers across starred files.
- **Skills, CLI and MCP.** `SKILL.md` skills, a headless `easyoffice` command line and a Model Context Protocol server that expose the document engines to coding agents.
- **Themes, i18n and security posture.** Light/dark/system themes driven by semantic tokens, many UI languages, and the Electron sandbox/IPC validation documented in [SECURITY.md](SECURITY.md).

## What EasyOffice changed and added

### 1. Rebranding and distribution

- Package scope `@easyoffice/*`, product name **EasyOffice**, app id `com.easyoffice.app`, CLI and protocol name `easyoffice`, and `EASYOFFICE_*` environment variables.
- EasyOffice icons, installer assets, app wordmark and UI wording.
- Repo checks, legal/notice files and release packaging (`docs/build.md`, `docs/updates.md`, `docs/signing.md`, `docs/legal.md`).

### 2. Bring-your-own-key AI

- The hosted Genspark AI provider, its model proxy and the bundled `gsk` client were removed from the shipping product.
- AI is **BYOK only**: configure Claude, OpenAI, Gemini, DeepSeek, other commercial providers or any OpenAI-compatible endpoint in **Settings → AI**; web search has a keyless default (Parallel Search MCP).
- Sign-in UI is retained only for an operator-provided identity backend set by `EASYOFFICE_AUTH_BASE_URL`.
- Auto-update is compiled in but **off** until a build is given `EASYOFFICE_UPDATE_URL`; see [docs/updates.md](docs/updates.md).

### 3. Local model management and decision routing (new)

- **GGUF models locally:** browse a model catalog, download from Hugging Face / ModelScope / a custom mirror with resume and cancel, or import an existing `.gguf` file; start, stop, test, inspect logs and configure startup arguments.
- **Hardware-aware runtime:** detects GPU/CPU and memory, falls back to CPU when VRAM is insufficient, refuses starts that exceed the memory budget, and **fits the context window to the machine** for both GPU and CPU runs.
- **Separate chat and decision model slots:** a local chat model serves the editors and home AI; a local **decision model** speaks the System One protocol for structured skill/tool routing, with automatic fallback to the main model when unavailable.
- **Skill routing and prompt budgeting:** local decision routing chooses skills/operations, and capability packs keep prompts within small local context windows.
- **One local decision path across editors:** every editor uses the same local routing contract — simple plain-text requests pre-route locally, the main model can call `decide` explicitly, shadow mode only records, and 1 s timeouts share a 60 s cooldown with main-process cancellation of the in-flight request. Decision candidates stay lightweight and each editor's system prompt stays at or below 3,000 characters including the language suffix.
- **Endpoint sync:** a started local model registers its endpoint in AI settings so every editor and the home AI can use it without manual configuration; auto-start survives app restarts.
- **Local image cutout runtime:** background removal runs locally with ONNX Runtime (MODNet by default, optional BiRefNet) through a CPU worker for low-memory machines.

### 4. New Image editor (new app)

- Canvas editing: zoom, crop, rotate, resize, new canvas with px/mm/cm/in and DPI, adjustments and filter presets, EXIF panel.
- Layers and masks: layer tree with groups, visibility/lock, add/duplicate/merge/reorder, layer masks with paint reveal/hide, flatten, undoable stack.
- Marking and annotation: brush, highlighter, eraser, mosaic, shapes, draggable text, vector stickers, signature pad, colour-swatch cutout and AI background removal.
- Batch conversion (compress/convert/resize), full-size export to PNG/JPEG/WebP/PDF (single-page PDF fitted to the image at 96 DPI), an AI panel with editor tools, and agent tools for layers, canvas and ribbon commands.

### 5. Editor, AI and workflow improvements

- Unified `run_command` / `list_commands`, `find_replace`, `print_document` and `save_as` coverage across Docs, Sheets, Slides, PDF, HTML, Markdown and Image, with a repo coverage gate.
- **Image documents → editable Word (local OCR):** drag or paste an image into the Docs AI panel; `image_to_document` turns it into a `.docx` using the bundled platform OCR helper and `pdf2docx` — no extra OCR model, no cloud upload. It can open a new tab or insert straight into the current document. Photos, charts and signatures stay behind the editable text as a page underlay, `crop_image` cuts a specific region, and `insert_image` / `insert_picture` accept image attachments by index. A recommended `image-to-document` skill ships with the app. `create_document` can also append attachment images and native charts after its initial content; detailed Docs rules load on demand from capability guides.
- Docs: coordinate-addressed table formulas (`tableFormula`), cross-table bookmark formulas, additional import formats, macro skill decision/parameters, autosave and print entry points.
- Slides: structured-LLM decision routing, workflow guides, style presets, deck generation and evaluation tests.
- Reliability: crash recovery for Markdown and HTML, session restore that re-activates the front tab, unsaved-new-document recovery, image close-guard and recovery copies.
- Polish: File tab in every ribbon, visible Print controls, Image operations aligned with the other editors, shared theme tokens and i18n updates.

## Applications

| App | What it does |
| --- | --- |
| **Docs** | Word documents (`.docx`, ODT and legacy imports), layout, styles, tables, mail merge, tracked changes, AI panel. |
| **Sheets** | Excel workbooks (`.xlsx`, ODS and legacy imports) with live formulas, charts, pivots, conditional formatting and AI panel. |
| **Slides** | PowerPoint decks (`.pptx`, ODP and legacy imports), canvas editing, generation from prompts and AI panel. |
| **PDF** | In-place text editing, annotations, on-device conversion to Word/Excel/PowerPoint, print/export. |
| **Markdown** | Block editor over plain `.md` with preview, export and Ask AI. |
| **HTML** | Live page/UI editor and builder with preview, restyle and export to Word. |
| **Image** | Layer-based image editor with adjustments, marking, cutout, batch conversion and AI tools. |
| **Shell** | Tabbed window, home screen, search, Ask AI, settings, local model panes and integrations. |
| **CLI / MCP** | Headless `easyoffice` command line, agent skill and stdio/HTTP MCP server. |

## Build from source

Requirements:

- Node.js **22.12+** and npm **10+**
- Rust stable (`cargo`) on `PATH` for the Sheets native `.xlsx` sidecar
- Platform build tools for Electron packaging

```bash
npm ci                 # install dependencies (also downloads Electron)
npm run dev            # run the editors and shell against Vite dev servers
npm run build:all      # production build of all apps, the CLI and the shell
npm run shell          # build everything and launch Electron
npm test               # unit tests across all workspaces
npm run typecheck      # TypeScript check across all workspaces
npm run lint           # ESLint
```

Optional packaging (regenerates third-party notices first):

```bash
npm run notices        # write THIRD-PARTY-NOTICES.txt for the bundled dependencies
npm run dist:win       # Windows installer
npm run dist:mac       # macOS dmg (also builds universal native sidecars)
npm run dist:linux     # Linux AppImage, deb and rpm
```

Useful environment variables:

- `EASYOFFICE_UPDATE_URL` — HTTPS base URL baked into a packaged build to enable auto-update; unset means update checks are off.
- `EASYOFFICE_AUTH_BASE_URL` — identity backend used by the retained sign-in UI.
- `EASYOFFICE_USER_DATA`, `EASYOFFICE_LANG`, `EASYOFFICE_DEVTOOLS` — optional user-data directory, UI language and DevTools override.

See [docs/build.md](docs/build.md) for platform notes and [CONTRIBUTING.md](CONTRIBUTING.md) for the checks every change must pass.

## Open source

- **Code signing policy:** free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Authors, reviewers and approvers: [@jjkllll](https://github.com/jjkllll). Every signing request is manually approved. See [CODE_SIGNING.md](CODE_SIGNING.md) and [PRIVACY.md](PRIVACY.md).
- **License:** [Apache License 2.0](LICENSE). Upstream GenOffice code remains Apache-2.0, Copyright 2026 Mainfunc, Inc.; EasyOffice modifications are Copyright 2026 jjkllll. See [NOTICE](NOTICE).
- **Open-source content and attribution:** [docs/open-source-and-attribution.md](docs/open-source-and-attribution.md) (中文) lists provenance, third-party components, embedded assets and risk controls.
- **Third-party components:** bundled dependencies are listed in the generated `THIRD-PARTY-NOTICES.txt`; fonts, Unicode data and WordNet notices are covered by `LICENSE-UNICODE.txt` and `LICENSE-WORDNET.txt` and by the files under `docs/` and the app asset folders. The license allowlist is checked in CI.
- **Trademarks:** GenOffice and Genspark names and logos belong to Mainfunc, Inc. EasyOffice uses its own branding and does not grant rights to upstream marks.
- **Contributions:** [CONTRIBUTING.md](CONTRIBUTING.md) explains the development setup, checks and conventions; [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies to all community spaces.
- **Security:** report vulnerabilities privately through GitHub's private vulnerability reporting on this repository; see [SECURITY.md](SECURITY.md).
- **Privacy:** EasyOffice keeps documents on your machine; see [PRIVACY.md](PRIVACY.md).
- **No release downloads are required to use it:** build from this repository, or publish your own signed/unsigned artifacts with the workflows in `.github/workflows/`.
