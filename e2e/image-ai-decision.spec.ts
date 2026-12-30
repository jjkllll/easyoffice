import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, 'assets/camera-exif.jpg')

async function launchWithDecision(shadow: boolean) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-image-decision-'))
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
    videoDir: 'image-ai-decision',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixture)
  const image = await waitForPageWithUrl(launched.app, '://image/')
  const composer = image.locator('.ai-input-box textarea')
  if ((await composer.count()) === 0 || !(await composer.isVisible())) {
    const toggle = image.getByRole('button', { name: 'EasyOffice AI' })
    if ((await toggle.count()) > 0) await toggle.first().click()
  }
  await expect(composer).toBeVisible({ timeout: 30_000 })
  return { launched, image, composer }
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
        skill: { id: 'image.rotate-enhance', label: '旋转图片' },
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

test('Image pre-route executes rotate without the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, image, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app)
    await composer.fill('顺时针旋转90度告诉我效果')
    await composer.press('Enter')
    await expect(image.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'image-ai-preroute')
  }
})

test('Image pre-route shadow records the route and leaves the request to the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, image, composer } = await launchWithDecision(true)
  try {
    await stubDecision(launched.app)
    await composer.fill('顺时针旋转90度告诉我效果')
    await composer.press('Enter')
    await expect(image.locator('.ai-chat')).toContainText('LLM_OK', { timeout: 30_000 })
    await expect(image.locator('.ai-chat')).not.toContainText('已执行')
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: Array<{ shadow?: boolean }> }
      return { ai: g.__aiCalls, shadow: g.__routeCalls.map((r) => r.shadow) }
    })
    expect(result.ai).toBeGreaterThan(0)
    expect(result.shadow).toEqual([true])
  } finally {
    await closeAndSaveVideo(launched, 'image-ai-shadow')
  }
})

test('Image quick command rotates without decision or main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, image, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app)
    await composer.fill('顺时针旋转90度')
    await composer.press('Enter')
    await expect(image.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'image-ai-quick')
  }
})
