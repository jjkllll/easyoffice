import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * The docs renderer boots and paints its editor. A module cycle in the renderer
 * leaves a blank window with no failing unit test (the ops tests import modules
 * in an order that never hits the cycle), so this smoke is the guard: open a
 * document and require the editor surface to appear.
 */
test('the docs renderer paints its editor', async () => {
  test.setTimeout(180_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'en', videoDir: 'docs-boot' })
  const { app, page } = launched
  const failures: string[] = []
  app.on('window', (win) => win.on('pageerror', (e) => failures.push(e.message)))
  try {
    await page.evaluate(
      (path) => window.aiOffice.openPath(path),
      join(__dirname, 'assets/justify-pagegap-fr.docx'),
    )
    const editor = await waitForPageWithUrl(app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 90_000 })
    // a blank window would already have failed above, but a TDZ error is the
    // thing we are guarding: name it if it ever comes back
    expect(failures.filter((f) => f.includes('before initialization'))).toEqual([])
  } finally {
    await closeAndSaveVideo(launched, 'docs-boot').catch(() => undefined)
  }
})
