export type DbDriver = 'cloudbase' | 'memory'
export type EmailProvider = 'console' | 'ses'

export type CosConfig = {
  enabled: boolean
  region: string
  bucket: string
  secretId: string
  secretKey: string
  keyPrefix: string
}

export type AppConfig = {
  port: number
  /** 腾讯云 COS（私有读写）：用户文件只存对象地址，不存文件内容 */
  cos: CosConfig
  host: string
  dbDriver: DbDriver
  memoryDbFile?: string
  emailProvider: EmailProvider
  sesRegion: string
  sesFromEmail: string
  sesFromName: string
  sesTemplateId: string
  tcbEnvId?: string
  tencentSecretId?: string
  tencentSecretKey?: string
  adminEmails: string[]
  adminPassword?: string
  /** CI 发布接口鉴权令牌（X-Release-Token）；未配置时发布接口禁用 */
  releaseToken?: string
  tokenPepper: string
  publicSiteUrl: string
  publicApiUrl: string
  publicDlUrl: string
  corsOrigins: string[]
  trustedIpHeader: string
  heartbeatIntervalSec: number
  heartbeatMaxGapSec: number
  sessionTtlDays: number
  loginCodeTtlMin: number
  siteName: string
  siteDescription: string
  siteVersion: string
  siteBilibiliBv: string
  siteBilibiliUrl: string
  exposeDevCode: boolean
  /** 邮箱验证码登录/注册开关：默认仅 EMAIL_PROVIDER=ses 时开启，可用 EMAIL_LOGIN_ENABLED 显式覆盖 */
  emailLoginEnabled: boolean
}

function num(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const isProduction = env.NODE_ENV === 'production'
  const dbDriver: DbDriver =
    env.DB_DRIVER === 'cloudbase' || env.DB_DRIVER === 'memory'
      ? env.DB_DRIVER
      : isProduction
        ? 'cloudbase'
        : 'memory'

  const tokenPepper =
    env.TOKEN_PEPPER?.trim() ||
    (dbDriver === 'memory' && !isProduction ? 'dev-insecure-pepper' : '')
  if (!tokenPepper) {
    throw new Error('缺少必填环境变量 TOKEN_PEPPER（高熵随机串）')
  }
  if (isProduction && tokenPepper === 'dev-insecure-pepper') {
    throw new Error('生产环境不允许使用开发用 TOKEN_PEPPER')
  }

  // 默认使用已确认的云开发环境 able-mackerel-d9gb19c0q062dfc0a
  const tcbEnvId = env.TCB_ENV_ID?.trim() || 'able-mackerel-d9gb19c0q062dfc0a'
  const tencentSecretId = env.TENCENTCLOUD_SECRET_ID?.trim() || undefined
  const tencentSecretKey = env.TENCENTCLOUD_SECRET_KEY?.trim() || undefined

  const cosRegion = env.COS_REGION?.trim() || ''
  const cosBucket = env.COS_BUCKET?.trim() || ''
  const cosSecretId = env.COS_SECRET_ID?.trim() || tencentSecretId || ''
  const cosSecretKey = env.COS_SECRET_KEY?.trim() || tencentSecretKey || ''
  const cosKeyPrefix = `/${env.COS_KEY_PREFIX?.trim() || 'user-files/'}`
    .replace(/^\/+/, '')
    .replace(/\/?$/, '/')
  const cos: CosConfig = {
    enabled: Boolean(cosRegion && cosBucket && cosSecretId && cosSecretKey),
    region: cosRegion,
    bucket: cosBucket,
    secretId: cosSecretId,
    secretKey: cosSecretKey,
    keyPrefix: cosKeyPrefix,
  }

  if (dbDriver === 'cloudbase' && (!tcbEnvId || !tencentSecretId || !tencentSecretKey)) {
    throw new Error(
      'DB_DRIVER=cloudbase 时必须配置 TCB_ENV_ID / TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY',
    )
  }

  const emailProviderRaw = env.EMAIL_PROVIDER?.trim() || 'console'
  if (emailProviderRaw !== 'console' && emailProviderRaw !== 'ses') {
    throw new Error(`不支持的 EMAIL_PROVIDER=${emailProviderRaw}（可选 console | ses）`)
  }
  const emailProvider: EmailProvider = emailProviderRaw

  const sesRegion = env.SES_REGION?.trim() || 'ap-guangzhou'
  const sesFromEmail = env.SES_FROM_EMAIL?.trim() || ''
  const sesFromName = env.SES_FROM_NAME?.trim() || ''
  const sesTemplateId = env.SES_TEMPLATE_ID?.trim() || ''

  if (emailProvider === 'ses') {
    if (!tencentSecretId || !tencentSecretKey) {
      throw new Error(
        'EMAIL_PROVIDER=ses 时必须配置 TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY',
      )
    }
    if (!sesFromEmail) {
      throw new Error('EMAIL_PROVIDER=ses 时必须配置 SES_FROM_EMAIL（SES 控制台已验证的发信地址）')
    }
  }

  const emailLoginEnabledRaw = env.EMAIL_LOGIN_ENABLED?.trim().toLowerCase()
  const emailLoginEnabled =
    emailLoginEnabledRaw === 'true' || emailLoginEnabledRaw === '1'
      ? true
      : emailLoginEnabledRaw === 'false' || emailLoginEnabledRaw === '0'
        ? false
        : emailProvider === 'ses'

  const heartbeatIntervalSec = num(env.HEARTBEAT_INTERVAL_SEC, 300)
  const heartbeatMaxGapSec = num(env.HEARTBEAT_MAX_GAP_SEC, Math.max(600, heartbeatIntervalSec * 2))

  return {
    port: num(env.PORT, 3000),
    cos,
    host: env.HOST?.trim() || '127.0.0.1',
    dbDriver,
    memoryDbFile: env.MEMORY_DB_FILE?.trim() || undefined,
    emailProvider,
    sesRegion,
    sesFromEmail,
    sesFromName,
    sesTemplateId,
    tcbEnvId,
    tencentSecretId,
    tencentSecretKey,
    adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    adminPassword: env.ADMIN_PASSWORD?.trim() || undefined,
    releaseToken: env.RELEASE_TOKEN?.trim() || undefined,
    tokenPepper,
    publicSiteUrl: env.PUBLIC_SITE_URL?.trim() || 'https://www.jjkllll.top',
    publicApiUrl: env.PUBLIC_API_URL?.trim() || 'https://api.jjkllll.top',
    publicDlUrl: env.PUBLIC_DL_URL?.trim() || 'https://dl.jjkllll.top/easyoffice/',
    corsOrigins: list(env.CORS_ORIGINS),
    trustedIpHeader: (env.TRUSTED_IP_HEADER?.trim() || 'x-real-ip').toLowerCase(),
    heartbeatIntervalSec,
    heartbeatMaxGapSec,
    sessionTtlDays: num(env.SESSION_TTL_DAYS, 30),
    loginCodeTtlMin: num(env.LOGIN_CODE_TTL_MIN, 10),
    siteName: env.SITE_NAME?.trim() || 'EasyOffice',
    siteDescription: env.SITE_DESCRIPTION?.trim() || '本地优先的 AI 办公套件',
    siteVersion: env.SITE_VERSION?.trim() || '',
    siteBilibiliBv: env.SITE_BILIBILI_BV?.trim() || '',
    siteBilibiliUrl: env.SITE_BILIBILI_URL?.trim() || '',
    exposeDevCode: emailProvider === 'console' && !isProduction,
    emailLoginEnabled,
  }
}
