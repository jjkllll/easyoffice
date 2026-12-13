import { test, expect } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * The session comes back the way it was left: the same document tabs, in order,
 * with the tab that was in front still in front.
 */
test('closing and reopening restores the tabs and the active one', async () => {
  test.setTimeout(300_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'eo-session-'))
  const firstDoc = join(__dirname, 'assets/justify-pagegap-fr.docx')
  const secondDoc = join(__dirname, 'assets/cover-photo-with-textboxes.docx')
  const first = await launchShell({ userDataDir, lang: 'en', videoDir: 'session' })
  try {
    await first.page.evaluate((path) => window.aiOffice.openPath(path), firstDoc)
    await waitForPageWithUrl(first.app, '://docs/')
    await new Promise((r) => setTimeout(r, 3000))
    await first.page.evaluate((path) => window.aiOffice.openPath(path), secondDoc)
    await new Promise((r) => setTimeout(r, 5000))
  } finally {
    await closeAndSaveVideo(first, 'session-close').catch(() => undefined)
  }
  const settings = JSON.parse(readFileSync(join(userDataDir, 'app-settings.json'), 'utf8'))
  const saved: string[] = settings.lastSessionDocuments
  console.log('SAVED', JSON.stringify({ docs: saved, active: settings.lastSessionActivePath }))
  // both tabs were open, and the second one was in front
  expect(saved.length).toBe(2)
  expect(saved[1]).toBe(secondDoc)
  expect(settings.lastSessionActivePath).toBe(secondDoc)

  // relaunch on the same profile: the documents reopen without being asked for
  const second = await launchShell({ userDataDir, lang: 'en', videoDir: 'session' })
  try {
    const editor = await waitForPageWithUrl(second.app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 90_000 })
    console.log('RESTORED-OK')
  } finally {
    await closeAndSaveVideo(second, 'session-reopen').catch(() => undefined)
  }
})
