import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

test('去背景 lives under 操作, and a crop applies to the whole canvas', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'cutout-crop' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })
    await editor.keyboard.press('Control+n')
    await editor.locator('.image-dialog').getByRole('button', { name: '新建' }).click()

    // --- 图像 tab no longer carries 去背景
    await editor.locator('.image-side-tab', { hasText: '图像' }).click()
    const imagePanelText = await editor.locator('.image-image-panel').innerText()
    console.log('IMAGE-TAB', JSON.stringify(imagePanelText.slice(0, 60)))
    expect(imagePanelText).not.toContain('去背景')

    // --- 操作 tab does, as a fifth sibling section
    await editor.locator('.image-side-tab', { hasText: '操作' }).click()
    const sections = editor.locator('.image-panel-section')
    await expect(sections).toHaveCount(5)
    const titles = await sections.evaluateAll((list) =>
      list.map((node) => node.querySelector('.image-panel-section-title')?.textContent ?? ''),
    )
    console.log('SECTIONS', JSON.stringify(titles))
    expect(titles).toContain('去背景')

    // it is exclusive with the others (only one open)
    await sections.filter({ hasText: '去背景' }).locator('.image-panel-section-toggle').click()
    const open = await sections.evaluateAll((list) =>
      list.filter((node) => node.classList.contains('open')).length,
    )
    expect(open).toBe(1)

    // --- crop applies to the canvas: shrink, then switch layers, size must stay
    const before = await editor.locator('.image-status').innerText()
    await editor.locator('.image-side-tab', { hasText: '操作' }).click()
    await editor.keyboard.press('Control+0')
    await editor.locator('.image-layers').getByTitle('新建图层', { exact: true }).click().catch(() => undefined)

    // crop through the canvas: drag a frame then apply
    await sections.filter({ hasText: '裁剪' }).locator('.image-panel-section-toggle').click()
    await editor.getByRole('button', { name: '开始裁剪' }).click()
    // a ratio is the reliable way to get a frame without pixel-perfect dragging
    await editor.locator('.image-crop-ratio', { hasText: '1:1' }).click()
    await editor.getByRole('button', { name: '应用裁剪' }).click()

    // the status bar reports the smaller document, and it survives a layer switch
    const afterCrop = await editor.locator('.image-status').innerText()
    console.log('SIZES', JSON.stringify({ before, afterCrop }))
    expect(afterCrop).not.toBe(before)
    const cropped = /(\d+) × (\d+)/.exec(afterCrop)
    expect(cropped).toBeTruthy()
    await editor.locator('.image-side-tab', { hasText: '图层' }).click()
    await editor.locator('.image-layer-row').first().click()
    const afterSwitch = await editor.locator('.image-status').innerText()
    console.log('AFTER-SWITCH', JSON.stringify(afterSwitch.slice(0, 40)))
    expect(afterSwitch).toContain(`${cropped![1]} × ${cropped![2]}`)
    console.log('CUTOUT-CROP-OK')
  } finally {
    await closeAndSaveVideo(launched, 'cutout-crop').catch(() => undefined)
  }
})
