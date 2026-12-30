export interface ServiceAccount {
  userId: string
  seq?: number
  email: string
  status: 'active' | 'disabled'
  createdAt: string
  registerIp?: string
  loginCount: number
  usageCount: number
  usageSec: number
  isAdmin?: boolean
}

export interface ServiceAuthSnapshot {
  loggedIn: boolean
  user: ServiceAccount | null
  error?: string
}

export interface ServiceAuthResult {
  ok: boolean
  message: string
  user?: ServiceAccount
}

export const SERVICE_AUTH_CHANNELS = {
  getStatus: 'service-auth:status',
  login: 'service-auth:login',
  register: 'service-auth:register',
  logout: 'service-auth:logout',
  requestPasswordReset: 'service-auth:request-password-reset',
  verifyPasswordReset: 'service-auth:verify-password-reset',
  confirmPasswordReset: 'service-auth:confirm-password-reset',
} as const
