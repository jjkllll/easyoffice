import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

async function launchWithDecision(shadow: boolean) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-html-decision-'))
  const fixture = join(userDataDir, 'decision.html')
  writeFileSync(fixture, '<!doctype html><html><body><p>alpha beta</p></body></html>')
  const settings = defaultAiSettings()
  settings.provider = 'custom'
  settings.providers.custom = { apiKey: 'stub', model: 'stub-model', baseUrl: 'http://127.0.0.1:9/v1' }
  settings.localLlm = {
    priority: 'cloud-first',
    decision: {
      enabled: true,
      shadow,
      modelId: 'kev-4b-q4km',
      route: 'tool-turns',
      fallbackToMain: true,
      context: 8192,
      maxTokens: 1024,
      temperature: 0.2,
      jsonMode: true,
    },
  }
  writeFileSync(join(userDataDir, 'ai-settings.json'), JSON.stringify(resolveCustomEndpoints(settings)))
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'html-ai-decision',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixture)
  const html = await waitForPageWithUrl(launched.app, '://html/')
  await html.waitForSelector('.ai-input-box textarea, .ai-rail', { timeout: 60_000 })
  const rail = html.locator('.ai-rail')
  if ((await rail.count()) > 0) await rail.first().click()
  const composer = html.locator('.ai-input-box textarea')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  return { launched, html, composer }
}

async function stubDecision(app: Awaited<ReturnType<typeof launchShell>>['app']) {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __routeCalls?: unknown[]; __aiCalls?: number }
    g.__routeCalls = []
    g.__aiCalls = 0
    ipcMain.removeHandler('local-models:decision-ready')
    ipcMain.handle('local-models:decision-ready', () => true)
    ipcMain.removeHandler('local-models:route')
    ipcMain.handle('local-models:route', (_event, raw: unknown) => {
      g.__routeCalls!.push(raw)
      return {
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'html.replace-text', label: '替换文本' },
        confidence: 0.95,
        alternatives: [],
        latencyMs: 1,
      }
    })
    ipcMain.removeHandler('ai:stream')
    ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
      const g2 = globalThis as unknown as { __aiCalls: number }
      g2.__aiCalls += 1
      const send = (chunk: Record<string, unknown>) => {
        if (!event.sender.isDestroyed())
          event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
      }
      setTimeout(() => {
        send({ type: 'delta', text: 'LLM_OK' })
        send({ type: 'done' })
      }, 20)
    })
  })
}

test('HTML pre-route executes replace-text without the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, html, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app)
    await composer.fill('请确认把 alpha 替换成 gamma')
    await composer.press('Enter')
    await expect(html.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'html-ai-preroute')
  }
})

test('HTML pre-route shadow records the route and leaves the request to the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, html, composer } = await launchWithDecision(true)
  try {
    await stubDecision(launched.app)
    await composer.fill('整理网页文案')
    await composer.press('Enter')
    await expect(html.locator('.ai-chat')).toContainText('LLM_OK', { timeout: 30_000 })
    await expect(html.locator('.ai-chat')).not.toContainText('已执行')
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: Array<{ shadow?: boolean }> }
      return { ai: g.__aiCalls, shadow: g.__routeCalls.map((r) => r.shadow) }
    })
    expect(result.ai).toBeGreaterThan(0)
    expect(result.shadow).toEqual([true])
  } finally {
    await closeAndSaveVideo(launched, 'html-ai-shadow')
  }
})

test('HTML quick command replaces text without decision or main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, html, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app)
    await composer.fill('把 alpha 替换成 gamma')
    await composer.press('Enter')
    await expect(html.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'html-ai-quick')
  }
})
