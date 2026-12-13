import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/** New canvas: the dialog sizes in the unit you picked and lands a paintable document. */
test('new canvas from millimetres starts a blank paintable document', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'new-canvas' })
  const { app, page } = launched
  try {
    // no file involved: open the image app from the home quick card
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-ribbon, .ribbon').first()).toBeVisible({ timeout: 60_000 })
    await editor.keyboard.press('Control+n')
    const dialog = editor.locator('.image-dialog')
    await expect(dialog).toBeVisible()
    // millimetres + A4 preset, at 300 DPI
    await dialog.locator('select[aria-label="单位"]').selectOption('mm')
    await dialog.locator('input[aria-label="分辨率"]').fill('300')
    await dialog.getByRole('button', { name: 'A4 210 × 297 mm' }).click()
    await expect(dialog.locator('.image-dialog-hint')).toContainText('2480 × 3508')
    await dialog.getByRole('button', { name: '新建' }).click()
    await expect(dialog).toBeHidden()
    // the canvas is there and the status bar reports its size
    await expect(editor.locator('.image-status')).toContainText('2480', { timeout: 60_000 })
    console.log('NEW-CANVAS-OK')
  } finally {
    await closeAndSaveVideo(launched, 'new-canvas').catch(() => undefined)
  }
})
