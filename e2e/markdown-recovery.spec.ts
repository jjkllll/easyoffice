import { test, expect } from '@playwright/test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * The markdown editor keeps a crash-recovery copy of a dirty document every
 * 30 s. This kills the app outright (no clean close, no save prompt) and checks
 * the text comes back: the copy is on disk, and reopening the document offers it.
 */
test('a killed markdown session offers its unsaved text back', async () => {
  test.setTimeout(300_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'eo-md-recovery-'))
  const dir = await mkdtemp(join(tmpdir(), 'eo-md-docs-'))
  const docPath = join(dir, 'notes.md')
  await writeFile(docPath, '# Notes\n\noriginal line\n', 'utf8')

  const first = await launchShell({ userDataDir, lang: 'en', videoDir: 'md-recovery' })
  try {
    await first.page.evaluate((path) => window.aiOffice.openPath(path), docPath)
    const editor = await waitForPageWithUrl(first.app, '://markdown/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 90_000 })
    await editor.locator('.ProseMirror').first().click()
    await editor.keyboard.press('Control+End')
    await editor.keyboard.type('typed but never saved')
    // the edit really landed (a recovery tick only runs for a dirty document)
    await expect(editor.locator('.ProseMirror').first()).toContainText('typed but never saved')
    // the recovery tick fires at 30 s
    await new Promise((r) => setTimeout(r, 38_000))
  } finally {
    // kill it: no save prompt, no clean close
    await first.app.evaluate(({ app }) => app.exit(1)).catch(() => undefined)
    await first.app.close().catch(() => undefined)
  }
  console.log('USERDATA', JSON.stringify(readdirSync(userDataDir)))
  const backups = readdirSync(join(userDataDir, 'markdown-autosave')).filter((f) => f.endsWith('.md'))
  console.log('BACKUPS', JSON.stringify(backups))
  expect(backups.length).toBeGreaterThan(0)
  const copy = readFileSync(join(userDataDir, 'markdown-autosave', backups[0]!), 'utf8')
  expect(copy).toContain('typed but never saved')

  // relaunch on the same profile and let the restore prompt answer Restore
  const second = await launchShell({ userDataDir, lang: 'en', videoDir: 'md-recovery' })
  try {
    await second.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
    })
    await second.page.evaluate((path) => window.aiOffice.openPath(path), docPath)
    const editor = await waitForPageWithUrl(second.app, '://markdown/')
    await expect(editor.locator('.ProseMirror').first()).toContainText('typed but never saved', {
      timeout: 90_000,
    })
    console.log('RESTORED-OK')
  } finally {
    await closeAndSaveVideo(second, 'md-recovery').catch(() => undefined)
  }
})
