<h1 align="center"><a href="https://easyoffice.top">EasyOffice</a></h1>

<h1 align="center"><a href="https://easyoffice.top"><strong>Homepage · https://easyoffice.top</strong></a></h1>

<p align="center">
  <a href="https://github.com/jjkllll/easyoffice"><img src="https://img.shields.io/badge/GitHub-jjkllll%2Feasyoffice-181717?style=for-the-badge&logo=github" alt="GitHub repository"></a>
  <a href="https://github.com/jjkllll/easyoffice/releases/latest"><img src="https://img.shields.io/github/v/release/jjkllll/easyoffice?style=for-the-badge&label=Latest%20Release" alt="Latest GitHub release"></a>
</p>

**EasyOffice is an open-source, AI-native desktop office suite built to reduce the cost of using AI in office software as much as possible.** Designed for convenience and ease of use, it brings Docs, Sheets, Slides, PDF, Markdown, HTML and Image editing into one app, so individuals and teams can do everyday work with less setup, lower cost and a simpler, more intuitive experience.

Available on Windows, macOS and Linux, it opens and saves real Office formats (`.docx`, `.xlsx`, `.pptx`), edits PDFs and images locally, and keeps your files on your machine.

EasyOffice is a **fork of [GenOffice](https://github.com/genspark-ai/genoffice)** (Apache-2.0, Copyright 2026 Mainfunc, Inc.), rebranded, repackaged and extended. It is not affiliated with or endorsed by Mainfunc, Inc. or Genspark.

English | [简体中文](README.zh-CN.md) | [Homepage](https://easyoffice.top) | [GitHub repository](https://github.com/jjkllll/easyoffice) | [Latest release](https://github.com/jjkllll/easyoffice/releases/latest) | [★ Star the project](https://github.com/jjkllll/easyoffice)

## Highlights

- **Local models, integrated end to end.** EasyOffice detects the machine's CPU, RAM, GPU/VRAM and free model-disk space, recommends a runnable model with reasons and alternatives, downloads or imports GGUF weights (resumable, sha256-verified), fits the context window to the available memory, manages a pinned llama.cpp runtime, and automatically registers the local endpoint in AI settings. A separate local decision-model slot provides lightweight routing, and local-first is the default provider priority.
- **Free Token catalog.** The **免费 Token** page in the Home sidebar aggregates third-party official free-tier model APIs (for example SiliconFlow, Zhipu, ModelScope, Google AI Studio and Groq; the catalog is updated from the service), with official claim links, step-by-step instructions, free-tier descriptions and model lists. Users claim a key on the provider's official site and paste it locally; keys stay on the device with owner-only permissions (encrypted through the OS keystore when Electron safeStorage is available) and are never uploaded. Connected providers are exposed through a unified **Free model (auto)** endpoint that tries candidates in order and fails over automatically on rate limiting, authentication, server or network errors.
- **A prompt and agent loop designed around the local LLM context window (a core advantage).** The loop is budget-first rather than prompt-stuffed: a compact always-on system core (≤ 3,000 characters including runtime preamble and language suffix), detailed capability guides loaded only when needed, tools gated by capability, document context kept separate from instructions, and an optional local System One decision pre-route. Each turn therefore carries only what the task actually needs — lowering token usage and cloud API cost, keeping small 8k–32k local models reliable, and leaving more of the context window for real document content.
## Inherited from GenOffice

EasyOffice starts from the GenOffice codebase and keeps its core architecture — Electron, React, TypeScript, a pure-TypeScript engine layer and a Rust `.xlsx` sidecar — along with:

- **Native, byte-preserving Office editing.** Docs (`.docx`, ODT imports, legacy `.doc`/`.dot`), Sheets (`.xlsx`, ODS imports, legacy `.xls`) and Slides (`.pptx`, ODP imports, legacy `.ppt`) rewrite only what you edited; untouched parts of the package survive byte-for-byte. Legacy Hancom `.hwp`/`.hwpx` files open as converted copies.
- **PDF, Markdown and HTML.** In-place PDF text editing, on-device PDF → Word/Excel/PowerPoint conversion, Markdown and HTML editors with export to Word.
- **An AI agent in every editor.** Tool-calling agents that read the open file, make the edit through the same command pipeline as the UI, and show what changed; tracked changes, snapshots and one-click rollback.
- **Local search.** On-device SQLite full-text index (CJK-aware) over folders and optional TypeSafe Jev reranking.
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
- **Local image cutout runtime:** background removal runs locally with ONNX Runtime and a portable U2Net model (about 4.4 MB, downloaded on demand and sha256-verified) through a CPU worker for low-memory machines.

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

### 6. Local private knowledge base and LAN sharing (new)

- **Explicit sources with auto-collection:** the knowledge base no longer uses starred files as its corpus. Add folder or file sources on the **Knowledge base** page in the home sidebar; folder sources recursively auto-collect files by default, ignore temp/lock/system files and sync incrementally at startup. Text extraction runs in a dedicated worker_threads with heap limits, timeouts and idle recycling, so it never blocks the main process.
- **Embedding semantic search:** ships a built-in local embedding model, `qwen3-embedding-0.6b-q8` (Qwen3-Embedding 0.6B Q8_0, 1024 dims, 32k context, sha256-verified), reusing the bundled llama.cpp runtime; an OpenAI-compatible `/v1/embeddings` endpoint is also supported. Documents are chunked at 600–1000 characters with ~120 character overlap; vector top-K and FTS5 keyword top-K are fused with RRF, falling back to keyword-only search when embeddings are not ready or the model profile differs.
- **Dedupe and automatic near-duplicate merge:** files with identical bytes or canonical text keep one logical document with multiple location aliases (renames and copies are neither re-parsed nor re-embedded). Revised documents above the calibrated similarity thresholds are merged automatically into one document: the newest version becomes the canonical body while older versions remain location aliases; thresholds are configurable on the management page.
- **Ask AI and citations:** knowledge-base tools `search_knowledge_base` (with `auto / local / lan` scope) and `read_knowledge_file` (paged reads by the path returned from search); each turn injects a compact corpus summary instead of a full file list, and the citation whitelist only accepts `cite` links actually returned by search/read. Both Home Ask AI and the Docs AI panel use this contract.
- **Management page:** the new **Knowledge base** entry in the home sidebar shows sources, document/location/chunk/embedding progress and online peers; manages sources, the embedding model (built-in model download, connection test or custom endpoint), retrieval/merge thresholds, JSON export/import (no API keys exported) and explains the knowledge-base dimensions and workflow.
- **Peer-to-peer LAN sharing:** extends the existing UDP 45991 announcements with a signed `kb` block (HMAC, embedding profile, probe/goodbye). Any terminal can enable sharing to run an embedded read-only `/kb/v1` HTTP server (default port 8473, Bearer team-key auth). Peers search locally first and fan out in parallel only when local vector similarity is below the threshold, fusing results with RRF and deduplicating by `contentHash`; remote reads and citation opens cache documents on demand under `kb-cache`. Manual seed addresses, peer model-compatibility labels and firewall hints are included. In this version shared libraries are read-only and LAN traffic is HTTP protected by the team key; TLS/device identity from the workspace plan can replace that later.
- **Design and validation docs:** see [docs/lan-knowledge-base-architecture.md](docs/lan-knowledge-base-architecture.md) for the architecture and implementation boundary, and [docs/kb-m0-embedding-benchmark.md](docs/kb-m0-embedding-benchmark.md) for the default embedding model and calibrated thresholds.

### 7. Media recognition, meeting minutes and scanned-PDF import (new)

- **Sheet media → editable workbook (local OCR):** the Sheets AI ribbon's **Image/PDF to table** button turns an image or scanned PDF into a new `.xlsx` through the local platform OCR helper and `pdf2xlsx` — no new OCR model and no upload.
- **Meeting recording → minutes and action items:** the **Meeting minutes** button in Sheets and Docs decodes the recording with the platform AudioContext to 16 kHz mono PCM, splits it at the lowest-energy pause inside each ≤4-minute window (timestamped `MM:SS–MM:SS` segments), and transcribes with the configured local speech model (`paraformer-stream-zh-en`, via `voiceTranscribe`). The transcript is saved as a `.txt` attachment; the LLM extracts structured JSON per transcript chunk (about 6,000 characters per chunk, two concurrent requests, one retry only when the response is invalid JSON), and the app merges and deduplicates the chunks locally. If every chunk fails the transcript stays attached for follow-up instead of being lost.
- **Deterministic output per editor:** Sheets writes an **Action items** worksheet (native Excel table; columns 序号 / 行动项 / 负责人 / 截止时间 / 优先级 / 讲话人 / 状态 / 来源片段与时间) and creates a new minutes `.docx`. Docs inserts the minutes (headings, lists and the action-item table) directly into the **currently open document**, preserving existing content. The LLM only extracts JSON; the app itself builds the tables, worksheets and documents.
- **Speaker labels and voice records:** speakers without a stated name are labelled 讲话人1/2/3; a name explicitly given in the transcript (introduction or direct address) is used and listed in `speakers`. For each named speaker the app saves a 16-bit mono WAV sample of the transcript segment containing that name under `userData/voice-records/<name>/` (new IPC in both Sheets and Docs); Docs also stars the file into the knowledge-base corpus. There is no dedicated diarization model: attribution is inferred from the transcript and the clip is the segment where the name occurs.
- **Scanned PDF output follows the editor:** the local OCR pipeline now rebuilds the target format per app — Docs imports a PDF through local `pdf2docx` with platform OCR to `.docx`, Sheets converts it to `.xlsx`, and the Slides Open dialog accepts PDF and converts it to an editable `.pptx` with OCR enabled (using a conversion hook provided by the shell).
- **LLM backend:** meeting extraction calls the configured LLM API through the existing `aiChat` one-shot path (BYOK or a local OpenAI-compatible endpoint); image, chart and handwriting recognition falls back to the multimodal chat model already attached in the conversation. No Genspark dependency, and no new OCR, ASR or multimodal model was added.

### 8. Home AI Assistant (new)

- **Capability-based prompt architecture (new):** the home AI assistant's system prompt is now assembled in DSH's style (`home-prompt.ts`): ordered, named sections `identity` → `policy` → per-capability guidance → `runtime context`, rather than a knowledge-base-first blob. Capability sections (plan, memory, files, document files, Office building, knowledge base, web, media, local models, interaction, reminders, local command, MCP, skills) are rendered only when that capability is available this turn; the legacy per-skill prompt blocks (`## Creating documents`, `## Building documents with easyoffice`, etc.) are suppressed for the home assistant while their tools, context, execution and claim guards stay intact. Knowledge base is one conditional capability; detailed rules still load on demand via `load_guide` / `load_skill`.
- **Tools:** knowledge-base search/read (only when the request depends on stored sources); `web_search` and SSRF-guarded `web_fetch` reusing the editors' search provider chain (readable text capped at 20,000 chars, raw body at 20 MB, HTML stripped; PDF text/OCR and Office document extraction locally; images OCRed locally and read by the configured multimodal model with optional extraction requirements; audio and video URLs are analyzed by that model when it supports those inputs); `search_files` + paged `read_file` over local files the home file tree exposes; document creation via `create_document` or the confined `run_easyoffice`; and `update_plan` for multi-step work.
- **Installed skills discovery:** the capability index lists model-invocable installed SKILL.md names and descriptions (bounded; `list_skills` returns the full catalog) and explicitly tells the model to call `load_skill` for a matching skill before acting; `read_skill_resource` reads bundled files. Skills with `disable-model-invocation: true` stay out of the model catalog, `list_skills` and `load_skill` while still usable from user composer chips when `user-invocable` allows; `user-invocable: false` hides a skill from composer chips. Composer skill chips still force-attach a skill to a request.
- **Skill compatibility hints (new):** loading a skill now scans its text for referenced tool names against the assistant's actual tools (including connected MCP tools and the opt-in local command tool). The tool result appends a compact `[Skill compatibility]` note: directly available tools, foreign names mapped to EasyOffice equivalents (`todo_write → update_plan`, `document_render/convert/recalculate → run_easyoffice`, `bash/run_command → run_local_command` when enabled), and referenced tools that cannot run here (`comfy_*`, `canvas_*`, `extract_frame`, unknown `mcp__*`), so the assistant tells the user plainly instead of pretending. Skills that reference unavailable tools also show that list in Settings → Skills.
- **Smarter assistant loop (new):** long-term local memory (`remember_memory` / `recall_memory` / `forget_memory`, with relevant entries recalled automatically and user-controllable forgetting), safe workspace text-file tools (`write_file` / `edit_file` / `copy_file`, confined to the assistant's work/output folders, never overwriting existing files), DSH-compatible SKILL.md parsing (YAML block scalars, `whenToUse`, invocation flags), skill-bundled resource listing with confined `read_skill_resource`, and saved-claim guards that count these writers.
- **External MCP tools (new):** Settings → Integrations → External MCP tools configures user-provided stdio or Streamable HTTP MCP servers (`userData/mcp-servers.json`). Connected servers expose their tools as `mcp__<server>__<tool>` to the home assistant; read-only tools (`readOnlyHint`) run directly, all other tools require a per-call Allow/Deny confirmation dialog. EasyOffice never installs a server or runs a market install; disabled servers and connection errors are shown in settings. Output is bounded to 20,000 chars and image bytes are never placed into context.
- **Local media, documents and interaction (new):** `view_document` renders selected pages (max 6) of a local PDF/Word/Excel/PowerPoint file through each editor's headless PDF path and reads them with the configured multimodal model, falling back to local text extraction when visual analysis is unavailable; `transcribe_audio_file` decodes local audio and transcribes with the configured local speech engine, falling back to the multimodal model; `run_js` runs small JSON-in/JSON-out calculations in a fresh V8 context (2 s timeout, no fs/network/process) for exact arithmetic and data reshaping; `ask_user_question` shows an interactive card (up to 6 options, custom answer, cancel) and blocks the turn until answered. Sensitive local file reads respect the file-tree visibility rules.
- **Plan and memory management UI (new):** `update_plan` now persists the latest plan per conversation (`userData/assistant-plans/`) and the home panel shows it above the composer with progress marks, a Clear button and a Continue button that asks the assistant to resume from the first unfinished step. Settings → AI memory lists, edits, adds and deletes saved long-term memories.
- **Local command tool (new):** Settings → Integrations → Local command tool controls `run_local_command` (on by default; can be disabled; stored in `userData/assistant-settings.json`). The assistant can run shell commands starting from the conversation work folder; commands may reference absolute paths (for example to `git clone` and install a GitHub project into a chosen folder). Every command requires an Allow once / Deny confirmation showing the command and working folder, runs up to 10 minutes (default 120 s), and output is capped at 20,000 characters by keeping the head and tail without stopping the command; only a timeout stops the whole process tree. Output is treated as untrusted data; `run_easyoffice` and `run_js` remain the preferred paths.
- **Reminders (new):** the assistant knows the current local time (`Now (local)` in the capability index) and exposes `create_reminder` / `list_reminders` / `cancel_reminder`. Reminders persist in `userData/assistant-reminders.json` (up to 100) and fire one OS notification while EasyOffice runs; overdue reminders fire at the next launch. `create_reminder` accepts an optional `repeat` (`daily`, `weekdays`, `weekly`) that keeps the same local time and re-schedules after each notification; there is still no background model run. Pending reminders are shown above the home composer with a cancel button.
- **DSH plugins from npm (new):** the home assistant exposes `install_dsh_plugin`, `list_dsh_plugins` and `uninstall_dsh_plugin`. Plugin packages are installed automatically from npm (or pnpm) into `userData/dsh-plugins`; npm install scripts are allowed (the command uses `--legacy-peer-deps` plus `@deepseek-ai/schemastery`). A small Cordis compatibility shim loads a plugin's `apply(ctx, config)` with `ctx.tools.register`, `ctx.settings`, `ctx.systemPrompt`, `ctx.skills`, logger and effect shims; registered tools join the assistant tool set (names colliding with EasyOffice tools are exposed as `dsh__<plugin>__<name>`), bundled `skills/*/SKILL.md` folders are imported into EasyOffice skills, and prior plugin patch config is merged with optional install config. Plugin tool calls require an Allow once / Deny confirmation per call. Compatibility is partial: tool plugins using the common `ctx.tools` API work (verified with `dsh-hindsight`); host/UI/LLM plugins and MCP-client wrappers instead report a compatibility error in `list_dsh_plugins` (configure MCP-backed plugins through the MCP section).
- **DSH plugin management UI (new):** Settings → Integrations → DSH plugins lists installed packages with version, state, tools, bundled skills and compatibility errors; provides install (npm/pnpm), update/reinstall, enable/disable, JSON config editing, uninstall (with optional removal of plugin-imported skills) and an install/load log viewer. State lives beside the plugin store (`dsh-plugins.json`, `dsh-plugin-disabled.json`, `dsh-plugin-config.json`, `dsh-plugin-skills.json`, `dsh-plugins.log`).
- **Prompt budget and UI:** the composed system prompt stays within 3,000 characters including the capability index and the worst-case local-models section; on-demand guides cover `knowledge-base`, `web`, `cli` and `docs`/`sheets`/`slides`. The home panel wording is "AI Assistant" in all UI languages, and conversations are saved locally as switchable threads.

## Local models: run AI on your machine

EasyOffice integrates local inference as a first-class AI backend, not a separate manual server. **Settings → Local models** lists all local model kinds (language, image, decision, speech and image cutout) with their shared storage and download settings; the language-model lifecycle — hardware detection, recommendation, runtime setup, GGUF download/import, start/stop, testing, logs and endpoint registration — lives under **Settings → Large Language Models → Local models / Local decision model**.

### How to use it

1. Open **Settings → Large Language Models → Local models**. The machine card detects CPU, RAM, GPU/VRAM and free model-disk space, and shows which backend the memory budget allows (VRAM, unified, hybrid or CPU).
2. Read the recommendation: EasyOffice ranks the catalog by whether a model can run at all and then by estimated speed/quality, with factual reasons and alternatives. You can download a recommended model or **import an existing `.gguf`** file (the original file stays where it is).
3. If the pinned llama.cpp runtime is missing, download it from the page (or point to your own runtime executable). The runtime is version-pinned and sha256-verified.
4. Start the model. When it is ready, EasyOffice automatically registers its loopback endpoint in AI settings, so every editor and the home AI can use it without typing a URL or API key.

Useful switches: **local-first** is the default provider priority (local when ready, otherwise the configured cloud provider; a provider you explicitly chose is not replaced), and **local-only** keeps everything offline. **Auto-start** starts the configured model with the app. A separate **decision model** slot can be enabled for structured routing; if memory is tight, starting the chat model can stop an auto-started decision model to free memory, and you can test either slot independently.

### Convenience and requirements

- **No manual server setup:** the app manages the llama.cpp child process on a loopback address with a temporary API key, writes startup arguments, reports memory/context issues clearly, shows logs and refuses a start that exceeds the budget instead of crashing.
- **Hardware-aware context:** available memory is estimated from the machine (discrete GPU: VRAM × 0.85 + RAM × 0.35; Apple Silicon unified memory: RAM × 0.65; CPU-only: RAM × 0.55). The context window is automatically fitted at 8k/16k/24k/32k steps so weights + KV cache + ~0.8 GB runtime overhead fit; low-memory machines still run at a smaller window. Estimated speed is calibrated by real measurements when available.
- **Easy downloads:** choose ModelScope, Hugging Face, auto (domestic source first, fallback) or a custom HTTPS mirror. Downloads are resumable, sha256-verified, queued one at a time, report progress and check free disk space first (weights × 1.2 + 1 GB). A failed/missing network source does not block starting an already-downloaded model.
- **Model catalog:** the first-wave Q4_K_M catalog covers 1.1 GB–18 GB models (Qwen3 4B/8B/14B/30B-A3B, Phi-3.5 mini, Phi-4 mini, Gemma 4 E4B/12B, DeepSeek-R1 Distill 1.5B/7B) with license and tool-calling metadata. Tool-calling models are recommended for the document agents; models marked without tool calling are still usable for chat/reasoning.
- **Disk and OS:** weights are stored under the user data directory and are **not bundled in the installer**. Model size plus context/KV needs enough free disk. Pinned llama.cpp runtime builds are listed for Windows x64/arm64, macOS arm64/x64 and Linux x64/arm64 in `tools/llama-runtime.json`; the local-model page shows whether a runtime is available for the current platform and offers an in-app download or a custom executable path.
- **Offline after download:** local inference stays on this machine; only model/runtime downloads need the network. Cloud providers remain available as a fallback, and nothing is silently switched between providers.
- **Image cutout:** background removal uses the bundled ONNX Runtime with a portable **U2Net** model (about 4.4 MB) downloaded on demand from the mirror/Hugging Face and sha256-verified; weights are not shipped in the installer.

## Free tokens: one local pool for official free-tier APIs

The **免费 Token** page in the Home sidebar is a client for a periodically updated catalog of third-party official free-tier model APIs. EasyOffice does not issue free credits or run a hosted model proxy; the catalog and gateway only organize keys you obtain from each provider.

### What the page shows

- Each provider entry lists its region (domestic / international), whether it is usually directly reachable from mainland China, protocol (OpenAI-compatible, Anthropic or Gemini), free-tier description, rate limits when published, model list and official claim steps/links.
- Refreshing the catalog also probes network reachability and marks each provider as reachable or unreachable on the current network; the last catalog is cached locally for offline use.

### How keys and automatic routing work

1. Open the provider's official claim page from the page, obtain your free key, and paste it into the provider detail panel. Connecting verifies the key before adding it to the local pool; a key can also be saved locally without verification, and can be removed at any time.
2. Keys are stored only under the app's local user-data directory (`free-tokens/pool.json`) with owner-only permissions; Electron safeStorage encrypts them when available, with a local fallback otherwise. Keys are never uploaded to EasyOffice servers, and the catalog is fetched without any key material.
3. Connected sources are registered as a local OpenAI-compatible gateway and exposed as the custom endpoint **Free model (auto)** (`auto`, 32k context, 4k output). Candidate order follows provider priority, each provider's default model first, then its other advertised models; a request naming a specific free model tries providers that offer it first.
4. If a candidate fails with rate limiting, authentication/permission errors, 5xx responses or a network error, the gateway moves on to the next candidate. Failing providers cool down temporarily, but a cooldown never hard-locks the pool; when all sources fail the error lists the attempts without exposing keys.
5. The page can set **Free model (auto)** as the current model with one explicit action; adding or verifying keys updates the endpoint option but never hijacks the provider you currently selected.

Free-tier quotas, registration requirements, model availability and terms of service belong to each provider and may change; check the provider's official page. Requests go directly from your machine to the selected provider, not through an EasyOffice proxy.
## Prompt and agent loop designed around the local LLM context window

The end-to-end prompt-and-tool loop is architected around the usable context window of a local LLM. Rather than sending a large fixed system prompt and a full tool catalog on every turn, EasyOffice composes a compact always-on instruction core, lazily loaded capability guides, capability-gated tools and a separate lightweight local decision path. The same architecture applies to user-configured cloud providers, but its default budgets are sized for 8k–32k local windows: fine-grained rules are loaded only when required, and simple deterministic requests can be routed through the local System One decision model instead of sending the entire handbook to the main model.

**Advantages at a glance**

- **Lower cost on every turn:** ordinary turns carry a compact system core instead of the full handbook; detailed guides and tools are fetched only when the task needs them, cutting input tokens for both local inference and paid cloud APIs.
- **Small local models stay usable:** the always-on core is budgeted and tested at ≤ 3,000 characters, so models with 8k–32k windows can spend their context on real document content and conversation instead of static instructions.
- **Full capability without prompt bloat:** long rule books are split into named guides and capability packs; loading one on demand costs a tool turn, and a wrong guess never removes a capability.
- **Better accuracy and safer edits:** document context is separate from instructions, tool lists expose only what the current capability needs, parameters are resolved by the editor's own executors, and the decision path uses a small structured protocol with automatic fallback on low confidence, timeout or errors.
- **Cheaper to run and easier to extend:** guides are modular and covered by prompt-budget tests; adding a feature loads its rules on demand instead of inflating every prompt.
- **One loop for local and cloud models:** user-configured BYOK providers use the same prompt discipline, while local-first and free-model routing make low-cost operation the default.

### 1. Compact always-on system core

For each editor, only the role, safety/discipline rules, tool overview and a short routing line stay in the system prompt. Detailed rule books are never included in it. The core is budgeted and tested to stay under **3,000 characters including the runtime preamble and language suffix** (for example Docs core ≤ 2,800 and the Sheets base prompt ~2,070 characters).

### 2. Stage guides loaded on demand

- Large handbooks (formatting, tables, charts, pivot tables, attachments, macros, knowledge base, HTML fragments, slide workflow, etc.) are split into named guides or capability packs.
- `load_guide` / `load_capabilities` loads only the guides needed for the current task. Intent signals can attach a guide to that turn automatically or expose tools first; a wrong guess costs one tool turn, not an ability.
- Loaded guides are remembered with a small sticky reminder and reset on a new chat; a guide already loaded is not injected twice. Tool lists are gated by capability (`toolsFor`) so irrelevant tools stay hidden.
- Editor coverage: Docs uses capability packs (`apps/docs/src/renderer/ai/prompt-packs.ts`), Sheets uses `prompts/base.md` plus the 16-guide catalog in `apps/sheets/src/renderer/ai/guides.ts`, HTML/Markdown/PDF use `guides.ts`, Image keeps a compact fixed prompt, and Slides uses structured-LLM settings and workflow guides.

### 3. Context is separate from instructions

Document structure, current selection, attachments, loaded-guide reminders and tool results are delivered as turn context, not pasted into the system prompt. A selection is frozen for the run, citations use stable block/sheet/page anchors, and old long prompts are kept only as source material for guides with tests that assert no rule was dropped (for example `apps/docs/tests/prompt-packs.test.ts`, `apps/sheets/tests/prompt-budget.test.ts`).

### 4. Local decision model routing

- The optional local decision model answers the System One protocol (typed choice/score questions with probabilities and confidence). It is not asked to write content and does not generate operation parameters.
- Skills are declarative entries (label, trigger description, risk, required state, executor). The decision prompt sees only short label/trigger text and at most a small app-scoped candidate set; it never sees full parameter schemas, so the prompt does not grow with every new operation.
- The main model may call the single `decide(intent=…)` tool, and simple plain-text requests can pre-route before the main LLM. Both paths share one availability gate: disabled/unready/low-confidence/ask/timeout/transport error falls back to the normal LLM path; shadow mode only records routes; the automatic pre-route waits 1 second and shares a 60-second cooldown with cancellation of in-flight requests.
- Parameters are resolved by the editor's own executors (unit/CJK font-size names, relative changes, disambiguation) rather than invented by the decision model, so a routed action runs through the same atomic command pipeline as manual edits.
- Settings shows the prompt-budget comparison (full skill catalogue vs one routed skill; characters converted at ~4 chars per token as a planning figure).

### 5. Why this is a core advantage for cost and ease of use

A small model no longer carries ~8k characters of instructions on every turn; it gets a compact core, only the relevant guide for the task, a smaller tool list, and — when the decision model is enabled — simple deterministic edits can be handled without the main model at all. With the hardware-fitted 8k–32k context window, there is more room for the actual document content and conversation. For the user this means lower token bills and less waiting without losing capabilities: whether paying per token for a cloud provider or running a small local model, the same prompt discipline lowers the cost of everyday AI-assisted office work.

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
| **Shell** | Tabbed window, home screen, search, knowledge-base management and Ask AI, settings, local model panes and integrations. |
| **CLI / MCP** | Headless `easyoffice` command line, agent skill and stdio/HTTP MCP server. |

## Releases

- **Latest release:** [EasyOffice v0.3.22](https://github.com/jjkllll/easyoffice/releases/latest) — published 2026-12-30.
  - `EasyOffice.Setup.0.3.22.exe` — Windows installer
  - `EasyOffice-0.3.22.AppImage` — Linux AppImage
  - `easyoffice_0.3.22_amd64.deb` — Debian/Ubuntu package
  - `SHA256SUMS.txt` — checksums
- macOS artifacts are not attached to this release yet; build from source below or use the release workflows in `.github/workflows/`.
- Source repository: [github.com/jjkllll/easyoffice](https://github.com/jjkllll/easyoffice)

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
- **Releases:** the latest prebuilt Windows installer and Linux packages are attached to the [GitHub release](https://github.com/jjkllll/easyoffice/releases/latest); macOS builds can be made from source or with the workflows in `.github/workflows/`.
