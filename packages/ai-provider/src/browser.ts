/** Browser-safe settings surface. Keep Node-backed transports out of renderer bundles. */
export type {
  AiCustomCompat,
  AiCustomEndpoint,
  AiCustomModelProfile,
  AiCustomProfile,
  AiCustomProtocol,
  AiProviderConfig,
  AiProviderId,
  AiProviderMeta,
  AiSettings,
  AiLocalDecisionSettings,
  AiLocalDownloadSource,
  AiLocalLlmSettings,
  AiLocalPriority,
  AiLocalRoute,
  CodexModelCatalog,
} from './types'
export {
  AI_PROVIDERS,
  activeProvider,
  cloudToolsEnabled,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_MAX_OUTPUT_TOKENS,
  MIN_MAX_OUTPUT_TOKENS,
  clampMaxOutputTokens,
} from './providers'
export {
  activeCustomEndpoint,
  customEndpointLabel,
  newCustomEndpointId,
  removeCustomEndpoint,
  resolveCustomEndpoints,
  selectCustomEndpoint,
  upsertCustomEndpoint,
} from './custom-endpoints'
export {
  AI_CUSTOM_PROTOCOLS,
  declaredModelProfile,
  normalizeCustomProfile,
  resolveCustomProfile,
} from './custom-profile'
export type { ResolvedCustomProfile } from './custom-profile'
export { endpointSupportsVision, getProviderAdapter, modelLacksVision } from './registry'
export { pcmToWav } from './voice-transcribe'
export { chunkHasSpeech, createSpeechGate, frameRms, hasSpeechEnergy } from './speech-energy'
export type { SpeechEnergyOptions, SpeechGate } from './speech-energy'
export type {
  VoiceStreamErrorCode,
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceTranscribeAudio,
  VoiceTranscribeErrorCode,
  VoiceTranscribeResult,
} from './voice-transcribe'
export { thinkingShapeFor, type ThinkingEffort, type ThinkingShape } from './thinking-effort'
export {
  AI_MEDIA_PROVIDERS,
  activeMediaConfig,
  imageGenerationAvailable,
  mediaAnalysisAvailable,
} from './media'
export { imageDimensions, type ImageDimensions } from './image-output-size'
export { AI_SEARCH_PROVIDERS } from './search-settings'
export {
  DEFAULT_VOICE_MODEL_ID,
  VOICE_CLOUD_MODELS,
  VOICE_DOWNLOAD_SOURCES,
  VOICE_ENGINES,
  VOICE_MODEL_CATALOG,
  VOICE_MODES,
  VOICE_RUNTIMES,
  defaultAiVoiceSettings,
  findVoiceModel,
  normalizeAiVoiceSettings,
  voiceModelArchiveUrl,
  voiceModelDownloadBytes,
  voiceModelFileNames,
  voiceModelFileUrl,
  voiceModelLooksInstalled,
  voiceModelSelectable,
} from './voice-settings'
export type {
  AiVoiceCloudSettings,
  AiVoiceEngine,
  VoiceDownloadSource,
  AiVoiceInputSettings,
  AiVoiceLocalSettings,
  AiVoiceMode,
  AiVoiceRuntime,
  AiVoiceSpeakerMode,
  AiVoiceSettings,
  VoiceModelFamily,
  VoiceModelMeta,
  VoiceModelMirror,
  VoiceModelRelease,
  VoiceModelRole,
  VoiceModelRuntime,
  VoiceModelSource,
} from './voice-settings'
