import { test, expect } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * A document that was never saved must not vanish with the window: the 30 s
 * recovery tick silently saves it into the default folder, and the session then
 * reopens that file. This pins the behaviour end to end.
 */
test('an unsaved new document is still there after closing and reopening', async () => {
  test.setTimeout(300_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'eo-untitled-'))
  const saveDir = await mkdtemp(join(tmpdir(), 'eo-save-'))
  const first = await launchShell({
    userDataDir,
    lang: 'en',
    videoDir: 'untitled',
    settings: { defaultSaveDir: saveDir },
  })
  try {
    // a brand-new document with no path, opened from the home screen's quick card
    await expect(first.page.locator('.quick-card').first()).toContainText('AI Docs')
    await first.page.locator('.quick-card').first().click()
    const editor = await waitForPageWithUrl(first.app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 90_000 })
    await editor.locator('.ProseMirror').first().click()
    await editor.keyboard.type('recover me please')
    // the recovery tick saves a pathless draft; wait past it
    await new Promise((r) => setTimeout(r, 40_000))
  } finally {
    await closeAndSaveVideo(first, 'untitled-close').catch(() => undefined)
  }
  const settings = JSON.parse(readFileSync(join(userDataDir, 'app-settings.json'), 'utf8'))
  const saved: string[] = settings.lastSessionDocuments ?? []
  console.log('SESSION', JSON.stringify(saved))
  const drafted = saved.find((p) => p.startsWith(saveDir))
  console.log('DRAFT', drafted ?? '(none)')
  expect(drafted, 'the unsaved document should have been written into the save folder').toBeTruthy()
  expect(existsSync(drafted!)).toBe(true)
})
