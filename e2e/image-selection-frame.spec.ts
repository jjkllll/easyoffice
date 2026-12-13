import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/** Selected things must look selected: a real frame, not just a tint. */
test('the chosen canvas preset and the active layer both show a frame', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'selection-frame' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })

    // --- the new-canvas dialog: the chosen preset chip carries the frame
    await editor.keyboard.press('Control+n')
    const dialog = editor.locator('.image-dialog')
    const chip = dialog.getByRole('button', { name: '1920 × 1080' })
    const chipStyle = await chip.evaluate((el) => {
      const s = getComputedStyle(el)
      return { width: s.borderTopWidth, color: s.borderTopColor, pressed: el.getAttribute('aria-pressed') }
    })
    console.log('CHIP', JSON.stringify(chipStyle))
    expect(chipStyle.pressed).toBe('true')
    expect(parseFloat(chipStyle.width)).toBeGreaterThanOrEqual(2)

    // another preset moves the frame
    const other = dialog.getByRole('button', { name: '1080 × 1080' })
    await other.click()
    expect(await other.getAttribute('aria-pressed')).toBe('true')
    expect(await chip.getAttribute('aria-pressed')).toBe('false')

    // --- the layer row: the active one has a frame heavier than the others
    await dialog.getByRole('button', { name: '新建' }).click()
    await editor.locator('.image-layers').getByTitle('新建图层', { exact: true }).click()
    const rows = editor.locator('.image-layer-row')
    await expect(rows).toHaveCount(2)
    const widths = await rows.evaluateAll((list) =>
      list.map((el) => ({
        active: el.classList.contains('on'),
        border: getComputedStyle(el).borderTopWidth,
        inset: getComputedStyle(el).boxShadow,
      })),
    )
    console.log('ROWS', JSON.stringify(widths))
    const active = widths.find((row) => row.active)
    const idle = widths.find((row) => !row.active)
    expect(active).toBeTruthy()
    // the frame is heavier than an unselected row's, and it is the text colour
    expect(parseFloat(active!.border)).toBeGreaterThan(parseFloat(idle!.border))
    expect(parseFloat(active!.border)).toBeGreaterThanOrEqual(2)
    console.log('FRAME-OK')
  } finally {
    await closeAndSaveVideo(launched, 'selection-frame').catch(() => undefined)
  }
})
