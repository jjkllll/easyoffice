# EasyOffice Privacy

Last updated: December 17, 2026

EasyOffice runs locally. Documents open, edit, save and convert on your machine; EasyOffice does not operate a hosted AI proxy or upload your files to a server of ours. Network requests happen only for features you use, and go to providers or sources you configure.

## Documents and files

- Document content stays on your disk. Saving, rendering, printing, PDF conversion and Legacy/ODF import run locally.
- The local file index is built and queried on this device and is never uploaded.
- Recent files, favorites, tabs, settings and AI configuration are stored in the app's local user-data directory.

## AI features (bring your own key)

- AI is bring-your-own-key. When you send a prompt or attach document content to an AI feature, that content is sent directly to the provider you selected in **Settings → AI** (for example Claude, OpenAI, Gemini, DeepSeek, MiMo or a custom OpenAI-compatible endpoint), or to the local model server you started, not to EasyOffice.
- Provider API keys you enter are stored locally in the app's user-data directory with owner-only file permissions. They are used only to call the provider you configured.
- Cloud web search and media features send queries or media only when you use those features, to the search or media provider selected in **Settings → AI Media & Search**. Some search providers are keyless and receive only the search query.
- Local GGUF models run on loopback on this machine. Downloading a model fetches weights from the source you choose (Hugging Face, ModelScope or a custom mirror you configure).

## Search reranking (off by default)

Local file search runs on this device. If you turn on file-search reranking with a remote endpoint, a query with two or more hits also sends the query text and up to 20 excerpts (each with file name and parent folder name) to the reranking endpoint you configured. Turning reranking off stops these requests. A local endpoint keeps the request on this device.

## Usage analytics

Source builds and ordinary forks contain no analytics credentials and send no usage analytics. A packaged build can enable anonymous usage analytics only when the builder injects Google Analytics credentials at package time. In that case the events are listed below, and analytics can be disabled at any time under **Settings → General → Send anonymous usage statistics**.

- Events: `install_first_launch`, `app_launch`, `file_open` (extension only), `file_new` (kind only), `login_click`, `login_success`.
- Every event includes: app version, platform, OS version, UI language, a random install ID (`client_id`), a per-process session ID and a fixed engagement-time value.
- Optional: two-letter OS locale country code. No city or region is sent.
- Analytics never sends document content, file names, file paths, account identity or email addresses.
- As with any HTTPS request, the recipient sees the connection's IP address and transport metadata.

## Updates

Auto-update checks are disabled in a source build unless the build was packaged with an update feed URL. When enabled, the app contacts that feed over HTTPS to check for a new version and download an update after you approve it.

## Third-party services

Any third-party AI, search, media, model-hosting or update service you choose is governed by its own privacy policy. EasyOffice has no control over those services.
