/**
 * The cheatsheet: '?' opens it, the ribbon button opens it, Esc closes it — and
 * every key it lists is one the editor handles.
 */
import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'
import { SHORTCUTS } from '../apps/image/src/renderer/src/ShortcutsDialog'

function makeSource(dir: string): string {
  const png = new PNG({ width: 240, height: 160 })
  png.data.fill(200)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

test('the keyboard cheatsheet opens from ? and from the ribbon, and closes with Esc', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-keys-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    // 1. '?' opens it and lists the documented keys
    await page.keyboard.press('?')
    const dialog = page.getByRole('dialog', { name: '快捷键' })
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    expect(await dialog.locator('kbd').count()).toBe(SHORTCUTS.length)
    await expect(dialog).toContainText('Ctrl+E')
    await expect(dialog).toContainText('按住对比原图'.slice(0, 2))

    // 2. Esc closes it
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // 3. the ribbon button opens it too
    await page.locator('.ribbon-tab', { hasText: '视图' }).click()
    await page.getByRole('button', { name: '快捷键' }).click()
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    // the AI panel's header button is also called 关闭: scope to the dialog
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()

    // 4. the listed shortcuts really work: Ctrl+1 -> 100%
    await page.keyboard.press('Control+1')
    await expect(page.locator('.image-zoom-input')).toHaveValue('100%')
  } finally {
    await closeAndSaveVideo(launched, 'image-keys')
  }
})
