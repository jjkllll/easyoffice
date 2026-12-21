import type { AppConfig } from '../config.js'
import { tencentCloudRequest } from '../lib/tencent-cloud.js'
import type { EmailSender } from './email-code.js'

const SES_HOST = 'ses.tencentcloudapi.com'
const SES_SERVICE = 'ses'
const SES_VERSION = '2020-10-02'

export type SesSendOptions = {
  fromEmail: string
  fromName?: string
  templateId?: string
  siteName: string
  to: string
  code: string
  ttlMin: number
}

export function buildSesEmailPayload(opts: SesSendOptions): Record<string, unknown> {
  const from = opts.fromName ? `${opts.fromName} <${opts.fromEmail}>` : opts.fromEmail
  const subject = `${opts.siteName} 登录验证码`

  if (opts.templateId) {
    return {
      FromEmailAddress: from,
      Destination: [opts.to],
      Subject: subject,
      Template: {
        TemplateID: opts.templateId,
        TemplateData: JSON.stringify({ code: opts.code }),
      },
    }
  }

  const text = `您的 ${opts.siteName} 登录验证码是：${opts.code}，${opts.ttlMin} 分钟内有效。如非本人操作，请忽略此邮件。`
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.6">`,
    `<p>您的 ${opts.siteName} 登录验证码是：</p>`,
    `<p style="font-size:24px;font-weight:bold;letter-spacing:4px">${opts.code}</p>`,
    `<p>${opts.ttlMin} 分钟内有效，请勿泄露给他人。如非本人操作，请忽略此邮件。</p>`,
    `</div>`,
  ].join('')

  return {
    FromEmailAddress: from,
    Destination: [opts.to],
    Subject: subject,
    Simple: {
      Html: Buffer.from(html, 'utf8').toString('base64'),
      Text: Buffer.from(text, 'utf8').toString('base64'),
    },
  }
}

export function createSesEmailSender(
  config: AppConfig,
  overrides: Partial<Pick<import('../lib/tencent-cloud.js').TencentCloudRequestOptions, 'fetchImpl' | 'now'>> = {},
): EmailSender {
  if (!config.tencentSecretId || !config.tencentSecretKey) {
    throw new Error('EMAIL_PROVIDER=ses 缺少腾讯云密钥')
  }
  if (!config.sesFromEmail) {
    throw new Error('EMAIL_PROVIDER=ses 缺少 SES_FROM_EMAIL')
  }
  const secretId = config.tencentSecretId
  const secretKey = config.tencentSecretKey
  return async (to, code, ttlMin) => {
    const payload = buildSesEmailPayload({
      fromEmail: config.sesFromEmail,
      fromName: config.sesFromName || undefined,
      templateId: config.sesTemplateId || undefined,
      siteName: config.siteName,
      to,
      code,
      ttlMin,
    })
    await tencentCloudRequest({
      service: SES_SERVICE,
      host: SES_HOST,
      action: 'SendEmail',
      version: SES_VERSION,
      region: config.sesRegion,
      payload,
      secretId,
      secretKey,
      ...overrides,
    })
  }
}
