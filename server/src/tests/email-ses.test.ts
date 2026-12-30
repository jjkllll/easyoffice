import { describe, expect, it } from 'vitest'
import { buildSesEmailPayload } from '../services/email-ses.js'

describe('Tencent SES email payload', () => {
  it('sends template mail with TriggerType 1 and mapped name/code variables', () => {
    const payload = buildSesEmailPayload({
      fromEmail: 'easyoffice@easyoffice.top',
      fromName: 'EasyOffice',
      templateId: '76912',
      siteName: 'EasyOffice',
      to: 'user@example.com',
      code: '123456',
      ttlMin: 10,
      purpose: 'password-reset',
    })
    expect(payload).toMatchObject({
      FromEmailAddress: 'EasyOffice <easyoffice@easyoffice.top>',
      Destination: ['user@example.com'],
      Subject: 'EasyOffice 密码找回验证码',
      TriggerType: 1,
      Template: { TemplateID: 76912 },
    })
    expect(JSON.parse((payload.Template as { TemplateData: string }).TemplateData)).toEqual({
      name: 'EasyOffice',
      code: '123456',
    })
  })

  it('uses the login subject for login codes', () => {
    const payload = buildSesEmailPayload({
      fromEmail: 'easyoffice@easyoffice.top',
      templateId: '76912',
      siteName: 'EasyOffice',
      to: 'user@example.com',
      code: '654321',
      ttlMin: 10,
      purpose: 'login',
    })
    expect(payload.Subject).toBe('EasyOffice 登录验证码')
    expect(payload.TriggerType).toBe(1)
  })
})
