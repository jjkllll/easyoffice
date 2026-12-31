import type {
  AiChatResponse,
  AiCustomProtocol,
  AiMediaProviderConfig,
  AiMediaProviderId,
  AiMediaProviderMeta,
  AiProviderMeta,
  AiSearchProviderId,
  AiSearchProviderMeta,
  AiSettings,
  AiStreamChunk,
  AiStreamRequest,
  CodexModelCatalog,
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceModelMeta,
  VoiceTranscribeAudio,
  VoiceTranscribeResult,
} from '@easyoffice/ai-provider'
import type { UpdateChannel, UpdateUiState } from './update-api'
import type {
  AssistantGenerateImageInput,
  AssistantGenerateMediaResult,
  AssistantGenerateVideoInput,
  AssistantMediaModels,
} from './assistant-media-api'
import type {
  FreeTokenActionResult,
  FreeTokenCatalogSnapshot,
  FreeTokenLinkKind,
  FreeTokenPoolStatus,
  FreeTokenReachabilityMap,
} from './free-tokens-api'
import type {
  ServiceFileActionResult,
  ServiceFilesSnapshot,
  ServiceFileUploadResult,
} from './service-files-api'
import type { ServiceAuthResult, ServiceAuthSnapshot } from './service-auth-api'
import type { ServiceGroupList, ServiceGroupResult, ServiceGroupUpdate } from './service-groups-api'
import type {
  ContactActionResult,
  ContactOverviewResult,
  ContactSharesResult,
  LlmShareInput,
  LlmShareListResult,
  LlmSharePatch,
} from './service-contacts-api'
import type { FeedbackContext, FeedbackInput, FeedbackResult, FeedbackTarget } from './feedback-api'
import type {
  TransferDownloadResult,
  TransferShareScope,
  TransferSnapshot,
} from './file-transfer-api'
import type {
  AttachmentInfo,
  CliContext,
  CliRunRequest,
  CliRunResult,
  KbFileInfo,
  KbReadPage,
  KbSearchHit,
} from '@easyoffice/agent-core'
import type { AiPanelPrefs } from '@easyoffice/ui/ai-panel-prefs'
import type { MeasurementUnit, MeasurementUnitState } from '@easyoffice/ui/measurement'

export interface AttachmentAddResult {
  accepted: AttachmentInfo[]
  /** per-file rejection messages, already localized by the main process */
  rejected: string[]
}

export interface AttachmentReadResult {
  ok: boolean
  error?: string
  totalChars?: number
  text?: string
  offset?: number
}

export interface AttachmentImageResult {
  ok: boolean
  /** raw base64 (no data: URL prefix) */
  base64?: string
  mime?: string
  error?: string
}

/** UI language; kept self-contained here (mirrors Lang in @easyoffice/i18n) */

export type UiLanguage =
  | 'zh'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'th'
  | 'id'
  | 'ru'
  | 'ar'
  | 'pt'
  | 'it'
  | 'pl'
  | 'cs'
  | 'nl'
  | 'ms'
  | 'he'
  | 'hi'
  | 'zh-TW'
  | 'vi'
  | 'tr'
  | 'hu'

/** UI theme preference */
export type UiTheme = 'light' | 'dark' | 'system'

/**
 * Document page theme preference (easyoffice#1811): what the editors' canvas/paper does
 * relative to the UI theme. 'follow' reproduces the previous single-theme
 * behavior; 'light'/'dark' pin the paper regardless of the UI theme.
 */
export type DocTheme = 'follow' | 'light' | 'dark'

/** shell-wide AutoSave default for every editor; updatedAt is 0 until first set */
/** mirrors AUTHOR_NAME_MAX in @easyoffice/electron-utils (the renderer cannot import it) */
export const AUTHOR_NAME_MAX = 120

/** mirrors PDF_DEFAULT_ZOOMS in electron-utils; kept literal so the renderer never pulls node code */
export type PdfDefaultZoom = 'width' | 'page' | 'last'

export interface AuthorNameSetting {
  /** stored override; '' means "use fallback" */
  value: string
  /** the OS account name */
  fallback: string
}

export interface AutoSaveDefault {
  on: boolean
  updatedAt: number
}

/**
 * The ceilings a delimited import (a .csv/.tsv opened as a workbook) may
 * reach, in megabytes. The core owns them (the gateway's csv-limits); the
 * shell offers them as a setting.
 */
export {
  CSV_IMPORT_DEFAULT_LIMIT_MB,
  CSV_IMPORT_LIMIT_CHOICES_MB,
} from '@easyoffice/xlsx-gateway/gateway/csv-limits'

/** local MCP server state (persisted in userData/app-settings.json) */
export interface McpStatus {
  running: boolean
  enabled: boolean
  port: number
  /** headless generation (create_docx without opening the UI) is allowed */
  background: boolean
  /** server/tool activity is recorded to the local log file */
  logging: boolean
  /** base URL when running, else null */
  url: string | null
  /** capability families the running build exposes, e.g. ['docs', 'slides'] */
  capabilities: string[]
  /** present when the last start attempt failed (e.g. port in use) */
  error?: string
}

/** a recent file entry shown on the home screen; type derives from the extension */
export interface RecentEntry {
  path: string
  name: string
  /** lowercased extension without the dot ('docx' | 'xlsx' | 'pptx') */
  ext: string
  /** last-modified time, ms since epoch */
  mtimeMs: number
  /** file size in bytes */
  sizeBytes: number
  /** whether the user starred this file */
  starred: boolean
  /** the starred group this file belongs to (absent when ungrouped); only
      populated by the starred() query — the other list queries omit it */
  group?: string
  /** the path failed to stat (disconnected drive, moved, deleted) — kept
      listed like Word's recents instead of silently dropped (r158) */
  missing?: boolean
}

/** paged query for the home file lists */
export interface RecentQuery {
  /** number of entries to skip (default 0) */
  offset?: number
  /** page size; 0 returns no entries but still reports totals (default 50) */
  limit?: number
  /** restrict to one extension ('docx' | 'xlsx' | 'pptx'); omit for all */
  ext?: string
  /** starred() only: restrict to one starred group; omit for all */
  group?: string
}

export interface RecentPage {
  entries: RecentEntry[]
  /** total matching the query's ext filter */
  total: number
  /** total ignoring the ext filter (for the sidebar counters) */
  totalAll: number
}

/** local file search over names, folders and extracted text */
export interface FileSearchQuery {
  q: string
  /** sidebar filter key ('docx' | 'xlsx' | ...); omit for all */
  ext?: string
  offset?: number
  limit?: number
}

export interface FileSearchSnippetPart {
  text: string
  hit: boolean
}

export interface FileSearchHit extends RecentEntry {
  /** excerpt around the first content match; null when only the name or folder matched */
  snippet: FileSearchSnippetPart[] | null
  /** folded query fragments the file matched; highlight them in the name and folder */
  needles: string[]
}

/**
 * The decision-model routes the app can call. Several vendors publish more
 * than one size or generation behind the same URL, and the difference is only
 * the `model` in the body — but they are listed separately rather than folded
 * into one option with a model picker, because picking the wrong one costs
 * real money per call and a dropdown that names them is the safer surface.
 */
export type DecisionEndpoint =
  | 'openrouter'
  | 'direct'
  | 'perplexity'
  | 'perplexity-v12'
  | 'perplexity-flash'
  | 'liquid'
  | 'liquid-ultra'
  | 'openai'
  | 'gemini'
  | 'cloudflare'
  | 'cloudflare-flash'
  | 'kev'
  | 'rizzo'
  | 'custom'

export function isCloudflareEndpoint(endpoint: DecisionEndpoint): boolean {
  return endpoint === 'cloudflare' || endpoint === 'cloudflare-flash'
}

/** home search options persisted in app-settings.json under `fileSearch` */
export interface FileSearchSettings {
  /** send the top local hits to a decision model for reranking; default off */
  rerank: boolean
  endpoint: DecisionEndpoint
  /** one API key per endpoint; local endpoints (kev/rizzo/custom) may stay empty */
  keys: Record<DecisionEndpoint, string>
  /** `custom` endpoint only: base URL of a /v1/systemone-compatible server */
  customBaseUrl: string
  /** `custom` endpoint only: model id the server expects */
  customModel: string
  /** `cloudflare`/`cloudflare-flash` only: Workers AI account id */
  cloudflareAccountId: string
  /** `cloudflare`/`cloudflare-flash` only: Workers AI model path, e.g. @cf/cloudflare/clef */
  cloudflareModel: string
}

export interface FileSearchRerank {
  /** paths in the decision model's order, most relevant first; paths not judged keep their local order after these */
  order: string[]
  /** calibrated 0–2 relevance per judged path */
  scores: Record<string, number>
}

export interface FileSearchPage {
  hits: FileSearchHit[]
  total: number
  index: {
    indexed: number
    pending: number
    scanning: boolean
  }
}

/**
 * Default-app ownership of the Office document types. `others` lists the apps
 * (display names) currently holding at least one type; `manualOnly` means the
 * platform (Windows) only lets us open the system page.
 */
export interface DefaultAppStatus {
  state: 'unsupported' | 'unknown' | 'default' | 'other'
  others: string[]
  manualOnly: boolean
}

export interface UserSkillEntry {
  name: string
  description: string
  relevant: boolean
  /** false when the skill opts out of model-initiated loading (disable-model-invocation) */
  modelInvocable?: boolean
  /** false when the skill is hidden from user-facing skill chips/menus */
  userInvocable?: boolean
}

// ── Speech input (Settings › Voice) ─────────────────────────────────
// The pane reads the catalog state from disk on every open; downloads push
// progress over one broadcast channel instead of a per-request reply.

export interface VoiceModelState {
  id: string
  installed: boolean
  /** files exist but do not form a usable model (failed extraction, half delete) */
  broken: boolean
  bytes: number
  /** bytes kept from an interrupted download; the next attempt resumes them */
  partialBytes: number
  /** true when the installed files come from the read-only bundled model resources */
  bundled?: boolean
}

export interface VoiceCatalogSnapshot {
  /** userData/voice-models */
  root: string
  totalBytes: number
  /** available bytes on the model volume; 0 when the platform cannot report it */
  freeBytes: number
  models: VoiceModelState[]
  /** the active model catalogue (cloud list when cached, else built-in) */
  items: VoiceModelMeta[]
  /** route the last probe picked, null while nothing has been downloaded yet */
  downloadRoute: 'github' | 'cn' | null
}

export type VoiceProgress =
  | { modelId: string; phase: 'download'; received: number; total: number }
  | { modelId: string; phase: 'extract' }
  | { modelId: string; phase: 'done' }
  | { modelId: string; phase: 'cancelled' }
  | { modelId: string; phase: 'error'; error: string }

export interface VoiceprintStatus {
  modelAvailable: boolean
  vadAvailable: boolean
  enrolled: boolean
  samples: number
}

export type VoiceprintAddResult =
  | { ok: true; status: VoiceprintStatus }
  | { ok: false; error: string }

export type {
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceTranscribeAudio,
  VoiceTranscribeErrorCode,
  VoiceTranscribeResult,
} from '@easyoffice/ai-provider'

// ---- knowledge-base management (M2) ----

export type KbEmbeddingProviderId = 'local-llama' | 'openai-compatible'

export interface KbSourceView {
  id: string
  kind: 'folder' | 'file'
  path: string
  excludedFolders?: string[]
  addedAt: number
}

export interface KbEmbeddingConfigView {
  provider: KbEmbeddingProviderId
  /** built-in catalogue id when provider === local-llama */
  localModelId: string
  /** start the local embedding slot when the app opens */
  autoStart?: boolean
  baseUrl: string
  apiKey: string
  model: string
  dims: number
  queryPrefix: string
  docPrefix: string
}

export interface KbMergeConfigView {
  enabled: boolean
  docSimThreshold: number
  coverageThreshold: number
  chunkSimThreshold: number
  lexThreshold: number
}

export interface KbSettingsView {
  sources: KbSourceView[]
  embedding: KbEmbeddingConfigView
  merge: KbMergeConfigView
  minScore: number
  /** LAN sharing (M3) */
  share: boolean
  discover: boolean
  port: number
  key: string
  peerName: string
  seeds: string[]
}

export interface KbSettingsPatch {
  embedding?: Partial<KbEmbeddingConfigView>
  merge?: Partial<KbMergeConfigView>
  minScore?: number
  share?: boolean
  discover?: boolean
  port?: number
  key?: string
  peerName?: string
  seeds?: string[]
}

export interface KbProfileView {
  provider: string
  modelId: string
  revision: string
  dims: number
  maxTokens: number
}

export interface KbDownloadStatusView {
  active: boolean
  modelId?: string
  phase?: string
  received?: number
  total?: number
  error?: string
}

export interface KbPeerView {
  peerId: string
  name: string
  address: string
  port: number
  docs: number
  chunks: number
  embedded: number
  embed: { modelId: string; dims: number; revision: string } | null
  /** embedding profile matches this node's index vectors */
  compatible: boolean
  lastSeen: number
}

export interface KbManageStatusView {
  counts: {
    docs: number
    locations: number
    chunks: number
    embedded: number
    pending: number
    failed: number
  }
  syncing: boolean
  embedding: boolean
  embeddingState: 'idle' | 'ready' | 'lexical-only'
  profile: KbProfileView | null
  model: { id: string; label: string; installed: boolean; weightGB: number; dims: number }
  download: KbDownloadStatusView | null
  lastError: string
  sharing: boolean
  discovering: boolean
  hostPort: number | null
  hostError: string
  /** this machine's LAN IPv4 addresses (for manual seeds / firewall hints) */
  addresses: string[]
  peers: KbPeerView[]
}

export interface KbSummaryView {
  sources: number
  documents: number
  chunks: number
  embedded: number
  pending: number
  failed: number
  embeddingState: 'idle' | 'ready' | 'lexical-only'
  embeddingModel?: string
  embeddingDims?: number
}

export interface KbDocumentView {
  docId: string
  status: 'ok' | 'name-only' | 'error'
  contentHash: string
  bodyChars: number
  truncated: boolean
  chunks: number
  embedded: number
  pending: number
  failed: number
  mergeChecked: boolean
  updatedAt: number
  locations: Array<{
    relPath: string
    name: string
    folder: string
    ext: string
    sizeBytes: number
    mtimeMs: number
    canonical: boolean
    mergeSimilarity: number | null
  }>
}

export interface KbSourceAddResult {
  ok: boolean
  canceled?: boolean
  added?: number
  error?: string
}

export interface KbExportView {
  ok: boolean
  canceled?: boolean
  path?: string
  documents?: number
  bytes?: number
  error?: string
}

export interface KbImportView {
  ok: boolean
  canceled?: boolean
  imported?: number
  sourcePath?: string
  error?: string
}

export interface KbEmbeddingTestView {
  ok: boolean
  detail: string
  dims?: number
}

export interface PlanItemView {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface AssistantSettingsView {
  allowLocalCommand: boolean
}

export interface ReminderView {
  id: string
  text: string
  dueAt: string
  createdAt: string
  repeat?: 'daily' | 'weekdays' | 'weekly'
}

export interface LocalCommandResultView {
  ok: boolean
  output?: string
  exitCode?: number | null
  timedOut?: boolean
  truncated?: boolean
  cwd?: string
  error?: string
}

export interface DshPluginToolView {
  name: string
  originalName: string
  plugin: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface DshPluginInfoView {
  name: string
  version: string
  tools: DshPluginToolView[]
  skills?: string[]
  importedSkills?: string[]
  disabled?: boolean
  config?: Record<string, unknown>
  error?: string
}

export interface DshPluginSnapshotView {
  plugins: DshPluginInfoView[]
  tools: DshPluginToolView[]
}
export interface McpServerConfigView {
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface McpToolInfoView {
  name: string
  server: string
  originalName: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
}

export interface McpServerStateView {
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  connected: boolean
  toolCount: number
  error?: string
}

export interface McpSnapshotView {
  servers: McpServerStateView[]
  tools: McpToolInfoView[]
}
export interface HomeApi {
  /** unified recents across document types, newest first (paged) */
  recents(query?: RecentQuery): Promise<RecentPage>
  /** search indexed files by name, folder and content */
  searchFiles(query: FileSearchQuery): Promise<FileSearchPage>
  /** decision-model order for the hits currently shown (≤ 20 paths); null when reranking is off or unavailable */
  rerankSearch(query: { q: string; paths: string[] }): Promise<FileSearchRerank | null>
  getFileSearchSettings(): Promise<FileSearchSettings>
  setFileSearchSettings(patch: Partial<FileSearchSettings>): Promise<FileSearchSettings>
  /** one two-document judgement against the (possibly unsaved) settings */
  testFileSearchRerank(settings: FileSearchSettings): Promise<{ ok: boolean; error?: string }>
  /** starred files (independent of the recent list), newest first (paged) */
  starred(query?: RecentQuery): Promise<RecentPage>
  /** starred group names that currently have at least one file, in creation order */
  starredGroups(): Promise<string[]>
  /** put each starred path into `group` (null = remove from its group) */
  setStarredGroup(paths: string[], group: string | null): Promise<void>
  /** stat a specific set of paths (project view); unstat-able files come back flagged `missing` */
  statPaths(paths: string[]): Promise<RecentEntry[]>
  /** star / unstar a file */
  toggleStar(path: string): Promise<void>
  // ---- knowledge-base ask panel (the indexed knowledge base) ----
  /** indexed local knowledge-base documents (one per logical document) */
  kbList(): Promise<KbFileInfo[]>
  // ---- knowledge-base management (M2) ----
  kbGetSettings(): Promise<KbSettingsView>
  kbSetSettings(patch: KbSettingsPatch): Promise<KbSettingsView>
  /** open the folder/file picker and add an explicit source (auto-collect is default) */
  kbAddSource(kind: 'folder' | 'file'): Promise<KbSourceAddResult>
  kbRemoveSource(id: string): Promise<KbSettingsView>
  kbStatus(): Promise<KbManageStatusView>
  kbSummary(): Promise<KbSummaryView>
  kbDocuments(): Promise<KbDocumentView[]>
  /** trigger a source sync + pending embedding pass; resolves when scheduled */
  kbRefreshIndex(): Promise<void>
  /** clear every vector and re-embed all chunks with the current provider */
  kbReembedAll(): Promise<void>
  kbTestEmbedding(): Promise<KbEmbeddingTestView>
  /** download the built-in embedding model into the local models folder */
  kbInstallEmbeddingModel(): Promise<{ ok: boolean; canceled?: boolean; error?: string }>
  kbExport(): Promise<KbExportView>
  kbImport(): Promise<KbImportView>
  /** the skills the user installed into EasyOffice */
  skillsList(): Promise<UserSkillEntry[]>
  /** one installed skill's body, by name */
  skillText(name: string): Promise<string>
  /** open Settings › Integrations (the skills list) */
  openSkillsSettings(): Promise<void>
  /** semantic + keyword search over the knowledge base */
  kbSearch(query: {
    q: string
    limit?: number
    scope?: 'auto' | 'local' | 'lan'
  }): Promise<KbSearchHit[]>
  /** web search through the configured provider chain (same source as the editors) */
  webSearch(
    query: string,
    maxResults?: number,
  ): Promise<{
    results: Array<{ title: string; url: string; snippet: string }>
    method: string
    answer?: string
    error?: string
  }>
  /** fetch a public http(s) page through the SSRF-guarded main-process reader */
  webFetch(
    url: string,
    maxChars?: number,
    requirements?: string,
  ): Promise<{
    ok: boolean
    url?: string
    status?: number
    contentType?: string
    kind?: 'text' | 'binary'
    mime?: string
    note?: string
    text?: string
    truncated?: boolean
    error?: string
  }>
  /** read a local file the file tree exposes (paged plain text for the assistant) */
  readLocalFile(
    path: string,
    offset: number,
    maxChars: number,
  ): Promise<{
    ok: boolean
    name?: string
    text?: string
    totalChars?: number
    offset?: number
    error?: string
  }>
  /** read a visible local audio file as raw bytes for local transcription */
  readAudioFile(
    path: string,
  ): Promise<{ ok: boolean; name?: string; data?: ArrayBuffer; error?: string }>
  /** analyze a visible local image/audio/video with the configured multimodal model */
  analyzeMediaFile(
    path: string,
    requirements?: string,
  ): Promise<{ ok: boolean; text?: string; note?: string; error?: string }>
  /** list image/video models the main AI assistant can use */
  aiMediaModels(): Promise<AssistantMediaModels>
  /** generate an image with a local or configured API image model and save it to disk */
  aiGenerateImage(input: AssistantGenerateImageInput): Promise<AssistantGenerateMediaResult>
  /** generate a video with the local MiniMax H3 runtime and save it to disk */
  aiGenerateVideo(input: AssistantGenerateVideoInput): Promise<AssistantGenerateMediaResult>
  /** cancel a running assistant image/video generation */
  aiCancelMediaGeneration(): Promise<void>
  /** render selected pages of a local PDF/Office document and read them with the multimodal model */
  viewDocument(
    path: string,
    options?: { pages?: string; requirements?: string; maxPages?: number },
  ): Promise<{
    ok: boolean
    text?: string
    pages?: number[]
    totalPages?: number
    note?: string
    error?: string
  }>
  /** run a small JSON-in / JSON-out JavaScript computation in a bounded context */
  runJs(code: string, input: unknown): Promise<{ ok: boolean; output?: string; error?: string }>
  /** user reminders (one-shot notifications scheduled by the assistant or user) */
  listReminders(): Promise<ReminderView[]>
  addReminder(request: {
    text: string
    dueAt?: string
    delayMinutes?: number
    repeat?: 'daily' | 'weekdays' | 'weekly'
  }): Promise<{ ok: boolean; reminder?: ReminderView; error?: string }>
  cancelReminder(id: string): Promise<{ ok: boolean; error?: string }>
  /** fired when reminders are added, cancelled or fire */
  onRemindersChanged(handler: () => void): () => void
  /** assistant switches (e.g. allowLocalCommand, on by default) */
  getAssistantSettings(): Promise<AssistantSettingsView>
  setAssistantSettings(patch: Partial<AssistantSettingsView>): Promise<AssistantSettingsView>
  /** run a user-confirmed shell command in the conversation work folder (disabled unless allowLocalCommand) */
  runLocalCommand(request: {
    sessionId: string
    command: string
    cwd?: string
    timeoutMs?: number
  }): Promise<LocalCommandResultView>
  /** latest persisted plan of a home conversation (empty array when none) */
  getPlan(sessionId: string): Promise<PlanItemView[]>
  /** replace the stored plan for a home conversation; empty clears it */
  savePlan(sessionId: string, items: PlanItemView[]): Promise<PlanItemView[]>
  /** long-term assistant memory (user-controlled local facts/preferences) */
  listMemories(): Promise<
    Array<{ id: string; content: string; createdAt: string; updatedAt: string }>
  >
  rememberMemory(content: string): Promise<{
    ok: boolean
    entry?: { id: string; content: string; createdAt: string; updatedAt: string }
    error?: string
  }>
  updateMemory(
    id: string,
    content: string,
  ): Promise<{
    ok: boolean
    entry?: { id: string; content: string; createdAt: string; updatedAt: string }
    error?: string
  }>
  forgetMemory(id: string): Promise<{ ok: boolean; removed?: string; error?: string }>
  searchMemories(
    query: string,
    limit?: number,
  ): Promise<Array<{ id: string; content: string; createdAt: string; updatedAt: string }>>
  /** create/edit/copy text files inside the assistant workspace or output folder */
  writeWorkspaceFile(
    sessionId: string,
    request: { name: string; content: string; location?: 'output' | 'work' },
  ): Promise<{ ok: boolean; path?: string; name?: string; error?: string }>
  editWorkspaceFile(
    sessionId: string,
    request: { path: string; oldText: string; newText: string; replaceAll?: boolean },
  ): Promise<{ ok: boolean; path?: string; name?: string; error?: string }>
  copyWorkspaceFile(
    sessionId: string,
    request: { from: string; name: string; location?: 'output' | 'work' },
  ): Promise<{ ok: boolean; path?: string; name?: string; error?: string }>
  /** files bundled beside an installed SKILL.md, and a paged text read of one */
  skillResources(name: string): Promise<string[]>
  readSkillResource(
    name: string,
    path: string,
    offset: number,
    maxChars: number,
  ): Promise<{
    ok: boolean
    path?: string
    text?: string
    totalChars?: number
    offset?: number
    error?: string
  }>
  /** external MCP tool servers configured by the user (never auto-installed) */
  mcpSnapshot(): Promise<McpSnapshotView>
  mcpRefresh(): Promise<McpSnapshotView>
  mcpGetConfig(): Promise<{ servers: McpServerConfigView[]; error?: string }>
  mcpSaveConfig(
    servers: unknown,
  ): Promise<{ ok: boolean; error?: string; servers?: McpServerConfigView[] }>
  mcpCallTool(
    name: string,
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; output: string; error?: string }>
  /** UI confirmation hook for non-read-only MCP tools; main decides if needed */
  confirmMcpTool(name: string, description: string): Promise<boolean>
  /** DSH plugin compatibility layer: npm packages loaded into the EasyOffice plugin store */
  dshPluginsSnapshot(): Promise<DshPluginSnapshotView>
  dshPluginRefresh(): Promise<DshPluginSnapshotView>
  dshPluginInstall(request: {
    packageSpec: string
    packageManager?: 'npm' | 'pnpm'
    config?: Record<string, unknown>
  }): Promise<{ ok: boolean; output?: string; error?: string; plugin?: DshPluginInfoView; skills?: string[] }>
  dshPluginUninstall(packageName: string, packageManager?: 'npm' | 'pnpm', removeSkills?: boolean): Promise<{ ok: boolean; output?: string; error?: string }>
  dshPluginSetEnabled(packageName: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>
  dshPluginSetConfig(packageName: string, config: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>
  dshPluginLogs(maxChars?: number): Promise<string>
  dshPluginCallTool(name: string, input: Record<string, unknown>): Promise<{ ok: boolean; output: string; error?: string }>
  /** one page of a corpus file's parsed text (path must be in kbList) */
  kbRead(path: string, offset: number): Promise<KbReadPage>
  /** let this view read a corpus file as an attachment (path must be in kbList) */
  kbGrantMention(path: string): Promise<boolean>
  /** write the AI's markdown as a new .md / .docx in the save folder; resolves to its path */
  kbCreateDocument(request: {
    title: string
    format: 'md' | 'docx'
    content: string
  }): Promise<{ path: string }>
  /** the work and output directories the Ask AI CLI tools use for one conversation */
  kbCliContext(sessionId: string): Promise<CliContext>
  /** run the bundled easyoffice CLI for one conversation (confined; see main/home-cli.ts);
   *  `sources` are the attached files whose folders the CLI may read */
  kbRunCli(
    sessionId: string,
    request: CliRunRequest & { sources?: string[] },
  ): Promise<CliRunResult>
  /** chat attachments: the files:* handlers Docs registers in the shell main process */
  pickAttachments(): Promise<AttachmentAddResult | null>
  addAttachmentPaths(paths: string[]): Promise<AttachmentAddResult>
  addPastedImage(data: ArrayBuffer, ext: string): Promise<AttachmentAddResult>
  readAttachment(path: string, offset: number, maxChars: number): Promise<AttachmentReadResult>
  readAttachmentImage(path: string): Promise<AttachmentImageResult>
  /** the user's AI provider settings (shared with every app's panel) */
  aiGetSettings(): Promise<AiSettings>
  /** one streamed model turn over the shared ai:stream handler */
  aiStream(request: AiStreamRequest): Promise<void>
  aiStreamCancel(requestId: string): Promise<void>
  /** subscribe to stream chunks; returns unsubscribe */
  onAiStream(handler: (chunk: AiStreamChunk) => void): () => void
  /** EasyOffice login state (the default provider's auth source) */
  aiGskStatus(): Promise<{ loggedIn: boolean; email?: string }>
  /** open an existing file, routing to the right module by extension */
  openHelp(): Promise<void>
  openPath(path: string): Promise<void>
  /** file picker accepting every supported extension, then routes */
  browse(): Promise<void>
  /** open a docs window at its start screen; `dir` = folder the first save should land in */
  newDoc(opts?: NewFileOpts): Promise<void>
  /** open a sheets window */
  newSheet(opts?: NewFileOpts): Promise<void>
  /** open a slides tab at its start screen (open-a-pptx) */
  newSlide(opts?: NewFileOpts): Promise<void>
  /** open a blank markdown editor tab */
  newMarkdown(opts?: NewFileOpts): Promise<void>
  /** open a blank image editor tab */
  newImage(opts?: NewFileOpts): Promise<void>
  /** open a blank html editor tab */
  newHtml(opts?: NewFileOpts): Promise<void>
  /** create a blank single-page PDF in the default save folder and open it */
  newPdf(opts?: NewFileOpts): Promise<void>
  /** drop entries from the recent list (does not touch the files) */
  removeRecent(paths: string[]): Promise<void>
  /** unstar files in bulk (Starred view selection bar); the recents list and the files are untouched */
  unstarPaths(paths: string[]): Promise<void>
  /** reveal the file in Finder / Explorer */
  revealPath(path: string): Promise<void>
  /** rename the file on disk (same directory) and update the recent list */
  renameFile(path: string, newName: string): Promise<RenameResult>
  /** copy the file next to itself (localized "copy" suffix before .ext) and record it as recent */
  duplicateFile(path: string): Promise<void>
  /** move files to the trash and drop them from the recent list */
  deleteFiles(paths: string[]): Promise<void>
  /** open the OS trash, where deleted files can be restored */
  openTrash(): Promise<void>
  /** the tree roots: the default save folder first, then the folders the user added */
  folderRoots(): Promise<FolderRoot[]>
  /** directory picker; the chosen folder joins the tree in place (nothing is copied or moved) */
  addFolderRoot(): Promise<FolderRoot | null>
  /** OS paths dropped on the Folders panel: folders join the tree, documents open */
  dropFolderRoots(paths: string[]): Promise<FolderRoot[]>
  /** take an added folder off the list; the disk is untouched */
  removeFolderRoot(path: string): Promise<void>
  /** absolute path of a File from an OS drag (Electron webUtils) */
  pathForFile(file: File): string
  /** one level of the tree: sub-folders + supported files directly inside `dir` */
  listFolder(dir: string): Promise<FolderListing>
  /** create `parent/name`; resolves to the new path */
  createFolder(parent: string, name: string): Promise<RenameResult>
  /** rename a folder in place (files inside keep their recents/stars/chat history) */
  renameFolder(dir: string, newName: string): Promise<RenameResult>
  /** move files and/or folders into `targetDir` */
  movePaths(paths: string[], targetDir: string, onConflict: MoveConflictPolicy): Promise<MoveResult>
  /** move a folder (and everything inside) to the trash */
  deleteFolder(dir: string): Promise<void>
  /** a folder under the root changed on disk (created/renamed/deleted/moved, from anywhere) */
  onFolderChanged(handler: (dirs: string[]) => void): () => void
  /** current UI language (persisted in userData/app-settings.json) */
  getLanguage(): Promise<UiLanguage>
  /** switch + persist the UI language; main rebuilds its menus to match */
  setLanguage(lang: UiLanguage): Promise<void>
  /** current update channel (persisted in userData/app-settings.json; default 'stable') */
  getUpdateChannel(): Promise<UpdateChannel>
  /** switch + persist the update channel; triggers an immediate update check */
  setUpdateChannel(channel: UpdateChannel): Promise<void>
  /** whether the launch and periodic background update checks run (default on) */
  getAutoUpdateCheck(): Promise<boolean>
  setAutoUpdateCheck(on: boolean): Promise<void>
  /** background checks download quietly and install on quit instead of showing the card (default off) */
  getSilentInstallUpdate(): Promise<boolean>
  setSilentInstallUpdate(on: boolean): Promise<void>
  /** version the user asked to skip (persisted in app-settings.json; exact version only) */
  getSkippedUpdateVersion(): Promise<string | null>
  /** persist (or clear with null) the skipped update version */
  setSkippedUpdateVersion(version: string | null): Promise<void>
  /** EasyOffice account status (gsk login state; to be upgraded to a signup/account system later) */
  accountStatus(): Promise<AccountStatus>
  /** start EasyOffice login (opens the browser; accountStatus flips to logged-in on completion); returns whether the launch succeeded */
  accountLogin(): Promise<boolean>
  /** progress events for the login started via accountLogin; returns an unsubscribe */
  onAccountLogin(handler: (ev: AccountLoginEvent) => void): () => void
  /** a tab asked for the settings modal (composer model chip → AI Model section) */
  onOpenSettings(handler: (target: { section: string }) => void): () => void
  /** environment summary shown inside the feedback dialog before submitting */
  getFeedbackContext(): Promise<FeedbackContext>
  /** submit a problem report (anonymous or linked to the signed-in account server-side) */
  submitFeedback(input: FeedbackInput): Promise<FeedbackResult>
  /** main asks the Home renderer to open the feedback dialog (menu or crash prompt) */
  onOpenFeedback(handler: (target: FeedbackTarget) => void): () => void
  /** re-open the pending login auth URL in the default browser (rescue when auto-open failed) */
  openLoginUrl(): Promise<void>
  /** log out (clears the saved API key; the login state is shared globally with the gsk CLI) */
  accountLogout(): Promise<void>
  /** app version (from package.json / electron app.getVersion) */
  getAppVersion(): Promise<string>
  /** live updater state (null until an update was first seen); Settings → About */
  getUpdateState(): Promise<UpdateUiState | null>
  /** re-open the (minimized) update dialog; a not-yet-started download also starts */
  openUpdateDialog(): Promise<boolean>
  onUpdateStateChanged(handler: (state: UpdateUiState) => void): () => void
  /** whether the first-run onboarding has been completed or skipped (persisted in userData/app-settings.json) */

  /** mark onboarding done; analytics remains enabled unless separately opted out */
  /** current UI theme preference (persisted in userData/app-settings.json) */
  getTheme(): Promise<UiTheme>
  /** switch + persist the UI theme; broadcasts 'app:theme-changed' to all web contents */
  setTheme(theme: UiTheme): Promise<void>
  /** current document page theme preference (easyoffice#1811, persisted in userData/app-settings.json) */
  getDocumentTheme(): Promise<DocTheme>
  /** switch + persist the document page theme; broadcasts 'app:document-theme-changed' to all web contents */
  setDocumentTheme(theme: DocTheme): Promise<void>
  /** app-wide measurement unit (rulers and length fields in every editor); explicit = picked, not the region default */
  getMeasurementUnit(): Promise<MeasurementUnitState>
  /** persist the unit (null = follow the UI language); broadcasts 'app:measurement-unit-changed' to all web contents */
  setMeasurementUnit(unit: MeasurementUnit | null): Promise<MeasurementUnitState>
  /** AutoSave default applied by every editor window (persisted in userData/app-settings.json) */
  getAutoSaveDefault(): Promise<AutoSaveDefault>
  /** persist the AutoSave default; broadcasts 'app:auto-save-default-changed' to all web contents */
  setAutoSaveDefault(on: boolean): Promise<void>
  /** the ceiling a delimited import (a .csv/.tsv opened as a workbook) may reach, in MB */
  getCsvImportLimit(): Promise<number>
  /** persist that ceiling; the editors take it at once */
  setCsvImportLimit(mb: number): Promise<void>
  /** whether long-idle background tabs release their renderer once many are open (default on) */
  getTabSleepEnabled(): Promise<boolean>
  setTabSleepEnabled(on: boolean): Promise<void>
  /** whether the documents open at the last close reopen at launch (default off) */
  getRestoreLastSession(): Promise<boolean>
  setRestoreLastSession(on: boolean): Promise<void>
  /** folders excluded from recents, search and session restore (easyoffice#2844) */
  getExcludedFolders(): Promise<string[]>
  setExcludedFolders(paths: string[]): Promise<string[]>
  /** a directory picker for the exclusion editor; no side effects */
  pickExcludedFolder(): Promise<string | null>
  /** current local MCP server state (running/enabled/port/url) */
  getMcpStatus(): Promise<McpStatus>
  /** enable/disable the MCP server and/or change its port/background/logging; applies and persists, returns the new state */
  setMcpSettings(patch: {
    enabled?: boolean
    port?: number
    background?: boolean
    logging?: boolean
  }): Promise<McpStatus>
  /** last MCP log lines (empty when logging has never been on) */
  getMcpLogs(): Promise<string[]>
  /** truncate the MCP log file */
  clearMcpLogs(): Promise<void>
  /** reveal the MCP log file in the file manager (created empty when missing) */
  openMcpLogFile(): Promise<void>
  /** whether anonymous usage statistics are enabled (default true in official builds) */
  getAnalyticsEnabled(): Promise<boolean>
  /** persist an explicit analytics opt-in or opt-out */
  setAnalyticsEnabled(enabled: boolean): Promise<boolean>
  /** name on comments and tracked changes; `value` is the stored override ('' = use `fallback`, the OS account) */
  getAuthorName(): Promise<AuthorNameSetting>
  getLegacyImportPrompt(): Promise<boolean>
  setLegacyImportPrompt(prompt: boolean): Promise<boolean>
  /** Settings → General default zoom for PDFs without a remembered position */
  getPdfDefaultZoom(): Promise<PdfDefaultZoom>
  setPdfDefaultZoom(zoom: PdfDefaultZoom): Promise<PdfDefaultZoom>
  /** persist; broadcasts 'app:author-name-changed' (the effective name) to all web contents */
  setAuthorName(value: string): Promise<AuthorNameSetting>
  /** AI panel text size + chat-input spellcheck (persisted in userData/app-settings.json) */
  getAiPanelPrefs(): Promise<AiPanelPrefs>
  /** merge + persist; broadcasts 'app:ai-panel-prefs-changed' to all web contents */
  setAiPanelPrefs(patch: Partial<AiPanelPrefs>): Promise<AiPanelPrefs>
  /** effective default save folder for new/untitled files (configured in userData/app-settings.json, falls back to <Documents>/EasyOffice) */
  getDefaultSaveDir(): Promise<string>
  /** directory picker to change the default save folder; resolves to the new folder, or null when canceled or the pick was unusable */
  pickDefaultSaveDir(): Promise<string | null>
  /** who opens .docx/.xlsx/.pptx today (Settings → General "default app" row) */
  getDefaultAppStatus(): Promise<DefaultAppStatus>
  /** claim the Office types (mac/linux) or open the system Default Apps page (win); resolves to the refreshed status */
  setDefaultApp(): Promise<DefaultAppStatus>
  /** theme switched anywhere (broadcast from the main process) */
  onThemeChanged(handler: (theme: UiTheme) => void): () => void
  /** document page theme switched anywhere (broadcast from the main process) */
  onDocumentThemeChanged(handler: (theme: DocTheme) => void): () => void
  /** open the credit-usage page in the default browser */
  openCreditUsage(): Promise<void>
  /** open the public GitHub repository in the default browser */
  /** open an https page in the system browser (API-key signup pages); false when refused */
  openExternalLink(url: string): Promise<boolean>
  openGitHubRepo(): Promise<void>
  /** current stargazer count of the public repo (null while offline / rate-limited) */
  githubStars(): Promise<number | null>
  /** whether the one-time "star us" prompt should show now (show:true also counts as shown);
   * docOpens personalizes the card copy ("you've opened N documents") */
  starPromptShouldShow(): Promise<StarPromptShow>
  /** user reacted to the star prompt; 'starred' resolves it permanently */
  starPromptAction(action: StarPromptAction): Promise<void>
  /** locally stored full cloud project list (instant; null when no store or logged out) */
  cloudProjectsCached(): Promise<CloudProjectsSnapshot | null>
  /** sync the full list from EasyOffice and return it (1 request when nothing changed); null when the sync failed */
  cloudProjectsSync(): Promise<CloudProjectsSnapshot | null>
  /** open a cloud project (relative '/agents?id=...' URL) in the default browser */
  openCloudProject(projectUrl: string): Promise<void>
  /** AI settings (userData/ai-settings.json, shared by every editor); the easyoffice key never appears here */
  getAiSettings(): Promise<AiSettings>
  /** persist AI settings; every renderer gets ai:settings-changed and re-reads */
  setAiSettings(settings: AiSettings): Promise<void>
  /** ai-settings.json was rewritten by any renderer (composer model chip, another window) */
  onAiSettingsChanged(handler: () => void): () => void
  /** 免费 Token 目录（官网数据，启动/打开页面/刷新时拉取，缓存离线兜底） */
  getFreeTokenCatalog(refresh?: boolean): Promise<FreeTokenCatalogSnapshot>
  /** 本机免费池已接入的提供方（只返回脱敏提示，不返回密钥） */
  getFreeTokenStatus(): Promise<FreeTokenPoolStatus>
  /** 验证并接入一个提供方的密钥（验证通过才落盘，密钥加密保存、不上传） */
  saveFreeTokenKey(providerId: string, apiKey: string): Promise<FreeTokenActionResult>
  /** persist the key locally without validating or connecting it */
  saveFreeTokenKeyOnly(providerId: string, apiKey: string): Promise<FreeTokenActionResult>
  /** 从本机免费池移除一个提供方的密钥 */
  removeFreeTokenKey(providerId: string): Promise<FreeTokenActionResult>
  /** 打开目录里该提供方的领取页/官网/登录页（只允许 https 链接） */
  openFreeTokenLink(providerId: string, kind: FreeTokenLinkKind): Promise<boolean>
  /** 把「免费模型（自动）」设为当前对话/编辑器使用的模型（用户主动点击） */
  activateFreeTokenEndpoint(): Promise<FreeTokenActionResult>
  /** 探测各提供方基址在当前网络是否可达（主进程发请求，短超时，缓存 5 分钟） */
  probeFreeTokenProviders(force?: boolean): Promise<FreeTokenReachabilityMap>
  /** 注册用户的云文件：容量、文件列表（存储地址显示为云存储，实际在腾讯云 COS 私有桶） */
  getServiceFiles(): Promise<ServiceFilesSnapshot>
  /** 选择本地文件并上传到云存储（服务端校验单次上限与免费容量） */
  uploadServiceFile(): Promise<ServiceFileUploadResult>
  /** 获取私有桶短期签名地址并在系统浏览器打开 */
  downloadServiceFile(fileId: string): Promise<ServiceFileActionResult>
  /** 从云存储删除文件记录与对象 */
  removeServiceFile(fileId: string): Promise<ServiceFileActionResult>
  /** 官网服务账号登录态（永不过期，除非主动退出） */
  getServiceAuthStatus(): Promise<ServiceAuthSnapshot>
  /** 邮箱 + 密码登录（首次使用请先注册） */
  serviceLogin(email: string, password: string): Promise<ServiceAuthResult>
  /** 邮箱 + 密码注册并自动登录 */
  serviceRegister(email: string, password: string): Promise<ServiceAuthResult>
  /** 退出登录并删除本机会话 */
  serviceLogout(): Promise<ServiceAuthResult>
  /** 服务器 API 模型状态（在线开关、LLM/图片模型名、余额、微信支付是否可用） */
  getServerAiStatus(): Promise<import('./server-ai-api').ServerAiModelsSnapshot>
  getCachedServerAiStatus(): Promise<import('./server-ai-api').ServerAiModelsSnapshot>
  /** 当前用户余额、充值与调用流水 */
  getServerBilling(): Promise<import('./server-ai-api').ServerBillingSummary>
  /** 创建微信充值订单（返回二维码内容） */
  createWechatRecharge(
    amountYuan: number,
  ): Promise<import('./server-ai-api').WechatRechargeOrderResult>
  /** 查询微信充值订单状态 */
  getWechatRechargeStatus(
    orderId: string,
  ): Promise<import('./server-ai-api').WechatRechargeStatusResult>
  /** 发送密码找回验证码（邮箱不存在也返回通用成功） */
  serviceRequestPasswordReset(email: string): Promise<ServiceAuthResult>
  /** 校验找回验证码（不消费），成功后进入设置新密码步骤 */
  serviceVerifyPasswordReset(email: string, code: string): Promise<ServiceAuthResult>
  /** 校验验证码并重置密码；成功后自动保存新会话 */
  serviceConfirmPasswordReset(
    email: string,
    code: string,
    password: string,
  ): Promise<ServiceAuthResult>
  /** 官网工作组管理（需先在「云文件」登录官网账号） */
  getServiceGroups(): Promise<ServiceGroupList>
  createServiceGroup(name: string, lanVisible?: boolean): Promise<ServiceGroupResult>
  updateServiceGroup(id: string, patch: ServiceGroupUpdate): Promise<ServiceGroupResult>
  deleteServiceGroup(id: string): Promise<ServiceGroupResult>
  addServiceGroupMember(groupId: string, email: string, role: string): Promise<ServiceGroupResult>
  setServiceGroupMemberRole(
    groupId: string,
    userId: string,
    role: string,
  ): Promise<ServiceGroupResult>
  removeServiceGroupMember(groupId: string, userId: string): Promise<ServiceGroupResult>
  /** 联系人（官网账号） */
  getContacts(): Promise<ContactOverviewResult>
  sendContactRequest(email: string, message?: string): Promise<ContactActionResult>
  acceptContactRequest(id: string): Promise<ContactActionResult>
  rejectContactRequest(id: string): Promise<ContactActionResult>
  removeContact(userId: string): Promise<ContactActionResult>
  /** 联系人可见的共享 LLM 目录 */
  getLlmShares(): Promise<LlmShareListResult>
  createLlmShare(input: LlmShareInput): Promise<ContactActionResult>
  updateLlmShare(id: string, patch: LlmSharePatch): Promise<ContactActionResult>
  deleteLlmShare(id: string): Promise<ContactActionResult>
  /** 查看某联系人对我可见的共享 LLM 清单 */
  getContactShares(contactUserId: string): Promise<ContactSharesResult>
  /** 局域网文件传输：打开/关闭本机 HTTP 服务（仅传输面板打开期间运行） */
  startFileTransfer(): Promise<TransferSnapshot>
  stopFileTransfer(): Promise<TransferSnapshot>
  getFileTransferState(): Promise<TransferSnapshot>
  /** 重新从官网同步当前登录账号与工作组 */
  refreshFileTransferAccount(): Promise<TransferSnapshot>
  /** 选择本机文件加入“发送到手机”列表 */
  pickFileTransferFiles(scope?: TransferShareScope): Promise<TransferSnapshot>
  /** 把拖入面板的本机文件路径加入“发送到手机”列表 */
  addFileTransferPaths(paths: string[], scope?: TransferShareScope): Promise<TransferSnapshot>
  removeFileTransferOutbox(id: string): Promise<TransferSnapshot>
  /** 在文件管理器中打开接收文件夹 */
  openFileTransferDir(): Promise<boolean>
  /** 在文件管理器中显示某个接收到的文件 */
  revealFileTransferReceived(id: string): Promise<void>
  /** 下载其他局域网设备共享的文件到接收文件夹 */
  downloadFileTransferShare(nodeId: string, shareId: string): Promise<TransferDownloadResult>
  /** provider catalog with each fixed endpoint's default base URL (empty for easyoffice/custom) */
  getAiProviders(): AiCatalogEntry[]
  /** live Codex model catalog discovered through the current or overridden app-server */
  getCodexModels(cliPath?: string): Promise<CodexModelCatalog>
  /** live model list advertised by a user-hosted endpoint, probed on the route its declared protocol speaks; empty when it cannot answer */
  getCustomModels(
    baseUrl: string,
    apiKey?: string,
    api?: AiCustomProtocol,
  ): Promise<CodexModelCatalog>
  /** one-shot round trip against the given (possibly unsaved) settings — the settings-UI connection test */
  testAiSettings(settings: AiSettings): Promise<AiChatResponse>
  /** image generation / media analysis provider catalog */
  getAiMediaProviders(): AiMediaProviderMeta[]
  /** speech-input model catalog with each row's on-disk state */
  getVoiceCatalog(): Promise<VoiceCatalogSnapshot>
  /** download one catalog model (archive + extract + prune); resolves with its state */
  voiceDownload(modelId: string, source?: 'auto' | 'github' | 'cn'): Promise<VoiceModelState>
  /** abort an in-flight download for one model */
  voiceCancel(modelId: string): Promise<void>
  /** re-check one model's files on disk */
  voiceVerifyModel(modelId: string): Promise<VoiceModelState | null>
  /** remove one model from disk (clears the saved selection when it was current) */
  voiceDeleteModel(modelId: string): Promise<VoiceModelState>
  /** copy a folder the user already has into the model directory; null when cancelled */
  voiceImportModel(modelId: string): Promise<VoiceModelState | null>
  /** open the model directory in the file manager */
  openVoiceModelDir(): Promise<void>
  /** run one recorded take through the configured engine (mic button + settings test) */
  voiceTranscribe(audio: VoiceTranscribeAudio): Promise<VoiceTranscribeResult>
  /** start a live dictation session on the local streaming model */
  voiceStreamStart(settings?: AiSettings): Promise<VoiceStreamStartResult>
  /** push 16 kHz samples; returns the partial text and/or a finished sentence */
  voiceStreamPush(
    sessionId: string,
    pcm: Float32Array,
    sampleRate: number,
  ): Promise<VoiceStreamPushResult>
  /** flush the last sentence and close the session */
  voiceStreamStop(sessionId: string): Promise<VoiceStreamStopResult>
  voiceStreamCancel(sessionId: string): Promise<void>
  /** local target-speaker gate: read enrollment state, add one voice sample, or clear it */
  voiceprintStatus(): Promise<VoiceprintStatus>
  voiceprintAdd(pcm: Float32Array, sampleRate: number): Promise<VoiceprintAddResult>
  voiceprintClear(): Promise<VoiceprintStatus>
  /** download / extract progress for every open settings window */
  onVoiceProgress(handler: (progress: VoiceProgress) => void): () => void
  /** credential check for a (possibly unsaved) media provider; easyoffice reports the gsk login state */
  testAiMediaSettings(input: {
    provider: AiMediaProviderId
    config: AiMediaProviderConfig
  }): Promise<{ ok: boolean; error?: string }>
  /** web search provider catalog */
  getAiSearchProviders(): AiSearchProviderMeta[]
  /** one minimal query against the given key (easyoffice reports the gsk login state) */
  testAiSearchSettings(input: {
    provider: AiSearchProviderId
    apiKey: string
  }): Promise<{ ok: boolean; error?: string }>
}

export interface AiCatalogEntry extends AiProviderMeta {
  /** default endpoint for fixed-endpoint providers ('' = model-dependent or user-supplied) */
  defaultBaseUrl: string
}

/** 'starred' = went to GitHub or said "already starred" (never prompt again);
 * 'later' = dismissed this time (already counted as shown by the query) */
export type StarPromptAction = 'starred' | 'later'

/** answer to starPromptShouldShow */
export interface StarPromptShow {
  show: boolean
  /** lifetime documents opened — drives the personalized card title */
  docOpens: number
}

export type CloudProjectKind = 'docs' | 'sheets' | 'slides'

/** a EasyOffice web project shown in the home cloud section */
export interface CloudProjectEntry {
  projectId: string
  title: string
  /** module kind derived from the API project type ('docs_agent' → 'docs') */
  kind: CloudProjectKind | 'other'
  /** creation time, ms since epoch (0 when unparsable) */
  ctimeMs: number
  /** relative easyoffice.top URL ('/agents?id=...') */
  projectUrl: string
}

/** full local copy of the cloud project list; filtering/paging are client-side */
export interface CloudProjectsSnapshot {
  /** false when gsk is unavailable (CLI missing or not logged in) */
  available: boolean
  /** all projects, newest first */
  projects: CloudProjectEntry[]
  /** ms epoch of the last successful sync (0 when never synced) */
  syncedAt: number
}

export interface AccountStatus {
  /** gsk is installed and logged in */
  loggedIn: boolean
  email?: string
  /** remaining EasyOffice credits (absent when the balance query failed) */
  creditBalance?: number
}

/** login flow progress pushed from main (gsk login CLI output) */
export interface AccountLoginEvent {
  phase: 'launched' | 'url' | 'success' | 'error'
  url?: string
  expiresInSec?: number
  /** 'network' | 'expired' | raw CLI error text */
  error?: string
}

export interface RenameResult {
  ok: boolean
  /** the new absolute path when ok */
  path?: string
  error?: string
}

export interface NewFileOpts {
  /** folder the new file's first save should land in (defaults to the save folder root) */
  dir?: string
}

// ── Folder tree (home "Folders" panel: the default save folder plus any folder the user added) ──

export interface FolderRoot {
  path: string
  /** folder name shown on the root row */
  name: string
  /** false when the folder does not exist and cannot be created, or is read-only */
  usable: boolean
  /** the folder exists and can be listed (a read-only or unplugged root is still shown) */
  readable: boolean
  /** an added folder: can be taken off the list; the default save folder cannot */
  removable: boolean
}

export interface FolderEntry {
  path: string
  name: string
  mtimeMs: number
  /** whether it contains at least one visible sub-folder (drives the expand chevron) */
  hasSubfolders: boolean
}

/** a document file listed by the tree (same shape as the home recents rows) */
export interface FileEntry {
  path: string
  name: string
  /** lowercased extension without the dot */
  ext: string
  mtimeMs: number
  sizeBytes: number
  starred: boolean
  /** the path failed to stat */
  missing?: boolean
}

export interface FolderListing {
  dir: string
  folders: FolderEntry[]
  /** supported document files directly inside `dir`, newest first */
  files: FileEntry[]
  /** the directory could not be read (deleted or moved outside the app) */
  missing?: boolean
}

/** what to do when a moved item's name already exists in the target */
export type MoveConflictPolicy = 'ask' | 'replace' | 'keepBoth' | 'skip'

export interface MoveResult {
  /** old path → new path for everything that moved */
  moved: Array<{ from: string; to: string }>
  /** items skipped because the name exists in the target (policy 'ask'/'skip') */
  conflicts: string[]
  /** items that failed for another reason */
  failed: Array<{ path: string; error: string }>
}

export const HOME_CHANNELS = {
  openHelp: 'home:open-help',
  recents: 'home:recents',
  searchFiles: 'home:search-files',
  readLocalFile: 'home:read-local-file',
  readAudioFile: 'home:read-audio-file',
  analyzeMediaFile: 'home:analyze-media-file',
  aiMediaModels: 'home:ai-media-models',
  aiGenerateImage: 'home:ai-generate-image',
  aiGenerateVideo: 'home:ai-generate-video',
  aiCancelMediaGeneration: 'home:ai-cancel-media-generation',
  viewDocument: 'home:view-document',
  runJs: 'home:run-js',
  planGet: 'home:plan-get',
  planSave: 'home:plan-save',
  reminderList: 'home:reminder-list',
  reminderAdd: 'home:reminder-add',
  reminderCancel: 'home:reminder-cancel',
  reminderChanged: 'home:reminder-changed',
  assistantSettingsGet: 'home:assistant-settings-get',
  assistantSettingsSet: 'home:assistant-settings-set',
  runLocalCommand: 'home:run-local-command',
  memoryList: 'home:memory-list',
  memoryAdd: 'home:memory-add',
  memoryUpdate: 'home:memory-update',
  memoryDelete: 'home:memory-delete',
  memorySearch: 'home:memory-search',
  writeFile: 'home:write-file',
  editFile: 'home:edit-file',
  copyFile: 'home:copy-file',
  skillResources: 'ai:skill-resources',
  readSkillResource: 'ai:skill-resource',
  mcpSnapshot: 'home:mcp-snapshot',
  mcpRefresh: 'home:mcp-refresh',
  mcpGetConfig: 'home:mcp-get-config',
  mcpSaveConfig: 'home:mcp-save-config',
  mcpCallTool: 'home:mcp-call-tool',
  mcpConfirm: 'home:mcp-confirm',
  dshPluginsSnapshot: 'home:dsh-plugins-snapshot',
  dshPluginRefresh: 'home:dsh-plugin-refresh',
  dshPluginInstall: 'home:dsh-plugin-install',
  dshPluginUninstall: 'home:dsh-plugin-uninstall',
  dshPluginSetEnabled: 'home:dsh-plugin-set-enabled',
  dshPluginSetConfig: 'home:dsh-plugin-set-config',
  dshPluginLogs: 'home:dsh-plugin-logs',
  dshPluginCallTool: 'home:dsh-plugin-call-tool',
  rerankSearch: 'home:rerank-search',
  getFileSearchSettings: 'home:get-file-search-settings',
  setFileSearchSettings: 'home:set-file-search-settings',
  testFileSearchRerank: 'home:test-file-search-rerank',
  starred: 'home:starred',
  statPaths: 'home:stat-paths',
  toggleStar: 'home:toggle-star',
  unstarPaths: 'home:unstar-paths',
  starredGroups: 'home:starred-groups',
  setStarredGroup: 'home:set-starred-group',
  openPath: 'home:open-path',
  browse: 'home:browse',
  newDoc: 'home:new-doc',
  newSheet: 'home:new-sheet',
  newSlide: 'home:new-slide',
  newMarkdown: 'home:new-markdown',
  newHtml: 'home:new-html',
  newImage: 'home:new-image',
  newPdf: 'home:new-pdf',
  removeRecent: 'home:remove-recent',
  revealPath: 'home:reveal-path',
  renameFile: 'home:rename-file',
  duplicateFile: 'home:duplicate-file',
  deleteFiles: 'home:delete-files',
  openTrash: 'home:open-trash',
  folderRoots: 'home:folder-roots',
  addFolderRoot: 'home:folder-root-add',
  dropFolderRoots: 'home:folder-root-drop',
  removeFolderRoot: 'home:folder-root-remove',
  listFolder: 'home:folder-list',
  createFolder: 'home:folder-create',
  renameFolder: 'home:folder-rename',
  movePaths: 'home:move-paths',
  deleteFolder: 'home:folder-delete',
  folderChanged: 'home:folder-changed',
  getLanguage: 'home:get-language',
  setLanguage: 'home:set-language',
  getUpdateChannel: 'home:get-update-channel',
  setUpdateChannel: 'home:set-update-channel',
  getAutoUpdateCheck: 'home:get-auto-update-check',
  setAutoUpdateCheck: 'home:set-auto-update-check',
  getSilentInstallUpdate: 'home:get-silent-install-update',
  setSilentInstallUpdate: 'home:set-silent-install-update',
  getSkippedUpdateVersion: 'home:get-skipped-update-version',
  setSkippedUpdateVersion: 'home:set-skipped-update-version',
  accountStatus: 'home:account-status',
  accountLogin: 'home:account-login',
  accountLoginEvent: 'home:account-login-event',
  openSettings: 'home:open-settings',
  accountLoginOpenUrl: 'home:account-login-open-url',
  accountLogout: 'home:account-logout',
  getAppVersion: 'home:get-app-version',
  getTheme: 'home:get-theme',
  setTheme: 'home:set-theme',
  getDocumentTheme: 'home:get-document-theme',
  setDocumentTheme: 'home:set-document-theme',
  getAutoSaveDefault: 'home:get-auto-save-default',
  setAutoSaveDefault: 'home:set-auto-save-default',
  getCsvImportLimit: 'home:get-csv-import-limit',
  setCsvImportLimit: 'home:set-csv-import-limit',
  getTabSleepEnabled: 'home:get-tab-sleep-enabled',
  setTabSleepEnabled: 'home:set-tab-sleep-enabled',
  getRestoreLastSession: 'home:get-restore-last-session',
  setRestoreLastSession: 'home:set-restore-last-session',
  getExcludedFolders: 'home:get-excluded-folders',
  setExcludedFolders: 'home:set-excluded-folders',
  pickExcludedFolder: 'home:pick-excluded-folder',
  getMcpStatus: 'home:get-mcp-status',
  setMcpSettings: 'home:set-mcp-settings',
  getMcpLogs: 'home:get-mcp-logs',
  clearMcpLogs: 'home:clear-mcp-logs',
  openMcpLogFile: 'home:open-mcp-log-file',
  getAnalyticsEnabled: 'home:get-analytics-enabled',
  setAnalyticsEnabled: 'home:set-analytics-enabled',
  getAuthorName: 'home:get-author-name',
  getLegacyImportPrompt: 'home:get-legacy-import-prompt',
  setLegacyImportPrompt: 'home:set-legacy-import-prompt',
  getPdfDefaultZoom: 'home:get-pdf-default-zoom',
  setPdfDefaultZoom: 'home:set-pdf-default-zoom',
  setAuthorName: 'home:set-author-name',
  getAiPanelPrefs: 'home:get-ai-panel-prefs',
  setAiPanelPrefs: 'home:set-ai-panel-prefs',
  voiceCatalog: 'home:voice-catalog',
  voiceDownload: 'home:voice-download',
  voiceCancel: 'home:voice-cancel',
  voiceVerify: 'home:voice-verify',
  voiceDelete: 'home:voice-delete',
  voiceImport: 'home:voice-import',
  voiceOpenDir: 'home:voice-open-dir',
  voiceTranscribe: 'home:voice-transcribe',
  voiceProgress: 'home:voice-progress',
  voiceStreamStart: 'home:voice-stream-start',
  voiceStreamPush: 'home:voice-stream-push',
  voiceStreamStop: 'home:voice-stream-stop',
  voiceStreamCancel: 'home:voice-stream-cancel',
  voiceprintStatus: 'home:voiceprint-status',
  voiceprintAdd: 'home:voiceprint-add',
  voiceprintClear: 'home:voiceprint-clear',
  getDefaultSaveDir: 'home:get-default-save-dir',
  getDefaultAppStatus: 'home:get-default-app-status',
  setDefaultApp: 'home:set-default-app',
  pickDefaultSaveDir: 'home:pick-default-save-dir',
  openCreditUsage: 'home:open-credit-usage',
  openGitHubRepo: 'home:open-github-repo',
  githubStars: 'home:github-stars',
  starPromptShouldShow: 'home:star-prompt-should-show',
  starPromptAction: 'home:star-prompt-action',
  cloudProjects: 'home:cloud-projects',
  cloudProjectsCached: 'home:cloud-projects-cached',
  openCloudProject: 'home:open-cloud-project',
} as const
