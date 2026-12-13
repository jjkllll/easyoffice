import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

test('deleting a layer is undoable, and flatten leaves one layer', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'layers-undo' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })
    await editor.keyboard.press('Control+n')
    const dialog = editor.locator('.image-dialog')
    await dialog.getByRole('button', { name: '白色' }).click()
    await dialog.getByRole('button', { name: '新建' }).click()
    const panel = editor.locator('.image-layers')
    await panel.getByTitle('新建图层', { exact: true }).click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(2)

    // delete the top layer, then undo: it comes back
    await panel.getByTitle('删除图层', { exact: true }).click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(1)
    await editor.keyboard.press('Control+z')
    await expect(editor.locator('.image-layer-row')).toHaveCount(2)

    // flatten: one layer left
    await panel.getByTitle('拼合图像（含隐藏层）').click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(1)
    console.log('UNDO-LAYERS-OK')
  } finally {
    await closeAndSaveVideo(launched, 'layers-undo').catch(() => undefined)
  }
})
