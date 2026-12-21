import { createHash, createHmac } from 'node:crypto'

const TC3_ALGORITHM = 'TC3-HMAC-SHA256'
const CONTENT_TYPE = 'application/json; charset=utf-8'

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function hmacSha256(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

export type TencentCloudRequestOptions = {
  service: string
  host: string
  action: string
  version: string
  region?: string
  payload: Record<string, unknown>
  secretId: string
  secretKey: string
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

/** 腾讯云 API 3.0 TC3-HMAC-SHA256 签名请求（POST JSON）。 */
export async function tencentCloudRequest<T = Record<string, unknown>>(
  opts: TencentCloudRequestOptions,
): Promise<T> {
  const body = JSON.stringify(opts.payload)
  const timestamp = Math.floor((opts.now ?? Date.now)() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const actionLower = opts.action.toLowerCase()
  const signedHeaders = 'content-type;host;x-tc-action'
  const canonicalHeaders = `content-type:${CONTENT_TYPE}\nhost:${opts.host}\nx-tc-action:${actionLower}\n`
  const canonicalRequest = [
    'POST',
    '/',
    '',
    `${canonicalHeaders}\n${signedHeaders}`,
    sha256Hex(body),
  ].join('\n')

  const credentialScope = `${date}/${opts.service}/tc3_request`
  const stringToSign = [
    TC3_ALGORITHM,
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const secretDate = hmacSha256(`TC3${opts.secretKey}`, date)
  const secretService = hmacSha256(secretDate, opts.service)
  const secretSigning = hmacSha256(secretService, 'tc3_request')
  const signature = createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex')
  const authorization = `${TC3_ALGORITHM} Credential=${opts.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const headers: Record<string, string> = {
    'Content-Type': CONTENT_TYPE,
    'Host': opts.host,
    'X-TC-Action': opts.action,
    'X-TC-Version': opts.version,
    'X-TC-Timestamp': String(timestamp),
    'Authorization': authorization,
  }
  if (opts.region) headers['X-TC-Region'] = opts.region

  const fetchImpl = opts.fetchImpl ?? fetch
  const res = await fetchImpl(`https://${opts.host}/`, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  })

  const text = await res.text()
  let parsed: { Response?: Record<string, unknown> & { Error?: { Code?: string; Message?: string }; RequestId?: string } }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new Error(`腾讯云 API ${opts.action} 返回非 JSON 响应（HTTP ${res.status}）`)
  }
  const response = parsed.Response
  if (!response) {
    throw new Error(`腾讯云 API ${opts.action} 响应缺少 Response 字段（HTTP ${res.status}）`)
  }
  if (!res.ok || response.Error) {
    const err = response.Error
    const detail = err
      ? `${err.Code ?? 'Error'}: ${err.Message ?? ''}${response.RequestId ? `（RequestId=${response.RequestId}）` : ''}`
      : `HTTP ${res.status}`
    throw new Error(`腾讯云 API ${opts.action} 调用失败：${detail}`)
  }
  return response as T
}
