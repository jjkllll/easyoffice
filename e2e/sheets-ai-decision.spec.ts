import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, '../apps/sheets/fixtures/generated/compatibility-basic.xlsx')

async function launchWithDecision(shadow: boolean) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-sheets-decision-'))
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
    videoDir: 'sheets-ai-decision',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixture)
  const sheets = await waitForPageWithUrl(launched.app, '://sheets/')
  await sheets.waitForFunction(() => document.body.textContent?.includes('Sheet1'), null, { timeout: 60_000 })
  const composer = sheets.locator('.ai-input-box textarea')
  if ((await composer.count()) === 0 || !(await composer.isVisible())) {
    const expand = sheets.locator('.expand-copilot')
    if ((await expand.count()) > 0) await expand.first().click()
  }
  await expect(composer).toBeVisible({ timeout: 30_000 })
  return { launched, sheets, composer }
}

async function stubDecision(
  app: Awaited<ReturnType<typeof launchShell>>['app'],
  opts: { shadow?: boolean; firstFallback?: boolean; routerReply?: string },
) {
  await app.evaluate(
    ({ ipcMain }, opts: { shadow?: boolean; firstFallback?: boolean; routerReply?: string }) => {
    const g = globalThis as unknown as { __routeCalls?: unknown[]; __aiCalls?: number }
    g.__routeCalls = []
    g.__aiCalls = 0
    ipcMain.removeHandler('local-models:decision-ready')
    ipcMain.handle('local-models:decision-ready', () => true)
    ipcMain.removeHandler('local-models:route')
    ipcMain.handle('local-models:route', (_event, raw: unknown) => {
      const input = raw as { app?: string; intent?: string; shadow?: boolean }
      g.__routeCalls!.push(input)
      if (!opts.shadow && opts.firstFallback && g.__routeCalls!.length === 1) {
        return {
          outcome: 'fallback',
          reason: 'try main',
          skill: null,
          confidence: 0,
          alternatives: [],
          latencyMs: 0,
        }
      }
      return {
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'sheets.freeze-header', label: '冻结首行' },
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
        send({
          type: 'delta',
          text: opts.routerReply && g2.__aiCalls === 1 ? opts.routerReply : 'LLM_OK',
        })
        send({ type: 'done' })
      }, 20)
    })
    },
    opts,
  )
}

test('Sheets pre-route executes freeze-header without the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, sheets, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, {})
    await composer.fill('让表头一直可见')
    await composer.press('Enter')
    await expect(sheets.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'sheets-ai-preroute')
  }
})

test('Sheets pre-route shadow records the route and leaves the request to the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, sheets, composer } = await launchWithDecision(true)
  try {
    await stubDecision(launched.app, { shadow: true })
    await composer.fill('让表头一直可见')
    await composer.press('Enter')
    await expect(sheets.locator('.ai-chat')).toContainText('LLM_OK', { timeout: 30_000 })
    await expect(sheets.locator('.ai-chat')).not.toContainText('已执行')
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: Array<{ shadow?: boolean }> }
      return { ai: g.__aiCalls, shadow: g.__routeCalls.map((r) => r.shadow) }
    })
    expect(result.ai).toBeGreaterThan(0)
    expect(result.shadow).toEqual([true])
  } finally {
    await closeAndSaveVideo(launched, 'sheets-ai-shadow')
  }
})

test('Sheets one-shot LLM route takes over a simple command after the local route fails', async () => {
  test.setTimeout(120_000)
  const { launched, sheets, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, {
      firstFallback: true,
      routerReply: '{"skill":"sheets.freeze-header"}',
    })
    await composer.fill('让表头一直可见')
    await composer.press('Enter')
    await expect(sheets.locator('.ai-chat')).toContainText('已执行', { timeout: 30_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(1)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'sheets-quick-llm-route')
  }
})

test('Sheets quick command freezes the header without decision or main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, sheets, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, {})
    await composer.fill('冻结首行')
    await composer.press('Enter')
    await expect(sheets.locator('.ai-chat')).toContainText('已执行', { timeout: 20_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'sheets-ai-quick')
  }
})
