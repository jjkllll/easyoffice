import { test, expect } from '@playwright/test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * Shadow mode on the real Slides panel: a plain-text request asks the local
 * decision bridge with `shadow: true` for logging and still sends the work to
 * the main LLM; nothing is applied to the deck by the quick skill executor.
 */
test('shadow mode records the local route and leaves the request to the main LLM', async () => {
  test.setTimeout(180_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'easyoffice-e2e-shadow-'))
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
          shadow: true,
        },
      },
    }),
  )
  const launched = await launchShell({
    onboardingSeen: true,
    videoDir: 'slides-ai-shadow',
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
    await expect
      .poll(
        async () =>
          app.evaluate(() => {
            const calls = (globalThis as { __e2eRouteCalls?: Array<{ shadow?: boolean }> })
              .__e2eRouteCalls
            return calls?.some((call) => call.shadow === true) === true
          }),
        { timeout: 15_000 },
      )
      .toBe(true)
    await expect(editorPage.locator('.ai-chat')).not.toContainText(/Applied \d+ op\(s\)/)
  } finally {
    await closeAndSaveVideo(launched, 'slides-ai-shadow')
  }
})

test('zero-model quick command changes the background without decision or main LLM', async () => {
  test.setTimeout(180_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'easyoffice-e2e-quick-'))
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
    videoDir: 'slides-ai-quick',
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
    await input.fill('把所有页背景改成深蓝色')
    await input.press('Enter')
    await expect(editorPage.locator('.ai-chat')).toContainText(/Applied \d+ op\(s\)/, {
      timeout: 30_000,
    })
    const calls = await app.evaluate(
      () => (globalThis as { __e2eRouteCalls?: unknown[] }).__e2eRouteCalls?.length ?? -1,
    )
    expect(calls).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'slides-ai-quick')
  }
})
