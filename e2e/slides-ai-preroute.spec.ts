import { test, expect } from '@playwright/test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * Real Electron pre-route smoke: the renderer-side `slidesPreRoute` asks the
 * local decision bridge, receives a stubbed background skill from the main
 * process, and executes it through canonical apply_ops without calling the
 * main LLM.
 */
test('slides plain-text request executes a quick skill through pre-route without the main LLM', async () => {
  test.setTimeout(180_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'easyoffice-e2e-preroute-'))
  await writeFile(
    join(userDataDir, 'ai-settings.json'),
    JSON.stringify({
      localLlm: {
        priority: 'cloud-first',
        decision: {
          enabled: true,
          modelId: 'kev-4b-q4km',
          route: 'always',
          fallbackToMain: true,
          context: 8192,
          maxTokens: 1024,
          temperature: 0.2,
          jsonMode: true,
          shadow: false,
        },
      },
    }),
  )
  const launched = await launchShell({
    onboardingSeen: true,
    videoDir: 'slides-ai-preroute',
    userDataDir,
    openFile: resolve(
      __dirname,
      '../packages/pptx-engine/tests/fixtures/01_standard_business.pptx',
    ),
  })
  const { app } = launched
  try {
    await app.evaluate(({ ipcMain }) => {
      ;(globalThis as { __e2eRouteCalls?: unknown[] }).__e2eRouteCalls = []
      ipcMain.removeHandler('local-models:decision-ready')
      ipcMain.handle('local-models:decision-ready', async () => true)
      ipcMain.removeHandler('local-models:route')
      ipcMain.handle('local-models:route', async (_event, input) => {
        ;(globalThis as { __e2eRouteCalls?: unknown[] }).__e2eRouteCalls!.push(input)
        return {
          outcome: 'skill',
          reason: 'e2e-stub',
          skill: { id: 'slides.background.set', label: '设置页面背景' },
          confidence: 0.95,
          alternatives: [],
          latencyMs: 5,
        }
      })
    })
    const editorPage = await waitForPageWithUrl(app, '://slides/')
    await editorPage.waitForSelector('.stage-wrap canvas', { timeout: 30_000 })
    const input = editorPage.locator('[data-slides-ai-input="true"]')
    await expect(input).toBeVisible()
    await input.fill('把每一页都刷成深蓝色')
    await input.press('Enter')
    await expect(editorPage.locator('.ai-chat')).toContainText(/Applied \d+ op\(s\)/, {
      timeout: 30_000,
    })
    const result = await app.evaluate(() => {
      const g = globalThis as unknown as { __e2eRouteCalls: Array<{ shadow?: boolean }> }
      return { calls: g.__e2eRouteCalls.length, shadow: g.__e2eRouteCalls.map((c) => c.shadow) }
    })
    expect(result.calls).toBeGreaterThanOrEqual(1)
    expect(result.shadow.includes(true)).toBe(false)
  } finally {
    await closeAndSaveVideo(launched, 'slides-ai-preroute')
  }
})
