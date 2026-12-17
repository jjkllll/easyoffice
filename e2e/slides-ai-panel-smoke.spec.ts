import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * Smoke after the Slides prompt/decision refactor: the rebuilt renderer opens
 * a deck, the AI panel mounts, and the preload exposes the local decision bridge.
 */
test('slides editor opens with the AI panel and local decision bridge', async () => {
  test.setTimeout(180_000)
  const launched = await launchShell({
    onboardingSeen: true,
    videoDir: 'slides-ai-panel-smoke',
    openFile: resolve(
      __dirname,
      '../packages/pptx-engine/tests/fixtures/01_standard_business.pptx',
    ),
  })
  try {
    const editorPage = await waitForPageWithUrl(launched.app, '://slides/')
    await editorPage.waitForSelector('.stage-wrap canvas', { timeout: 30_000 })
    await expect(editorPage.locator('.ai-panel')).toBeVisible()
    await expect(editorPage.locator('[data-slides-ai-input="true"]')).toBeVisible()
    const bridge = await editorPage.evaluate(() =>
      Object.keys((window as unknown as { localModels?: object }).localModels ?? {}),
    )
    expect(bridge).toContain('route')
    expect(bridge).toContain('decisionReady')
  } finally {
    await closeAndSaveVideo(launched, 'slides-ai-panel-smoke')
  }
})
