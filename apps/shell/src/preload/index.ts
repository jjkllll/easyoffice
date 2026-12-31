import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { createMacroBridge } from '../../../../packages/macros/src/preload'
import {
  MEASUREMENT_UNIT_CHANNELS,
  isMeasurementUnit,
  isMeasurementUnitState,
} from '@easyoffice/ui/measurement'
import {
  AI_MEDIA_PROVIDERS,
  AI_PROVIDERS,
  AI_SEARCH_PROVIDERS,
  getProviderAdapter,
} from '@easyoffice/ai-provider/browser'
import type { AiSettings, CodexModelCatalog } from '@easyoffice/ai-provider/browser'
import { installDropOpenBridge } from '@easyoffice/electron-utils/drop-open'
import type { UpdateUiState } from '../shared/update-api'
import { FEEDBACK_CHANNELS } from '../shared/feedback-api'
import type { FeedbackContext, FeedbackResult, FeedbackTarget } from '../shared/feedback-api'
import { FREE_TOKEN_CHANNELS } from '../shared/free-tokens-api'
import { SERVICE_FILE_CHANNELS } from '../shared/service-files-api'
import { FILE_TRANSFER_CHANNELS } from '../shared/file-transfer-api'
import type {
  TransferDownloadResult,
  TransferShareScope,
  TransferSnapshot,
} from '../shared/file-transfer-api'
import { SERVICE_AUTH_CHANNELS } from '../shared/service-auth-api'
import { SERVER_AI_CHANNELS } from '../shared/server-ai-api'
import { SERVICE_GROUP_CHANNELS } from '../shared/service-groups-api'
import type {
  ServiceGroupList,
  ServiceGroupResult,
  ServiceGroupUpdate,
} from '../shared/service-groups-api'
import { SERVICE_CONTACT_CHANNELS } from '../shared/service-contacts-api'
import type {
  ContactActionResult,
  ContactOverviewResult,
  ContactSharesResult,
  LlmShareInput,
  LlmShareListResult,
  LlmSharePatch,
} from '../shared/service-contacts-api'
import type { ServiceAuthResult, ServiceAuthSnapshot } from '../shared/service-auth-api'
import type {
  ServiceFileActionResult,
  ServiceFilesSnapshot,
  ServiceFileUploadResult,
} from '../shared/service-files-api'
import type {
  FreeTokenActionResult,
  FreeTokenCatalogSnapshot,
  FreeTokenLinkKind,
  FreeTokenPoolStatus,
  FreeTokenReachabilityMap,
} from '../shared/free-tokens-api'
import { normalizeAiPanelPrefs } from '@easyoffice/ui/ai-panel-prefs'
import type {
  AccountLoginEvent,
  AccountStatus,
  CloudProjectsSnapshot,
  DefaultAppStatus,
  FolderListing,
  FolderRoot,
  MoveResult,
  AuthorNameSetting,
  HomeApi,
  RecentEntry,
  RecentPage,
  RenameResult,
  UiLanguage,
  FileSearchPage,
  FileSearchRerank,
  FileSearchSettings,
  VoiceCatalogSnapshot,
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceprintAddResult,
  VoiceprintStatus,
  VoiceModelState,
  VoiceProgress,
  VoiceTranscribeResult,
} from '../shared/home-api'
import type { ProjectApi } from '@easyoffice/project-store'
import { HOME_CHANNELS } from '../shared/home-api'
import { INTEGRATIONS_CHANNELS } from '../shared/integrations-api'
import type {
  IntegrationsApi,
  IntegrationsStatus,
  LegacySweepResult,
  SkillInstallState,
} from '../shared/integrations-api'
import type { FoundSkill, RecommendedSkill } from '../shared/found-skill'
import type { TabsApi, TabSummary } from '../shared/tabs-api'
import { TABS_CHANNELS } from '../shared/tabs-api'

const UI_LANGUAGES: readonly UiLanguage[] = [
  'zh',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'th',
  'id',
  'ru',
  'ar',
  'pt',
  'it',
  'pl',
  'cs',
  'nl',
  'ms',
  'he',
  'hi',
  'zh-TW',
  'vi',
  'tr',
  'hu',
]

function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.includes(value as UiLanguage)
}

const EMPTY_PAGE: RecentPage = { entries: [], total: 0, totalAll: 0 }

function asRecentPage(result: unknown): RecentPage {
  if (result && typeof result === 'object' && Array.isArray((result as RecentPage).entries)) {
    return result as RecentPage
  }
  return EMPTY_PAGE
}

const EMPTY_SEARCH: FileSearchPage = {
  hits: [],
  total: 0,
  index: { indexed: 0, pending: 0, scanning: false },
}

function asSearchPage(result: unknown): FileSearchPage {
  if (result && typeof result === 'object' && Array.isArray((result as FileSearchPage).hits)) {
    return result as FileSearchPage
  }
  return EMPTY_SEARCH
}

function normalizeDefaultAppStatus(result: unknown): DefaultAppStatus {
  const r = (result ?? {}) as Partial<DefaultAppStatus>
  const state = r.state
  return {
    state: state === 'default' || state === 'other' || state === 'unknown' ? state : 'unsupported',
    others: Array.isArray(r.others) ? r.others.filter((x) => typeof x === 'string') : [],
    manualOnly: r.manualOnly === true,
  }
}

function normalizeAuthorNameSetting(result: unknown): AuthorNameSetting {
  const r = (result ?? {}) as Partial<AuthorNameSetting>
  return {
    value: typeof r.value === 'string' ? r.value : '',
    fallback: typeof r.fallback === 'string' ? r.fallback : '',
  }
}

// a Settings request (menu click, Cmd+,) can land before Home has subscribed
const pendingOpenSettings: Array<{ section: string }> = []
ipcRenderer.on(HOME_CHANNELS.openSettings, (_event, target: { section: string }) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.openSettings) === 1) pendingOpenSettings.push(target)
})

// a feedback request (Help menu click or crash prompt) can land before Home has subscribed
const pendingOpenFeedback: FeedbackTarget[] = []
ipcRenderer.on(FEEDBACK_CHANNELS.openFeedback, (_event, target: FeedbackTarget) => {
  if (ipcRenderer.listenerCount(FEEDBACK_CHANNELS.openFeedback) === 1)
    pendingOpenFeedback.push(target)
})

const homeApi: HomeApi = {
  async recents(query) {
    return asRecentPage(await ipcRenderer.invoke(HOME_CHANNELS.recents, query))
  },
  async searchFiles(query) {
    return asSearchPage(await ipcRenderer.invoke(HOME_CHANNELS.searchFiles, query))
  },
  async rerankSearch(query) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.rerankSearch, query)
    return result && typeof result === 'object' && Array.isArray((result as FileSearchRerank).order)
      ? (result as FileSearchRerank)
      : null
  },
  async getFileSearchSettings() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.getFileSearchSettings)) as FileSearchSettings
  },
  async setFileSearchSettings(patch) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.setFileSearchSettings,
      patch,
    )) as FileSearchSettings
  },
  async testFileSearchRerank(input) {
    const raw = ((await ipcRenderer.invoke(HOME_CHANNELS.testFileSearchRerank, input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  async starred(query) {
    return asRecentPage(await ipcRenderer.invoke(HOME_CHANNELS.starred, query))
  },
  async starredGroups() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.starredGroups)
    return Array.isArray(result) ? result.filter((g): g is string => typeof g === 'string') : []
  },
  async setStarredGroup(paths, group) {
    await ipcRenderer.invoke(HOME_CHANNELS.setStarredGroup, paths, group)
  },
  async statPaths(paths) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.statPaths, paths)
    return Array.isArray(result) ? (result as RecentEntry[]) : []
  },
  async toggleStar(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.toggleStar, path)
  },
  async openHelp() {
    await ipcRenderer.invoke(HOME_CHANNELS.openHelp)
  },
  // knowledge-base ask panel (handlers live in the shell main, same process
  // that owns the index and the shared ai:stream registration)
  async kbList() {
    return ipcRenderer.invoke('kb:list')
  },
  async skillsList() {
    return ipcRenderer.invoke('ai:skills-list')
  },
  async skillText(name) {
    return ipcRenderer.invoke('ai:skill-text', name)
  },
  async openSkillsSettings() {
    await ipcRenderer.invoke('ai:open-skills-settings')
  },
  async kbSearch(query) {
    return ipcRenderer.invoke('kb:search', query)
  },
  async readLocalFile(path, offset, maxChars) {
    return ipcRenderer.invoke(HOME_CHANNELS.readLocalFile, { path, offset, maxChars })
  },
  async readAudioFile(path) {
    return ipcRenderer.invoke(HOME_CHANNELS.readAudioFile, { path })
  },
  async analyzeMediaFile(path, requirements) {
    return ipcRenderer.invoke(HOME_CHANNELS.analyzeMediaFile, { path, requirements })
  },
  async aiMediaModels() {
    return ipcRenderer.invoke(HOME_CHANNELS.aiMediaModels)
  },
  async aiGenerateImage(input) {
    return ipcRenderer.invoke(HOME_CHANNELS.aiGenerateImage, input)
  },
  async aiGenerateVideo(input) {
    return ipcRenderer.invoke(HOME_CHANNELS.aiGenerateVideo, input)
  },
  async aiCancelMediaGeneration() {
    await ipcRenderer.invoke(HOME_CHANNELS.aiCancelMediaGeneration)
  },
  async viewDocument(path, options) {
    return ipcRenderer.invoke(HOME_CHANNELS.viewDocument, { path, ...(options ?? {}) })
  },
  async runJs(code, input) {
    return ipcRenderer.invoke(HOME_CHANNELS.runJs, { code, input })
  },
  async listReminders() {
    return ipcRenderer.invoke(HOME_CHANNELS.reminderList)
  },
  async addReminder(request) {
    return ipcRenderer.invoke(HOME_CHANNELS.reminderAdd, request)
  },
  async cancelReminder(id) {
    return ipcRenderer.invoke(HOME_CHANNELS.reminderCancel, { id })
  },
  onRemindersChanged(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.reminderChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.reminderChanged, listener)
  },
  async getAssistantSettings() {
    return ipcRenderer.invoke(HOME_CHANNELS.assistantSettingsGet)
  },
  async setAssistantSettings(patch) {
    return ipcRenderer.invoke(HOME_CHANNELS.assistantSettingsSet, patch)
  },
  async runLocalCommand(request) {
    return ipcRenderer.invoke(HOME_CHANNELS.runLocalCommand, request)
  },
  async getPlan(sessionId) {
    return ipcRenderer.invoke(HOME_CHANNELS.planGet, { sessionId })
  },
  async savePlan(sessionId, items) {
    return ipcRenderer.invoke(HOME_CHANNELS.planSave, { sessionId, items })
  },
  async listMemories() {
    return ipcRenderer.invoke(HOME_CHANNELS.memoryList)
  },
  async rememberMemory(content) {
    return ipcRenderer.invoke(HOME_CHANNELS.memoryAdd, { content })
  },
  async updateMemory(id, content) {
    return ipcRenderer.invoke(HOME_CHANNELS.memoryUpdate, { id, content })
  },
  async forgetMemory(id) {
    return ipcRenderer.invoke(HOME_CHANNELS.memoryDelete, { id })
  },
  async searchMemories(query, limit) {
    return ipcRenderer.invoke(HOME_CHANNELS.memorySearch, { query, limit })
  },
  async writeWorkspaceFile(sessionId, request) {
    return ipcRenderer.invoke(HOME_CHANNELS.writeFile, { sessionId, ...request })
  },
  async editWorkspaceFile(sessionId, request) {
    return ipcRenderer.invoke(HOME_CHANNELS.editFile, { sessionId, ...request })
  },
  async copyWorkspaceFile(sessionId, request) {
    return ipcRenderer.invoke(HOME_CHANNELS.copyFile, { sessionId, ...request })
  },
  async skillResources(name) {
    return ipcRenderer.invoke(HOME_CHANNELS.skillResources, name)
  },
  async readSkillResource(name, path, offset, maxChars) {
    return ipcRenderer.invoke(HOME_CHANNELS.readSkillResource, { name, path, offset, maxChars })
  },
  async mcpSnapshot() {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpSnapshot)
  },
  async mcpRefresh() {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpRefresh)
  },
  async mcpGetConfig() {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpGetConfig)
  },
  async mcpSaveConfig(servers) {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpSaveConfig, { servers })
  },
  async mcpCallTool(name, input) {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpCallTool, { name, input })
  },
  async confirmMcpTool(name, description) {
    return ipcRenderer.invoke(HOME_CHANNELS.mcpConfirm, { name, description })
  },
  async dshPluginsSnapshot() {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginsSnapshot)
  },
  async dshPluginRefresh() {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginRefresh)
  },
  async dshPluginInstall(request) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginInstall, request)
  },
  async dshPluginUninstall(packageName, packageManager, removeSkills) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginUninstall, {
      packageName,
      packageManager,
      removeSkills,
    })
  },
  async dshPluginSetEnabled(packageName, enabled) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginSetEnabled, { packageName, enabled })
  },
  async dshPluginSetConfig(packageName, config) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginSetConfig, { packageName, config })
  },
  async dshPluginLogs(maxChars) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginLogs, { maxChars })
  },
  async dshPluginCallTool(name, input) {
    return ipcRenderer.invoke(HOME_CHANNELS.dshPluginCallTool, { name, input })
  },
  async webSearch(query, maxResults) {
    return ipcRenderer.invoke('ai:web-search', query, maxResults)
  },
  async webFetch(url, maxChars, requirements) {
    return ipcRenderer.invoke('ai:web-fetch', {
      url,
      maxChars,
      ...(typeof requirements === 'string' ? { requirements } : {}),
    })
  },
  async kbSummary() {
    return ipcRenderer.invoke('kb:summary')
  },
  async kbGetSettings() {
    return ipcRenderer.invoke('kb:settings-get')
  },
  async kbSetSettings(patch) {
    return ipcRenderer.invoke('kb:settings-set', patch)
  },
  async kbAddSource(kind) {
    return ipcRenderer.invoke('kb:source-add', kind)
  },
  async kbRemoveSource(id) {
    return ipcRenderer.invoke('kb:source-remove', id)
  },
  async kbStatus() {
    return ipcRenderer.invoke('kb:status')
  },
  async kbDocuments() {
    return ipcRenderer.invoke('kb:documents')
  },
  async kbRefreshIndex() {
    return ipcRenderer.invoke('kb:refresh-index')
  },
  async kbReembedAll() {
    return ipcRenderer.invoke('kb:reembed-all')
  },
  async kbTestEmbedding() {
    return ipcRenderer.invoke('kb:embedding-test')
  },
  async kbInstallEmbeddingModel() {
    return ipcRenderer.invoke('kb:embedding-install')
  },
  async kbExport() {
    return ipcRenderer.invoke('kb:export')
  },
  async kbImport() {
    return ipcRenderer.invoke('kb:import')
  },
  async kbRead(path, offset) {
    return ipcRenderer.invoke('kb:read', { path, offset })
  },
  async kbGrantMention(path) {
    return ipcRenderer.invoke('kb:grant-mention', path)
  },
  async kbCreateDocument(request) {
    return ipcRenderer.invoke('kb:create-document', request)
  },
  async kbCliContext(sessionId) {
    return ipcRenderer.invoke('kb:cli-context', sessionId)
  },
  async kbRunCli(sessionId, request) {
    return ipcRenderer.invoke('kb:run-cli', { sessionId, ...request })
  },
  async pickAttachments() {
    return ipcRenderer.invoke('files:pick')
  },
  async addAttachmentPaths(paths) {
    return ipcRenderer.invoke('files:add', paths)
  },
  async addPastedImage(data, ext) {
    return ipcRenderer.invoke('files:add-pasted-image', data, ext)
  },
  async readAttachment(path, offset, maxChars) {
    return ipcRenderer.invoke('files:read', path, offset, maxChars)
  },
  async readAttachmentImage(path) {
    return ipcRenderer.invoke('files:read-image', path)
  },
  async aiGetSettings() {
    return ipcRenderer.invoke('ai:get-settings')
  },
  async aiStream(request) {
    await ipcRenderer.invoke('ai:stream', request)
  },
  async aiStreamCancel(requestId) {
    await ipcRenderer.invoke('ai:stream-cancel', requestId)
  },
  onAiStream(handler) {
    const listener = (_event: Electron.IpcRendererEvent, chunk: unknown) => handler(chunk as never)
    ipcRenderer.on('ai:stream-chunk', listener)
    return () => ipcRenderer.removeListener('ai:stream-chunk', listener)
  },
  async aiGskStatus() {
    return ipcRenderer.invoke('ai:gsk-status')
  },
  async openPath(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.openPath, path)
  },
  async browse() {
    await ipcRenderer.invoke(HOME_CHANNELS.browse)
  },
  async newDoc(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newDoc, opts)
  },
  async newSheet(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newSheet, opts)
  },
  async newSlide(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newSlide, opts)
  },
  async newMarkdown(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newMarkdown, opts)
  },
  async newHtml(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newHtml, opts)
  },
  async newImage(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newImage, opts)
  },
  async newPdf(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newPdf, opts)
  },
  async removeRecent(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.removeRecent, paths)
  },
  async unstarPaths(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.unstarPaths, paths)
  },
  async revealPath(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.revealPath, path)
  },
  async renameFile(path, newName) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.renameFile, path, newName)
    return (result ?? { ok: false, error: 'Rename failed' }) as RenameResult
  },
  async duplicateFile(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.duplicateFile, path)
  },
  async deleteFiles(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.deleteFiles, paths)
  },
  async folderRoots() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.folderRoots)) as FolderRoot[]
  },
  async addFolderRoot() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.addFolderRoot)) as FolderRoot | null
  },
  async dropFolderRoots(paths) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropFolderRoots, paths)) as FolderRoot[]
  },
  async removeFolderRoot(path) {
    await ipcRenderer.invoke(HOME_CHANNELS.removeFolderRoot, path)
  },
  pathForFile(file) {
    return webUtils.getPathForFile(file)
  },
  async listFolder(dir) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.listFolder, dir)) as FolderListing
  },
  async createFolder(parent, name) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.createFolder, parent, name)) as RenameResult
  },
  async renameFolder(dir, newName) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.renameFolder, dir, newName)) as RenameResult
  },
  async movePaths(paths, targetDir, onConflict) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.movePaths,
      paths,
      targetDir,
      onConflict,
    )) as MoveResult
  },
  async deleteFolder(dir) {
    await ipcRenderer.invoke(HOME_CHANNELS.deleteFolder, dir)
  },
  onFolderChanged(handler) {
    const listener = (_event: IpcRendererEvent, dirs: unknown) => {
      if (Array.isArray(dirs)) handler(dirs.filter((d): d is string => typeof d === 'string'))
    }
    ipcRenderer.on(HOME_CHANNELS.folderChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.folderChanged, listener)
  },
  async openTrash() {
    await ipcRenderer.invoke(HOME_CHANNELS.openTrash)
  },
  async getLanguage() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getLanguage)
    return isUiLanguage(result) ? result : 'zh'
  },
  async setLanguage(lang) {
    if (!isUiLanguage(lang)) throw new Error('Invalid language.')
    await ipcRenderer.invoke(HOME_CHANNELS.setLanguage, lang)
  },
  async getUpdateChannel() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getUpdateChannel)
    return result === 'beta' ? 'beta' : 'stable'
  },
  async setUpdateChannel(channel) {
    // validated inline: a runtime import from ../shared/update-api would be
    // shared with the update.ts preload entry and get split into a chunk,
    // which sandboxed preload scripts cannot load (window.aiOffice would
    // silently disappear). Preload entries must stay single-file bundles.
    if (channel !== 'stable' && channel !== 'beta') throw new Error('Invalid update channel.')
    await ipcRenderer.invoke(HOME_CHANNELS.setUpdateChannel, channel)
  },
  async getAutoUpdateCheck() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAutoUpdateCheck)
    return result !== false
  },
  async setAutoUpdateCheck(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid update check setting.')
    await ipcRenderer.invoke(HOME_CHANNELS.setAutoUpdateCheck, on)
  },
  async getSilentInstallUpdate() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getSilentInstallUpdate)
    return result === true
  },
  async setSilentInstallUpdate(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid silent install setting.')
    await ipcRenderer.invoke(HOME_CHANNELS.setSilentInstallUpdate, on)
  },
  async getSkippedUpdateVersion() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getSkippedUpdateVersion)
    return typeof result === 'string' && result ? result : null
  },
  async setSkippedUpdateVersion(version) {
    if (version !== null && (typeof version !== 'string' || !version.trim())) {
      throw new Error('Invalid skipped update version.')
    }
    await ipcRenderer.invoke(HOME_CHANNELS.setSkippedUpdateVersion, version)
  },
  async accountStatus() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.accountStatus)
    return (result ?? { loggedIn: false }) as AccountStatus
  },
  async accountLogin() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.accountLogin)
    return result === true
  },
  onOpenSettings(handler) {
    const listener = (_event: IpcRendererEvent, target: { section: string }) => handler(target)
    ipcRenderer.on(HOME_CHANNELS.openSettings, listener)
    for (const target of pendingOpenSettings.splice(0)) handler(target)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.openSettings, listener)
  },
  async getFeedbackContext() {
    return (await ipcRenderer.invoke(FEEDBACK_CHANNELS.getContext)) as FeedbackContext
  },
  async submitFeedback(input) {
    const result = (await ipcRenderer.invoke(
      FEEDBACK_CHANNELS.submit,
      input,
    )) as Partial<FeedbackResult> | null
    return {
      ok: result?.ok === true,
      message: typeof result?.message === 'string' ? result.message : '',
    }
  },
  onOpenFeedback(handler) {
    const listener = (_event: IpcRendererEvent, target: FeedbackTarget) => handler(target)
    ipcRenderer.on(FEEDBACK_CHANNELS.openFeedback, listener)
    for (const target of pendingOpenFeedback.splice(0)) handler(target)
    return () => ipcRenderer.removeListener(FEEDBACK_CHANNELS.openFeedback, listener)
  },
  onAccountLogin(handler) {
    const listener = (_event: IpcRendererEvent, ev: AccountLoginEvent) => handler(ev)
    ipcRenderer.on(HOME_CHANNELS.accountLoginEvent, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.accountLoginEvent, listener)
  },
  async openLoginUrl() {
    await ipcRenderer.invoke(HOME_CHANNELS.accountLoginOpenUrl)
  },
  async accountLogout() {
    await ipcRenderer.invoke(HOME_CHANNELS.accountLogout)
  },
  async getAppVersion() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAppVersion)
    return typeof result === 'string' ? result : ''
  },
  async getUpdateState() {
    const result: unknown = await ipcRenderer.invoke('update:get-state')
    return (result as UpdateUiState | null) ?? null
  },
  async openUpdateDialog() {
    const result: unknown = await ipcRenderer.invoke('update:open-for-update')
    return result === true
  },
  onUpdateStateChanged(handler: (state: UpdateUiState) => void) {
    const listener = (_e: IpcRendererEvent, state: UpdateUiState) => handler(state)
    ipcRenderer.on('update:state-changed', listener)
    return () => ipcRenderer.removeListener('update:state-changed', listener)
  },
  async getTheme() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getTheme)
    return result === 'dark' || result === 'light' ? result : 'system'
  },
  async setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system')
      throw new Error('Invalid theme.')
    await ipcRenderer.invoke(HOME_CHANNELS.setTheme, theme)
  },
  async getDocumentTheme() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getDocumentTheme)
    return result === 'dark' || result === 'light' ? result : 'follow'
  },
  async setDocumentTheme(theme) {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'follow')
      throw new Error('Invalid document theme.')
    await ipcRenderer.invoke(HOME_CHANNELS.setDocumentTheme, theme)
  },
  async getMeasurementUnit() {
    const result: unknown = await ipcRenderer.invoke(MEASUREMENT_UNIT_CHANNELS.get)
    if (!isMeasurementUnitState(result)) throw new Error('Invalid measurement unit state.')
    return result
  },
  async setMeasurementUnit(unit) {
    if (unit !== null && !isMeasurementUnit(unit)) throw new Error('Invalid measurement unit.')
    const result: unknown = await ipcRenderer.invoke(MEASUREMENT_UNIT_CHANNELS.set, unit)
    if (!isMeasurementUnitState(result)) throw new Error('Invalid measurement unit state.')
    return result
  },
  async getAutoSaveDefault() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAutoSaveDefault)
    const r = result as { on?: unknown; updatedAt?: unknown } | null
    return {
      on: r?.on === true,
      updatedAt: typeof r?.updatedAt === 'number' ? r.updatedAt : 0,
    }
  },
  async getCsvImportLimit() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getCsvImportLimit)
    return typeof result === 'number' ? result : 0
  },
  async setCsvImportLimit(mb) {
    if (typeof mb !== 'number' || !Number.isInteger(mb))
      throw new Error('Invalid CSV import limit.')
    await ipcRenderer.invoke(HOME_CHANNELS.setCsvImportLimit, mb)
  },
  async getTabSleepEnabled() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getTabSleepEnabled)
    return result !== false
  },
  async setTabSleepEnabled(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid tab sleep setting.')
    await ipcRenderer.invoke(HOME_CHANNELS.setTabSleepEnabled, on)
  },
  async getRestoreLastSession() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getRestoreLastSession)
    return result === true
  },
  async setRestoreLastSession(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid restore session setting.')
    await ipcRenderer.invoke(HOME_CHANNELS.setRestoreLastSession, on)
  },
  async getExcludedFolders() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getExcludedFolders)
    return Array.isArray(result) ? (result as string[]) : []
  },
  async setExcludedFolders(paths) {
    if (!Array.isArray(paths)) throw new Error('Invalid excluded folders list.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setExcludedFolders, paths)
    return Array.isArray(result) ? (result as string[]) : []
  },
  async pickExcludedFolder() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.pickExcludedFolder)
    return typeof result === 'string' ? result : null
  },
  async setAutoSaveDefault(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid AutoSave default.')
    await ipcRenderer.invoke(HOME_CHANNELS.setAutoSaveDefault, on)
  },
  async getMcpStatus() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getMcpStatus)
    const r = result as {
      running?: unknown
      enabled?: unknown
      port?: unknown
      background?: unknown
      logging?: unknown
      url?: unknown
      capabilities?: unknown
      error?: unknown
    } | null
    return {
      running: r?.running === true,
      enabled: r?.enabled === true,
      port: typeof r?.port === 'number' ? r.port : 3093,
      background: r?.background === true,
      logging: r?.logging === true,
      url: typeof r?.url === 'string' ? r.url : null,
      capabilities: Array.isArray(r?.capabilities)
        ? r.capabilities.filter((c): c is string => typeof c === 'string')
        : ['docs'],
      ...(typeof r?.error === 'string' ? { error: r.error } : {}),
    }
  },
  async setMcpSettings(patch: {
    enabled?: boolean
    port?: number
    background?: boolean
    logging?: boolean
  }) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setMcpSettings, patch)
    const r = result as {
      running?: unknown
      enabled?: unknown
      port?: unknown
      background?: unknown
      logging?: unknown
      url?: unknown
      capabilities?: unknown
      error?: unknown
    } | null
    return {
      running: r?.running === true,
      enabled: r?.enabled === true,
      port: typeof r?.port === 'number' ? r.port : 3093,
      background: r?.background === true,
      logging: r?.logging === true,
      url: typeof r?.url === 'string' ? r.url : null,
      capabilities: Array.isArray(r?.capabilities)
        ? r.capabilities.filter((c): c is string => typeof c === 'string')
        : ['docs'],
      ...(typeof r?.error === 'string' ? { error: r.error } : {}),
    }
  },
  async getMcpLogs() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getMcpLogs)
    return Array.isArray(result) ? result.filter((l): l is string => typeof l === 'string') : []
  },
  async clearMcpLogs() {
    await ipcRenderer.invoke(HOME_CHANNELS.clearMcpLogs)
  },
  async openMcpLogFile() {
    await ipcRenderer.invoke(HOME_CHANNELS.openMcpLogFile)
  },
  async getAnalyticsEnabled() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAnalyticsEnabled)
    return result !== false
  },
  async setAnalyticsEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Invalid analytics consent.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setAnalyticsEnabled, enabled)
    return result === true
  },
  async getLegacyImportPrompt() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.getLegacyImportPrompt)) !== false
  },
  async setLegacyImportPrompt(prompt) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.setLegacyImportPrompt, prompt)) !== false
  },
  getPdfDefaultZoom: () => ipcRenderer.invoke(HOME_CHANNELS.getPdfDefaultZoom),
  setPdfDefaultZoom: (zoom) => ipcRenderer.invoke(HOME_CHANNELS.setPdfDefaultZoom, zoom),
  async getAuthorName() {
    return normalizeAuthorNameSetting(await ipcRenderer.invoke(HOME_CHANNELS.getAuthorName))
  },
  async setAuthorName(value) {
    return normalizeAuthorNameSetting(await ipcRenderer.invoke(HOME_CHANNELS.setAuthorName, value))
  },
  async getAiPanelPrefs() {
    return normalizeAiPanelPrefs(await ipcRenderer.invoke(HOME_CHANNELS.getAiPanelPrefs))
  },
  async setAiPanelPrefs(patch) {
    return normalizeAiPanelPrefs(await ipcRenderer.invoke(HOME_CHANNELS.setAiPanelPrefs, patch))
  },
  // speech input: the catalog lives on disk in the main process, downloads push
  // progress over one broadcast channel
  async getVoiceCatalog() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceCatalog)) as VoiceCatalogSnapshot
  },
  async voiceDownload(modelId, source) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.voiceDownload,
      modelId,
      source,
    )) as VoiceModelState
  },
  async voiceCancel(modelId) {
    await ipcRenderer.invoke(HOME_CHANNELS.voiceCancel, modelId)
  },
  async voiceVerifyModel(modelId) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceVerify, modelId)) as VoiceModelState | null
  },
  async voiceDeleteModel(modelId) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceDelete, modelId)) as VoiceModelState
  },
  async voiceImportModel(modelId) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceImport, modelId)) as VoiceModelState | null
  },
  async openVoiceModelDir() {
    await ipcRenderer.invoke(HOME_CHANNELS.voiceOpenDir)
  },
  async voiceTranscribe(audio) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceTranscribe, audio)) as VoiceTranscribeResult
  },
  onVoiceProgress(handler) {
    const listener = (_event: IpcRendererEvent, progress: unknown) => {
      if (progress && typeof progress === 'object') handler(progress as VoiceProgress)
    }
    ipcRenderer.on(HOME_CHANNELS.voiceProgress, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.voiceProgress, listener)
  },
  async getDefaultSaveDir() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getDefaultSaveDir)
    return typeof result === 'string' ? result : ''
  },
  async getDefaultAppStatus() {
    return normalizeDefaultAppStatus(await ipcRenderer.invoke(HOME_CHANNELS.getDefaultAppStatus))
  },
  async setDefaultApp() {
    return normalizeDefaultAppStatus(await ipcRenderer.invoke(HOME_CHANNELS.setDefaultApp))
  },
  async pickDefaultSaveDir() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.pickDefaultSaveDir)
    return typeof result === 'string' && result ? result : null
  },
  onThemeChanged(handler) {
    const listener = (_event: Electron.IpcRendererEvent, theme: unknown) => {
      if (theme === 'light' || theme === 'dark' || theme === 'system') handler(theme)
    }
    ipcRenderer.on('app:theme-changed', listener)
    return () => ipcRenderer.removeListener('app:theme-changed', listener)
  },
  onDocumentThemeChanged(handler) {
    const listener = (_event: Electron.IpcRendererEvent, theme: unknown) => {
      if (theme === 'light' || theme === 'dark' || theme === 'follow') handler(theme)
    }
    ipcRenderer.on('app:document-theme-changed', listener)
    return () => ipcRenderer.removeListener('app:document-theme-changed', listener)
  },
  async openCreditUsage() {
    await ipcRenderer.invoke(HOME_CHANNELS.openCreditUsage)
  },
  async openExternalLink(url: string): Promise<boolean> {
    // only https leaves the app; the main side re-checks the same rule
    if (!/^https:\/\//i.test(url)) return false
    return (await ipcRenderer.invoke('shell:open-external', url)) === true
  },
  async openGitHubRepo() {
    await ipcRenderer.invoke(HOME_CHANNELS.openGitHubRepo)
  },
  async githubStars() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.githubStars)
    return typeof result === 'number' && Number.isFinite(result) ? result : null
  },
  async starPromptShouldShow() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.starPromptShouldShow)
    const raw = (result ?? {}) as { show?: unknown; docOpens?: unknown }
    return {
      show: raw.show === true,
      docOpens:
        typeof raw.docOpens === 'number' && Number.isFinite(raw.docOpens) ? raw.docOpens : 0,
    }
  },
  async starPromptAction(action) {
    if (action !== 'starred' && action !== 'later') throw new Error('Invalid star prompt action.')
    await ipcRenderer.invoke(HOME_CHANNELS.starPromptAction, action)
  },
  async cloudProjectsCached() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.cloudProjectsCached)
    return asCloudProjectsSnapshot(result)
  },
  async cloudProjectsSync() {
    // failures (network / CLI) resolve to null so the renderer keeps whatever it has
    try {
      const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.cloudProjects)
      return asCloudProjectsSnapshot(result)
    } catch {
      return null
    }
  },
  async openCloudProject(projectUrl) {
    if (typeof projectUrl !== 'string' || !projectUrl) throw new Error('Invalid project URL.')
    await ipcRenderer.invoke(HOME_CHANNELS.openCloudProject, projectUrl)
  },
  // AI settings channels are registered once by the shell's aggregated docs handlers
  onAiSettingsChanged(handler) {
    const listener = () => handler()
    ipcRenderer.on('ai:settings-changed', listener)
    return () => ipcRenderer.removeListener('ai:settings-changed', listener)
  },
  async voiceStreamStart(settings) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.voiceStreamStart,
      settings,
    )) as VoiceStreamStartResult
  },
  async voiceStreamPush(sessionId, pcm, sampleRate) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.voiceStreamPush,
      sessionId,
      pcm,
      sampleRate,
    )) as VoiceStreamPushResult
  },
  async voiceStreamStop(sessionId) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.voiceStreamStop,
      sessionId,
    )) as VoiceStreamStopResult
  },
  async voiceStreamCancel(sessionId) {
    await ipcRenderer.invoke(HOME_CHANNELS.voiceStreamCancel, sessionId)
  },
  async voiceprintStatus() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceprintStatus)) as VoiceprintStatus
  },
  async voiceprintAdd(pcm, sampleRate) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.voiceprintAdd,
      pcm,
      sampleRate,
    )) as VoiceprintAddResult
  },
  async voiceprintClear() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.voiceprintClear)) as VoiceprintStatus
  },
  async getAiSettings() {
    return (await ipcRenderer.invoke('ai:get-settings')) as AiSettings
  },
  async setAiSettings(settings) {
    await ipcRenderer.invoke('ai:set-settings', settings)
  },
  async getFreeTokenCatalog(refresh = false) {
    const result: unknown = await ipcRenderer.invoke(
      FREE_TOKEN_CHANNELS.getCatalog,
      refresh === true,
    )
    return (result ?? {
      catalog: null,
      fetchedAt: null,
      source: 'none',
    }) as FreeTokenCatalogSnapshot
  },
  async getFreeTokenStatus() {
    return (await ipcRenderer.invoke(FREE_TOKEN_CHANNELS.getStatus)) as FreeTokenPoolStatus
  },
  async saveFreeTokenKey(providerId, apiKey) {
    if (typeof providerId !== 'string' || !providerId || typeof apiKey !== 'string') {
      throw new Error('Invalid free token key input.')
    }
    return (await ipcRenderer.invoke(
      FREE_TOKEN_CHANNELS.saveKey,
      providerId,
      apiKey,
    )) as FreeTokenActionResult
  },
  async saveFreeTokenKeyOnly(providerId, apiKey) {
    if (typeof providerId !== 'string' || !providerId || typeof apiKey !== 'string') {
      throw new Error('Invalid free token key input.')
    }
    return (await ipcRenderer.invoke(
      FREE_TOKEN_CHANNELS.saveKeyOnly,
      providerId,
      apiKey,
    )) as FreeTokenActionResult
  },
  async removeFreeTokenKey(providerId) {
    if (typeof providerId !== 'string' || !providerId)
      throw new Error('Invalid free token provider.')
    return (await ipcRenderer.invoke(
      FREE_TOKEN_CHANNELS.removeKey,
      providerId,
    )) as FreeTokenActionResult
  },
  async openFreeTokenLink(providerId: string, kind: FreeTokenLinkKind) {
    if (typeof providerId !== 'string' || !providerId)
      throw new Error('Invalid free token provider.')
    if (kind !== 'claim' && kind !== 'website' && kind !== 'login')
      throw new Error('Invalid link kind.')
    return (await ipcRenderer.invoke(FREE_TOKEN_CHANNELS.openLink, providerId, kind)) === true
  },
  async activateFreeTokenEndpoint() {
    return (await ipcRenderer.invoke(FREE_TOKEN_CHANNELS.activate)) as FreeTokenActionResult
  },
  async probeFreeTokenProviders(force = false) {
    return (await ipcRenderer.invoke(
      FREE_TOKEN_CHANNELS.probe,
      force === true,
    )) as FreeTokenReachabilityMap
  },
  async getServiceFiles() {
    return (await ipcRenderer.invoke(SERVICE_FILE_CHANNELS.getSnapshot)) as ServiceFilesSnapshot
  },
  async uploadServiceFile() {
    return (await ipcRenderer.invoke(SERVICE_FILE_CHANNELS.upload)) as ServiceFileUploadResult
  },
  async downloadServiceFile(fileId: string) {
    return (await ipcRenderer.invoke(
      SERVICE_FILE_CHANNELS.download,
      fileId,
    )) as ServiceFileActionResult
  },
  async removeServiceFile(fileId: string) {
    return (await ipcRenderer.invoke(
      SERVICE_FILE_CHANNELS.remove,
      fileId,
    )) as ServiceFileActionResult
  },
  async startFileTransfer() {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.start)) as TransferSnapshot
  },
  async stopFileTransfer() {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.stop)) as TransferSnapshot
  },
  async getFileTransferState() {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.state)) as TransferSnapshot
  },
  async refreshFileTransferAccount() {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.refreshAccount)) as TransferSnapshot
  },
  async pickFileTransferFiles(scope?: TransferShareScope) {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.pickFiles, scope)) as TransferSnapshot
  },
  async addFileTransferPaths(paths: string[], scope?: TransferShareScope) {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []
    return (await ipcRenderer.invoke(
      FILE_TRANSFER_CHANNELS.addPaths,
      list,
      scope,
    )) as TransferSnapshot
  },
  async removeFileTransferOutbox(id: string) {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.removeOutbox, id)) as TransferSnapshot
  },
  async openFileTransferDir() {
    return (await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.openDir)) === true
  },
  async revealFileTransferReceived(id: string) {
    await ipcRenderer.invoke(FILE_TRANSFER_CHANNELS.revealReceived, id)
  },
  async downloadFileTransferShare(nodeId: string, shareId: string) {
    return (await ipcRenderer.invoke(
      FILE_TRANSFER_CHANNELS.downloadShare,
      nodeId,
      shareId,
    )) as TransferDownloadResult
  },
  async getServiceAuthStatus() {
    return (await ipcRenderer.invoke(SERVICE_AUTH_CHANNELS.getStatus)) as ServiceAuthSnapshot
  },
  async serviceLogin(email: string, password: string) {
    return (await ipcRenderer.invoke(
      SERVICE_AUTH_CHANNELS.login,
      email,
      password,
    )) as ServiceAuthResult
  },
  async serviceRegister(email: string, password: string) {
    return (await ipcRenderer.invoke(
      SERVICE_AUTH_CHANNELS.register,
      email,
      password,
    )) as ServiceAuthResult
  },
  async getServerAiStatus() {
    return (await ipcRenderer.invoke(
      SERVER_AI_CHANNELS.status,
    )) as import('../shared/server-ai-api').ServerAiModelsSnapshot
  },
  async getCachedServerAiStatus() {
    return (await ipcRenderer.invoke(
      SERVER_AI_CHANNELS.get,
    )) as import('../shared/server-ai-api').ServerAiModelsSnapshot
  },
  async getServerBilling() {
    return (await ipcRenderer.invoke(
      SERVER_AI_CHANNELS.billing,
    )) as import('../shared/server-ai-api').ServerBillingSummary
  },
  async createWechatRecharge(amountYuan: number) {
    return (await ipcRenderer.invoke(
      SERVER_AI_CHANNELS.createRecharge,
      amountYuan,
    )) as import('../shared/server-ai-api').WechatRechargeOrderResult
  },
  async getWechatRechargeStatus(orderId: string) {
    return (await ipcRenderer.invoke(
      SERVER_AI_CHANNELS.rechargeStatus,
      orderId,
    )) as import('../shared/server-ai-api').WechatRechargeStatusResult
  },
  async serviceLogout() {
    return (await ipcRenderer.invoke(SERVICE_AUTH_CHANNELS.logout)) as ServiceAuthResult
  },
  async serviceRequestPasswordReset(email: string) {
    return (await ipcRenderer.invoke(
      SERVICE_AUTH_CHANNELS.requestPasswordReset,
      email,
    )) as ServiceAuthResult
  },
  async serviceVerifyPasswordReset(email: string, code: string) {
    return (await ipcRenderer.invoke(
      SERVICE_AUTH_CHANNELS.verifyPasswordReset,
      email,
      code,
    )) as ServiceAuthResult
  },
  async serviceConfirmPasswordReset(email: string, code: string, password: string) {
    return (await ipcRenderer.invoke(
      SERVICE_AUTH_CHANNELS.confirmPasswordReset,
      email,
      code,
      password,
    )) as ServiceAuthResult
  },
  async getServiceGroups() {
    return (await ipcRenderer.invoke(SERVICE_GROUP_CHANNELS.list)) as ServiceGroupList
  },
  async createServiceGroup(name: string, lanVisible?: boolean) {
    return (await ipcRenderer.invoke(
      SERVICE_GROUP_CHANNELS.create,
      name,
      lanVisible === true,
    )) as ServiceGroupResult
  },
  async updateServiceGroup(id: string, patch: ServiceGroupUpdate) {
    return (await ipcRenderer.invoke(
      SERVICE_GROUP_CHANNELS.update,
      id,
      patch,
    )) as ServiceGroupResult
  },
  async deleteServiceGroup(id: string) {
    return (await ipcRenderer.invoke(SERVICE_GROUP_CHANNELS.remove, id)) as ServiceGroupResult
  },
  async addServiceGroupMember(groupId: string, email: string, role: string) {
    return (await ipcRenderer.invoke(
      SERVICE_GROUP_CHANNELS.addMember,
      groupId,
      email,
      role,
    )) as ServiceGroupResult
  },
  async setServiceGroupMemberRole(groupId: string, userId: string, role: string) {
    return (await ipcRenderer.invoke(
      SERVICE_GROUP_CHANNELS.setMemberRole,
      groupId,
      userId,
      role,
    )) as ServiceGroupResult
  },
  async removeServiceGroupMember(groupId: string, userId: string) {
    return (await ipcRenderer.invoke(
      SERVICE_GROUP_CHANNELS.removeMember,
      groupId,
      userId,
    )) as ServiceGroupResult
  },
  async getContacts() {
    return (await ipcRenderer.invoke(SERVICE_CONTACT_CHANNELS.getContacts)) as ContactOverviewResult
  },
  async sendContactRequest(email: string, message?: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.sendRequest,
      email,
      message,
    )) as ContactActionResult
  },
  async acceptContactRequest(id: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.acceptRequest,
      id,
    )) as ContactActionResult
  },
  async rejectContactRequest(id: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.rejectRequest,
      id,
    )) as ContactActionResult
  },
  async removeContact(userId: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.removeContact,
      userId,
    )) as ContactActionResult
  },
  async getLlmShares() {
    return (await ipcRenderer.invoke(SERVICE_CONTACT_CHANNELS.listLlmShares)) as LlmShareListResult
  },
  async createLlmShare(input: LlmShareInput) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.createLlmShare,
      input,
    )) as ContactActionResult
  },
  async updateLlmShare(id: string, patch: LlmSharePatch) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.updateLlmShare,
      id,
      patch,
    )) as ContactActionResult
  },
  async deleteLlmShare(id: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.deleteLlmShare,
      id,
    )) as ContactActionResult
  },
  async getContactShares(contactUserId: string) {
    return (await ipcRenderer.invoke(
      SERVICE_CONTACT_CHANNELS.getContactShares,
      contactUserId,
    )) as ContactSharesResult
  },
  getAiProviders() {
    return AI_PROVIDERS.map((meta) => {
      let defaultBaseUrl = ''
      // easyoffice routes by model and custom has no default — both stay ''
      if (meta.id !== 'easyoffice' && !meta.needsBaseUrl && !meta.needsCliPath) {
        defaultBaseUrl = getProviderAdapter(meta.id).resolveEndpoint({
          apiKey: '',
          model: meta.defaultModel,
        }).baseUrl
      }
      return { ...meta, defaultBaseUrl }
    })
  },
  async getCodexModels(cliPath) {
    return (await ipcRenderer.invoke('ai:codex-models', cliPath)) as CodexModelCatalog
  },
  async getCustomModels(baseUrl, apiKey, api) {
    return (await ipcRenderer.invoke('ai:custom-models', {
      baseUrl,
      apiKey,
      ...(api ? { api } : {}),
    })) as CodexModelCatalog
  },
  async testAiSettings(settings) {
    const result: unknown = await ipcRenderer.invoke('ai:chat', {
      settings,
      system: 'You are a connectivity test. Reply with the single word OK.',
      user: 'ping',
    })
    const raw = (result ?? {}) as { ok?: unknown; error?: unknown }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  getAiMediaProviders() {
    return AI_MEDIA_PROVIDERS
  },
  getAiSearchProviders() {
    return AI_SEARCH_PROVIDERS
  },
  async testAiSearchSettings(input) {
    const raw = ((await ipcRenderer.invoke('ai:search-test', input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  async testAiMediaSettings(input) {
    const raw = ((await ipcRenderer.invoke('ai:media-test', input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
}

function asCloudProjectsSnapshot(result: unknown): CloudProjectsSnapshot | null {
  if (
    result &&
    typeof result === 'object' &&
    Array.isArray((result as CloudProjectsSnapshot).projects)
  ) {
    return result as CloudProjectsSnapshot
  }
  return null
}

contextBridge.exposeInMainWorld('aiOffice', homeApi)
contextBridge.exposeInMainWorld('macroApi', createMacroBridge(ipcRenderer))
// Let renderer-side first-launch setup skip model downloads in automated E2E runs.
if (process.env.EASYOFFICE_E2E === '1') {
  contextBridge.exposeInMainWorld('easyofficeE2E', true)
}

contextBridge.exposeInMainWorld('localModels', {
  machine: () => ipcRenderer.invoke('local-models:machine'),
  reprobe: () => ipcRenderer.invoke('local-models:reprobe'),
  installed: () => ipcRenderer.invoke('local-models:installed'),
  probeSources: (modelId?: string) => ipcRenderer.invoke('local-models:probe-sources', modelId),
  download: (modelId: string, source?: string, mirrorBase?: string) =>
    ipcRenderer.invoke('local-models:download', modelId, source, mirrorBase),
  cancelDownload: (modelId?: string) => ipcRenderer.invoke('local-models:cancel-download', modelId),
  remove: (modelId: string) => ipcRenderer.invoke('local-models:remove', modelId),
  importModels: (role?: 'chat' | 'decision') => ipcRenderer.invoke('local-models:import', role),
  runtimeStatus: () => ipcRenderer.invoke('local-models:runtime-status'),
  setRuntimeConfig: (input: { execPath?: string; port?: number }) =>
    ipcRenderer.invoke('local-models:runtime-config', input),
  startRuntime: (input: {
    modelId: string
    role?: 'chat' | 'decision'
    context?: number
    threads?: number
    gpuLayers?: number
  }) => ipcRenderer.invoke('local-models:runtime-start', input),
  stopRuntime: (role?: 'chat' | 'decision') =>
    ipcRenderer.invoke('local-models:runtime-stop', role),
  runtimeLog: () => ipcRenderer.invoke('local-models:runtime-log'),
  runtimeInfo: () => ipcRenderer.invoke('local-models:runtime-info'),
  fetchRuntime: (variant?: string) => ipcRenderer.invoke('local-models:fetch-runtime', variant),
  pickRuntime: () => ipcRenderer.invoke('local-models:pick-runtime'),
  onRuntimeProgress: (handler: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown): void => handler(payload)
    ipcRenderer.on('local-models:runtime-progress', listener)
    return () => ipcRenderer.removeListener('local-models:runtime-progress', listener)
  },
  measured: () => ipcRenderer.invoke('local-models:measured'),
  active: () => ipcRenderer.invoke('local-models:active'),
  setActive: (modelId: string) => ipcRenderer.invoke('local-models:set-active', modelId),
  setAutoStart: (enabled: boolean) => ipcRenderer.invoke('local-models:set-auto-start', enabled),
  autoStart: () => ipcRenderer.invoke('local-models:auto-start'),
  parallel: () => ipcRenderer.invoke('local-models:parallel'),
  setParallel: (slots: number) => ipcRenderer.invoke('local-models:set-parallel', slots),
  decisionAutoStart: () => ipcRenderer.invoke('local-models:decision-auto-start-on'),
  setDecisionAutoStart: (enabled: boolean) =>
    ipcRenderer.invoke('local-models:decision-auto-start', enabled),
  decisionReady: () => ipcRenderer.invoke('local-models:decision-ready'),
  route: (input: unknown) => ipcRenderer.invoke('local-models:route', input),
  cancelRoute: (requestId: string) => ipcRenderer.invoke('local-models:route-cancel', requestId),
  routeLog: () => ipcRenderer.invoke('local-models:route-log'),
  windows: () => ipcRenderer.invoke('local-models:windows'),
  endpoint: () => ipcRenderer.invoke('local-models:endpoint'),
  openModels: () => ipcRenderer.invoke('local-models:open-models'),
  modelCatalog: () => ipcRenderer.invoke('local-models:model-catalog'),
  modelsDir: () => ipcRenderer.invoke('local-models:models-dir'),
  pickModelsDir: () => ipcRenderer.invoke('local-models:pick-models-dir'),
  downloadState: () => ipcRenderer.invoke('local-models:download-state'),
  imageRuntimeStatus: () => ipcRenderer.invoke('local-image:status'),
  imageRuntimeProbe: () => ipcRenderer.invoke('local-image:probe'),
  startImageRuntime: (modelId?: string) => ipcRenderer.invoke('local-image:start', modelId),
  stopImageRuntime: () => ipcRenderer.invoke('local-image:stop'),
  fetchImageRuntime: (variant?: string) => ipcRenderer.invoke('local-image:fetch-runtime', variant),
  onImageRuntimeChanged: (handler: () => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('local-image:changed', listener)
    return () => ipcRenderer.removeListener('local-image:changed', listener)
  },
  onImageRuntimeProgress: (handler: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown): void => handler(payload)
    ipcRenderer.on('local-image:runtime-progress', listener)
    return () => ipcRenderer.removeListener('local-image:runtime-progress', listener)
  },
  imageModels: () => ipcRenderer.invoke('local-image:models'),
  imageTextDecoders: () => ipcRenderer.invoke('local-image:text-decoders'),
  downloadImageTextDecoder: (modelId: string) =>
    ipcRenderer.invoke('local-image:text-decoder-download', modelId),
  cancelImageTextDecoder: (modelId: string) =>
    ipcRenderer.invoke('local-image:text-decoder-cancel', modelId),
  importImageTextDecoder: () => ipcRenderer.invoke('local-image:text-decoder-import'),
  removeImageTextDecoder: (modelId: string) =>
    ipcRenderer.invoke('local-image:text-decoder-remove', modelId),
  onImageTextDecoderProgress: (handler: (progress: unknown) => void) => {
    const listener = (_event: unknown, progress: unknown): void => handler(progress)
    ipcRenderer.on('local-image:text-decoder-progress', listener)
    return () => ipcRenderer.removeListener('local-image:text-decoder-progress', listener)
  },
  imageDownloadState: () => ipcRenderer.invoke('local-image:download-state'),
  imageActiveConfig: () => ipcRenderer.invoke('local-image:active-config'),
  setImageDefaultModel: (modelId: string) =>
    ipcRenderer.invoke('local-image:set-default-model', modelId),
  setImageAutoStart: (enabled: boolean) =>
    ipcRenderer.invoke('local-image:set-auto-start', enabled),
  lanState: () => ipcRenderer.invoke('lan-models:get'),
  setLanSetting: (key: string, value: boolean) => ipcRenderer.invoke('lan-models:set', key, value),
  onLanChanged: (handler: (state: unknown) => void) => {
    const listener = (_event: unknown, state: unknown): void => handler(state)
    ipcRenderer.on('lan-models:changed', listener)
    return () => ipcRenderer.removeListener('lan-models:changed', listener)
  },
  downloadImageModel: (modelId: string) =>
    ipcRenderer.invoke('local-image:model-download', modelId),
  cancelImageModel: (modelId: string) => ipcRenderer.invoke('local-image:model-cancel', modelId),
  removeImageModel: (modelId: string) => ipcRenderer.invoke('local-image:model-remove', modelId),
  importImageModel: () => ipcRenderer.invoke('local-image:model-import'),
  testGenerateImage: (request: unknown) => ipcRenderer.invoke('local-image:test-generate', request),
  testCancelImageGenerate: () => ipcRenderer.invoke('local-image:test-cancel'),
  videoState: () => ipcRenderer.invoke('local-video:state'),
  setVideoRecipe: (recipe: string) => ipcRenderer.invoke('local-video:set-recipe', recipe),
  selectVideoComponent: (slotId: string, fileId: string) =>
    ipcRenderer.invoke('local-video:select-component', slotId, fileId),
  resetRecommendedVideoConfig: () => ipcRenderer.invoke('local-video:reset-recommended'),
  importVideoComponent: (slotId: string) =>
    ipcRenderer.invoke('local-video:import-component', slotId),
  removeVideoFile: (fileId: string) => ipcRenderer.invoke('local-video:remove-file', fileId),
  importVideoLora: () => ipcRenderer.invoke('local-video:import-lora'),
  removeVideoLora: (id: string) => ipcRenderer.invoke('local-video:remove-lora', id),
  downloadVideoComponent: (slotId: string, componentId: string) =>
    ipcRenderer.invoke('local-video:download-component', slotId, componentId),
  downloadRecommendedVideo: () => ipcRenderer.invoke('local-video:download-recommended'),
  cancelVideoDownload: () => ipcRenderer.invoke('local-video:download-cancel'),
  videoRuntimeStart: () => ipcRenderer.invoke('local-video:runtime-start'),
  videoRuntimeStop: () => ipcRenderer.invoke('local-video:runtime-stop'),
  videoSelfCheck: () => ipcRenderer.invoke('local-video:self-check'),
  testPickVideoImage: () => ipcRenderer.invoke('local-video:test-pick-image'),
  testGenerateVideo: (request: unknown) => ipcRenderer.invoke('local-video:test-generate', request),
  testCancelVideoGenerate: () => ipcRenderer.invoke('local-video:test-cancel'),
  testSaveVideo: (payload: unknown) => ipcRenderer.invoke('local-video:test-save', payload),
  onVideoChanged: (handler: () => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('local-video:changed', listener)
    return () => ipcRenderer.removeListener('local-video:changed', listener)
  },
  onVideoProgress: (handler: (progress: unknown) => void) => {
    const listener = (_event: unknown, progress: unknown): void => handler(progress)
    ipcRenderer.on('local-video:progress', listener)
    return () => ipcRenderer.removeListener('local-video:progress', listener)
  },
  onVideoDownloadProgress: (handler: (progress: unknown) => void) => {
    const listener = (_event: unknown, progress: unknown): void => handler(progress)
    ipcRenderer.on('local-video:download-progress', listener)
    return () => ipcRenderer.removeListener('local-video:download-progress', listener)
  },
  catalog: () => ipcRenderer.invoke('local-models:catalog'),
  refreshCatalog: () => ipcRenderer.invoke('local-models:catalog-refresh'),
  onImageModelProgress: (handler: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown): void => handler(payload)
    ipcRenderer.on('local-image:model-progress', listener)
    return () => ipcRenderer.removeListener('local-image:model-progress', listener)
  },
  mattingList: () => ipcRenderer.invoke('local-models:matting-list'),
  mattingRemove: (modelId: string) => ipcRenderer.invoke('local-models:matting-remove', modelId),
  /** the image module owns matting weights; these two channels reach it */
  mattingDownload: (modelId: string) => ipcRenderer.invoke('image:ai-model-download', modelId),
  onMattingProgress: (handler: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown): void => handler(payload)
    ipcRenderer.on('image:ai-model-progress', listener)
    return () => ipcRenderer.removeListener('image:ai-model-progress', listener)
  },
  test: (input: {
    modelId: string
    context?: number
    role?: 'chat' | 'decision'
    message?: string
  }) => ipcRenderer.invoke('local-models:test', input),
  onProgress: (handler: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown): void => handler(payload)
    ipcRenderer.on('local-models:progress', listener)
    return () => ipcRenderer.removeListener('local-models:progress', listener)
  },
})

/**
 * Model file naming.
 *
 * The same channel the editor apps expose under this name, so the shared
 * client (`@easyoffice/ui`) finds one bridge wherever it runs.
 *
 * A global of its own rather than part of `aiOffice`: `aiOffice` is the
 * shell's home API, and an editor window that reused the name would shadow it
 * there — `window.aiOffice.setTheme` would vanish with it.
 */
const aiNamingApi = {
  suggestFileName(input: { content: string }) {
    return ipcRenderer.invoke('ai:suggest-file-name', input)
  },
}

contextBridge.exposeInMainWorld('aiNamingApi', aiNamingApi)

// The same project:* channels the editor preloads use; the home screen's
// knowledge-base ask panel keeps its thread through them. The handlers are
// registered once by the docs main process in shell mode (registerProjectIpc).
const projectApi: ProjectApi = {
  resolveChat: (args) => ipcRenderer.invoke('project:resolveChat', args),
  appendChat: (args) => ipcRenderer.invoke('project:appendChat', args),
  loadChat: (args) => ipcRenderer.invoke('project:loadChat', args),
  rebindChat: (args) => ipcRenderer.invoke('project:rebindChat', args),
  listChats: (args) => ipcRenderer.invoke('project:listChats', args),
  deleteChat: (args) => ipcRenderer.invoke('project:deleteChat', args),
}

contextBridge.exposeInMainWorld('projectApi', projectApi)

const integrationsApi: IntegrationsApi = {
  async status() {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.status)) as IntegrationsStatus
  },
  async installSkill(target) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.installSkill,
      target,
    )) as SkillInstallState
  },
  async uninstallSkill(agentId) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.uninstallSkill,
      agentId,
    )) as SkillInstallState
  },
  async sweepLegacySkillCopies() {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.sweepLegacySkillCopies,
    )) as LegacySweepResult
  },
  async pickSkillDir(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.pickSkillDir, title)
    return typeof r === 'string' ? r : null
  },
  async saveSkillZip(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.saveSkillZip, title)
    return typeof r === 'string' ? r : null
  },
  async copyText(text) {
    await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.copyText, text)
  },
  async listSkills() {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.listSkills)) as FoundSkill[]
  },
  async skillBody(path) {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.skillBody, path)) as string
  },
  async importSkillFolder(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.importSkillFolder, title)
    return (r as FoundSkill | null) ?? null
  },
  async importSkillZip(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.importSkillZip, title)
    return (r as FoundSkill | null) ?? null
  },
  async listRecommendedSkills() {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.listRecommendedSkills,
    )) as RecommendedSkill[]
  },
  async removeSkill(name) {
    await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.removeSkill, name)
  },
  async installRecommendedSkill(name) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.installRecommendedSkill,
      name,
    )) as FoundSkill
  },
}
contextBridge.exposeInMainWorld('aiOfficeIntegrations', integrationsApi)

const tabsApi: TabsApi = {
  async list() {
    const result: unknown = await ipcRenderer.invoke(TABS_CHANNELS.list)
    return Array.isArray(result) ? (result as TabSummary[]) : []
  },
  async activate(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.activate, id)
  },
  async close(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.close, id)
  },
  async showMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showMenu, x, y)
  },
  async showNewMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showNewMenu, x, y)
  },
  async showTabMenu(id, x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showTabMenu, id, x, y)
  },
  async detach(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.detach, id)
  },
  async tearOff(id, screenX, screenY) {
    const result: unknown = await ipcRenderer.invoke(TABS_CHANNELS.tearOff, id, screenX, screenY)
    return result === true
  },
  dragTornWindow(screenX, screenY) {
    ipcRenderer.send(TABS_CHANNELS.dragTornWindow, screenX, screenY)
  },
  async dockTornWindow(index) {
    await ipcRenderer.invoke(TABS_CHANNELS.dockTornWindow, index)
  },
  async endTornDrag() {
    await ipcRenderer.invoke(TABS_CHANNELS.endTornDrag)
  },
  onDockPreview(handler) {
    const listener = (_event: IpcRendererEvent, preview: { x: number } | null) =>
      handler(preview && typeof preview.x === 'number' ? { x: preview.x } : null)
    ipcRenderer.on(TABS_CHANNELS.dockPreview, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.dockPreview, listener)
  },
  reportDockIndex(index) {
    ipcRenderer.send(TABS_CHANNELS.dockIndex, index)
  },
  async showAppMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showAppMenu, x, y)
  },
  async reorder(id, toIndex) {
    await ipcRenderer.invoke(TABS_CHANNELS.reorder, id, toIndex)
  },
  onChanged(handler) {
    const listener = (_event: IpcRendererEvent, tabs: TabSummary[]) => handler(tabs)
    ipcRenderer.on(TABS_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.changed, listener)
  },
  notifyChromePressed() {
    ipcRenderer.send(TABS_CHANNELS.chromePressed)
  },
  onChromePressed(handler) {
    const listener = () => handler()
    ipcRenderer.on('app:chrome-pressed', listener)
    return () => ipcRenderer.removeListener('app:chrome-pressed', listener)
  },
  onStartRename(handler) {
    const listener = (_event: IpcRendererEvent, id: unknown) => {
      if (typeof id === 'string') handler(id)
    }
    ipcRenderer.on(TABS_CHANNELS.startRename, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.startRename, listener)
  },
}

contextBridge.exposeInMainWorld('aiOfficeTabs', tabsApi)

// open documents dragged from the OS anywhere over Home or the tab strip
installDropOpenBridge((target) => {
  if (!(target instanceof Element)) return undefined
  return (
    target.closest('[data-docs-drop-tab-id]')?.getAttribute('data-docs-drop-tab-id') ?? undefined
  )
})
