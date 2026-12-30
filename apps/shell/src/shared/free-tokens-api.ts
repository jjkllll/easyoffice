// Shared contract for the 免费 Token catalog / local free pool (main ↔ preload ↔ renderer).

export type FreeTokenRegion = 'cn' | 'intl' | 'both'
export type FreeTokenClaimMode = 'manual-key' | 'oauth' | 'device-code'
export type FreeTokenProtocol = 'openai-compatible' | 'anthropic' | 'gemini'

export interface FreeTokenLimits {
  rpm?: number
  rpd?: number
  tpm?: number
  tpd?: number
}

export interface FreeTokenProvider {
  id: string
  name: string
  region: FreeTokenRegion
  directInCn: boolean
  claimMode: FreeTokenClaimMode
  protocol: FreeTokenProtocol
  baseUrl: string
  website?: string
  loginUrl?: string
  claimUrl?: string
  models: string[]
  defaultModel?: string
  freeTier: string
  limits?: FreeTokenLimits
  steps: string[]
  notes?: string
  tags?: string[]
  enabled: boolean
  sortOrder: number
  minAppVersion?: string
}

export interface FreeTokenCatalog {
  updatedAt: string
  version: number
  title: string
  intro: string
  announcement: string
  providers: FreeTokenProvider[]
}

export type FreeTokenCatalogSource = 'network' | 'cache' | 'none'

export interface FreeTokenCatalogSnapshot {
  catalog: FreeTokenCatalog | null
  fetchedAt: string | null
  source: FreeTokenCatalogSource
  error?: string
}

export interface FreeTokenPoolProvider {
  providerId: string
  keyHint: string
  addedAt?: string
  updatedAt?: string
  enabled: boolean
  /** false for a key saved locally but not yet verified/connected to the pool */
  verified: boolean
}

export interface FreeTokenPoolStatus {
  providers: FreeTokenPoolProvider[]
  gatewayReady: boolean
  endpointId: string
}

export interface FreeTokenActionResult {
  ok: boolean
  message: string
  status?: FreeTokenPoolStatus | undefined
  model?: string | undefined
}

export type FreeTokenLinkKind = 'claim' | 'website' | 'login'

export interface FreeTokenReachability {
  reachable: boolean
  checkedAt: string
  error?: string
}

export type FreeTokenReachabilityMap = Record<string, FreeTokenReachability>

export const FREE_TOKEN_ENDPOINT_ID = 'easyoffice-free-pool'
export const FREE_TOKEN_MODEL_ID = 'auto'

export const FREE_TOKEN_CHANNELS = {
  getCatalog: 'free-tokens:get-catalog',
  getStatus: 'free-tokens:get-status',
  saveKey: 'free-tokens:save-key',
  saveKeyOnly: 'free-tokens:save-key-only',
  removeKey: 'free-tokens:remove-key',
  openLink: 'free-tokens:open-link',
  activate: 'free-tokens:activate',
  probe: 'free-tokens:probe',
} as const
