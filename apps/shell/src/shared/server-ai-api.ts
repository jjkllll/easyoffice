export interface ServerAiModelEntry {
  id: string
  displayName: string
  protocol?: 'openai-compatible' | 'openai-responses' | 'anthropic' | 'gemini'
}

export interface ServerAiModelsSnapshot {
  online: boolean
  llmModels: ServerAiModelEntry[]
  imageModels: { id: string; displayName: string }[]
  balanceMicros: number
  availableMicros?: number
  heldMicros?: number
  wechatPayEnabled: boolean
  fetchedAt: number
  error?: string
}

export interface ServerDailyTokenUsage {
  date: string
  costMicros: number
  inputTokens: number
  outputTokens: number
  cacheHitTokens: number
  requests: number
}

export interface ServerImageTaskRecord {
  id: string
  modelId: string
  displayName: string
  status: string
  billingStatus: string
  chargeMicros: number
  imageCount: number
  error: string
  startedAt: string
  finishedAt: string | null
  ts: string
}

export interface ServerBillingSummary {
  online: boolean
  wechatPayEnabled: boolean
  balanceMicros: number
  availableMicros?: number
  heldMicros?: number
  /** 记录保留天数（当前 7 天） */
  retentionDays?: number
  /** 近 7 天 Token 消费合计（微元） */
  tokenCostMicros?: number
  dailyTokenUsage?: ServerDailyTokenUsage[]
  imageTasks?: ServerImageTaskRecord[]
  ledger: {
    id: string
    kind: string
    amountMicros: number
    balanceAfterMicros: number
    availableAfterMicros?: number
    heldAfterMicros?: number
    totalAfterMicros?: number
    refType?: string
    refId?: string
    operator?: string
    note: string
    ts: string
  }[]
  calls: {
    id: string
    modelId: string
    displayName: string
    kind: string
    status: string
    billingStatus?: string
    chargeMicros?: number
    /** @deprecated 兼容旧服务端字段，等同 chargeMicros */
    costMicros: number
    holdMicros?: number
    estimated?: boolean
    startedAt?: string
    finishedAt?: string
    usage: Record<string, number | boolean>
    ts: string
  }[]
}

export interface WechatRechargeOrderResult {
  ok: boolean
  message: string
  orderId?: string
  codeUrl?: string
  amountFen?: number
  expiresAt?: string
}

export interface WechatRechargeStatusResult {
  ok: boolean
  message: string
  status?: 'pending' | 'paid' | 'closed' | 'failed'
  balanceMicros?: number
  paidAt?: string
  expiresAt?: string
}

export const SERVER_AI_CHANNELS = {
  status: 'server-ai:status',
  get: 'server-ai:get',
  billing: 'server-ai:billing',
  createRecharge: 'server-ai:create-recharge',
  rechargeStatus: 'server-ai:recharge-status',
} as const
