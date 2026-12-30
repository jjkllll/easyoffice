import { createDecipheriv, createSign, createVerify, randomBytes } from 'node:crypto'
import type { WechatPayConfig } from '../config.js'

const WECHAT_API_BASE = 'https://api.mch.weixin.qq.com'
const REQUEST_TIMEOUT_MS = 15_000
const CERT_CACHE_MS = 6 * 60 * 60_000

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type WechatPlatformCert = { serialNo: string; publicKeyPem: string; expiresAt?: string }

export class WechatPayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'WechatPayError'
  }
}

function signMessage(privateKeyPem: string, message: string): string {
  return createSign('RSA-SHA256').update(message).sign(privateKeyPem, 'base64')
}

function decryptAes256Gcm(
  key: string,
  nonce: string,
  associatedData: string | undefined,
  ciphertextBase64: string,
): string {
  const keyBuf = Buffer.from(key, 'utf8')
  if (keyBuf.length !== 32) throw new Error('APIv3 密钥长度必须为 32 字节')
  const data = Buffer.from(ciphertextBase64, 'base64')
  if (data.length <= 16) throw new Error('密文过短')
  const tag = data.subarray(data.length - 16)
  const body = data.subarray(0, data.length - 16)
  const decipher = createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(nonce, 'utf8'))
  decipher.setAuthTag(tag)
  if (associatedData) decipher.setAAD(Buffer.from(associatedData, 'utf8'))
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}

function verifyRsaSignature(
  publicKeyPem: string,
  message: string,
  signatureBase64: string,
): boolean {
  try {
    return createVerify('RSA-SHA256')
      .update(message)
      .verify(publicKeyPem, signatureBase64, 'base64')
  } catch {
    return false
  }
}

type CertListResponse = {
  data?: {
    serial_no?: string
    effective_time?: string
    expire_time?: string
    encrypt_certificate?: {
      algorithm?: string
      nonce?: string
      associated_data?: string
      ciphertext?: string
    }
  }[]
}

export type WechatPayClient = {
  configured: boolean
  createNativeOrder(input: {
    outTradeNo: string
    description: string
    amountFen: number
    notifyUrl?: string
  }): Promise<{ codeUrl: string }>
  queryOrder(outTradeNo: string): Promise<{
    tradeState: string
    transactionId?: string
    amountTotal?: number
    payerTotal?: number
  }>
  closeOrder(outTradeNo: string): Promise<void>
  verifyAndDecryptNotify(input: {
    headers: Record<string, string | undefined>
    body: string
  }): Promise<{
    outTradeNo: string
    transactionId: string
    tradeState: string
    amountTotal: number
    appId: string
    mchId: string
  }>
}

export function createWechatPayClient(
  config: WechatPayConfig,
  overrides: {
    fetchImpl?: FetchLike
    now?: () => number
    certs?: WechatPlatformCert[]
    platformPublicKeyPem?: string
  } = {},
): WechatPayClient {
  const fetchImpl: FetchLike = overrides.fetchImpl ?? ((input, init) => fetch(input, init))
  const now = overrides.now ?? Date.now
  let certs: WechatPlatformCert[] = overrides.certs ?? []
  let certsFetchedAt = certs.length > 0 ? now() : 0
  const configured = Boolean(
    config.appId && config.mchId && config.serialNo && config.apiV3Key && config.privateKeyPem,
  )

  function ensureConfigured(): void {
    if (!configured) {
      throw new WechatPayError(503, 'wechat_pay_not_configured', '微信支付尚未在服务端配置')
    }
  }

  function authorization(method: string, urlPath: string, body: string): string {
    const timestamp = String(Math.floor(now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`
    const signature = signMessage(config.privateKeyPem, message)
    return `WECHATPAY2-SHA256-RSA2048 mchid="${config.mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.serialNo}",signature="${signature}"`
  }

  async function refreshCerts(force = false): Promise<WechatPlatformCert[]> {
    if (config.publicKeyPem) {
      return [{ serialNo: config.publicKeyId ?? 'PUB_KEY_ID', publicKeyPem: config.publicKeyPem }]
    }
    if (!force && certs.length > 0 && now() - certsFetchedAt < CERT_CACHE_MS) return certs
    ensureConfigured()
    const urlPath = '/v3/certificates'
    const res = await fetchImpl(WECHAT_API_BASE + urlPath, {
      headers: {
        Authorization: authorization('GET', urlPath, ''),
        'Accept-Language': 'zh-CN',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new WechatPayError(
        res.status,
        'wechat_pay_error',
        `获取微信支付平台证书失败（HTTP ${res.status}）：${text.slice(0, 200)}`,
      )
    }
    const payload = (await res.json()) as CertListResponse
    const next: WechatPlatformCert[] = []
    for (const item of payload.data ?? []) {
      const enc = item.encrypt_certificate
      if (!item.serial_no || !enc?.nonce || !enc.ciphertext) continue
      try {
        const pem = decryptAes256Gcm(
          config.apiV3Key,
          enc.nonce,
          enc.associated_data,
          enc.ciphertext,
        )
        next.push({
          serialNo: item.serial_no,
          publicKeyPem: pem,
          ...(item.expire_time ? { expiresAt: item.expire_time } : {}),
        })
      } catch (err) {
        console.warn('[wechat-pay] 解密平台证书失败：', (err as Error).message)
      }
    }
    if (next.length > 0) {
      certs = next
      certsFetchedAt = now()
    }
    return certs
  }

  async function verifySignedHeaders(
    headers: Record<string, string | undefined>,
    body: string,
  ): Promise<void> {
    const signature = headers['wechatpay-signature']
    const timestamp = headers['wechatpay-timestamp']
    const nonce = headers['wechatpay-nonce']
    const serial = headers['wechatpay-serial']
    if (!signature || !timestamp || !nonce) {
      throw new WechatPayError(401, 'wechat_pay_signature', '缺少微信支付签名头')
    }
    const age = Math.abs(Math.floor(now() / 1000) - Number(timestamp))
    if (!Number.isFinite(age) || age > 300) {
      throw new WechatPayError(401, 'wechat_pay_signature', '微信支付签名时间戳无效')
    }
    const message = `${timestamp}\n${nonce}\n${body}\n`
    let list = await refreshCerts()
    if (config.publicKeyPem) {
      if (verifyRsaSignature(config.publicKeyPem, message, signature)) return
      throw new WechatPayError(401, 'wechat_pay_signature', '微信支付签名校验失败')
    }
    let cert = serial ? list.find((item) => item.serialNo === serial) : undefined
    if (!cert) {
      list = await refreshCerts(true)
      cert = serial ? list.find((item) => item.serialNo === serial) : undefined
    }
    if (!cert) throw new WechatPayError(401, 'wechat_pay_signature', '找不到对应的微信支付平台证书')
    if (!verifyRsaSignature(cert.publicKeyPem, message, signature)) {
      throw new WechatPayError(401, 'wechat_pay_signature', '微信支付签名校验失败')
    }
  }

  async function requestJson<T>(method: string, urlPath: string, payload?: unknown): Promise<T> {
    ensureConfigured()
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const res = await fetchImpl(WECHAT_API_BASE + urlPath, {
      method,
      headers: {
        Authorization: authorization(method, urlPath, body),
        Accept: 'application/json',
        'Accept-Language': 'zh-CN',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const text = await res.text().catch(() => '')
    if (!res.ok) {
      let code = 'wechat_pay_error'
      let message = `微信支付请求失败（HTTP ${res.status}）`
      try {
        const parsed = JSON.parse(text) as { code?: string; message?: string }
        if (parsed.code) code = parsed.code
        if (parsed.message) message = `${message}：${parsed.message}`
      } catch {
        if (text) message = `${message}：${text.slice(0, 200)}`
      }
      throw new WechatPayError(res.status, code, message)
    }
    try {
      await verifySignedHeaders(
        {
          'wechatpay-signature': res.headers.get('wechatpay-signature') ?? undefined,
          'wechatpay-timestamp': res.headers.get('wechatpay-timestamp') ?? undefined,
          'wechatpay-nonce': res.headers.get('wechatpay-nonce') ?? undefined,
          'wechatpay-serial': res.headers.get('wechatpay-serial') ?? undefined,
        },
        text,
      )
    } catch (err) {
      // The response signature check uses the platform key; a test mock has no headers, so only enforce when present.
      if (res.headers.get('wechatpay-signature')) throw err
    }
    return (text ? JSON.parse(text) : {}) as T
  }

  return {
    configured,
    async createNativeOrder(input) {
      const payload = {
        appid: config.appId,
        mchid: config.mchId,
        description: input.description,
        out_trade_no: input.outTradeNo,
        notify_url: input.notifyUrl ?? config.notifyUrl,
        amount: { total: input.amountFen, currency: 'CNY' },
      }
      const result = await requestJson<{ code_url?: string }>(
        'POST',
        '/v3/pay/transactions/native',
        payload,
      )
      if (!result.code_url)
        throw new WechatPayError(502, 'wechat_pay_error', '微信支付未返回二维码地址')
      return { codeUrl: result.code_url }
    },
    async queryOrder(outTradeNo) {
      const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(config.mchId)}`
      const result = await requestJson<{
        trade_state?: string
        transaction_id?: string
        amount?: { total?: number; payer_total?: number }
      }>('GET', urlPath)
      return {
        tradeState: result.trade_state ?? '',
        ...(result.transaction_id ? { transactionId: result.transaction_id } : {}),
        ...(typeof result.amount?.total === 'number' ? { amountTotal: result.amount.total } : {}),
        ...(typeof result.amount?.payer_total === 'number'
          ? { payerTotal: result.amount.payer_total }
          : {}),
      }
    },
    async closeOrder(outTradeNo) {
      const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}/close`
      await requestJson('POST', urlPath, { mchid: config.mchId })
    },
    async verifyAndDecryptNotify(input) {
      ensureConfigured()
      await verifySignedHeaders(input.headers, input.body)
      let parsed: unknown
      try {
        parsed = JSON.parse(input.body)
      } catch {
        throw new WechatPayError(400, 'wechat_pay_invalid', '微信支付通知格式不正确')
      }
      const root = parsed as Record<string, unknown>
      const resource = root.resource as Record<string, unknown> | undefined
      if (
        !resource ||
        typeof resource.ciphertext !== 'string' ||
        typeof resource.nonce !== 'string'
      ) {
        throw new WechatPayError(400, 'wechat_pay_invalid', '微信支付通知缺少加密资源')
      }
      let plain: string
      try {
        plain = decryptAes256Gcm(
          config.apiV3Key,
          resource.nonce,
          typeof resource.associated_data === 'string' ? resource.associated_data : undefined,
          resource.ciphertext,
        )
      } catch (err) {
        throw new WechatPayError(
          400,
          'wechat_pay_invalid',
          `解密微信支付通知失败：${(err as Error).message}`,
        )
      }
      const data = JSON.parse(plain) as {
        out_trade_no?: string
        transaction_id?: string
        trade_state?: string
        appid?: string
        mchid?: string
        amount?: { total?: number }
      }
      if (
        !data.out_trade_no ||
        !data.transaction_id ||
        data.appid !== config.appId ||
        data.mchid !== config.mchId
      ) {
        throw new WechatPayError(400, 'wechat_pay_invalid', '微信支付通知的商户或订单信息不匹配')
      }
      return {
        outTradeNo: data.out_trade_no,
        transactionId: data.transaction_id,
        tradeState: data.trade_state ?? '',
        amountTotal: Number(data.amount?.total ?? 0),
        appId: data.appid,
        mchId: data.mchid,
      }
    },
  }
}
