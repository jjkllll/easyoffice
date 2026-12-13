import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

test('the layers panel adds, hides and removes layers', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'layers' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })
    // the layers tab is first and is the default
    await expect(editor.locator('.image-side-tab').first()).toHaveText('图层')
    // make a canvas so there is something to layer
    await editor.keyboard.press('Control+n')
    await editor.locator('.image-dialog').getByRole('button', { name: '新建' }).click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(1)
    // add a layer: two rows, the new one on top and active
    const panel = editor.locator('.image-layers')
    await panel.getByTitle('新建图层', { exact: true }).click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(2)
    await expect(editor.locator('.image-layer-row').first()).toHaveClass(/on/)
    // hide it, then delete it
    await editor.locator('.image-layer-row').first().locator('.image-layer-eye').click()
    await expect(editor.locator('.image-layer-row').first()).toHaveClass(/off/)
    await panel.getByTitle('删除图层', { exact: true }).click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(1)
    console.log('LAYERS-OK')
  } finally {
    await closeAndSaveVideo(launched, 'layers').catch(() => undefined)
  }
})
