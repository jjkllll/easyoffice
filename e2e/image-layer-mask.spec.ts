import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * Painting into a mask goes through the same overlay the brush uses; the pointer
 * events are dispatched directly so this checks the app, not Playwright's mouse
 * plumbing on a WebContentsView.
 */
test('a stroke while editing the mask lands in the mask', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'mask' })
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
    await panel.getByTitle('添加蒙版', { exact: true }).click()
    await expect(panel.getByTitle('删除蒙版', { exact: true })).toBeVisible()

    // switch to 操作 (the brush page) and dispatch a drag on the overlay
    await editor.locator('.image-side-tab', { hasText: '操作' }).click()
    const painted = await editor.evaluate(async () => {
      const overlay = document.querySelector('.image-mark-layer') as HTMLCanvasElement | null
      if (!overlay) return 'no-overlay'
      const box = overlay.getBoundingClientRect()
      const at = (fx: number, fy: number) => ({
        clientX: box.x + box.width * fx,
        clientY: box.y + box.height * fy,
      })
      const fire = (type: string, point: { clientX: number; clientY: number }, buttons = 1) =>
        overlay.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'mouse',
            button: 0,
            buttons,
            ...point,
          }),
        )
      fire('pointerdown', at(0.3, 0.3))
      for (let i = 1; i <= 6; i++) fire('pointermove', at(0.3 + i * 0.05, 0.3 + i * 0.04))
      fire('pointerup', at(0.6, 0.54), 0)
      await new Promise((resolve) => setTimeout(resolve, 500))
      return 'dispatched'
    })
    console.log('PAINT', painted)

    // the history row proves the stroke became a mask edit, not a picture mark
    await editor.locator('.image-side-tab', { hasText: '历史' }).click()
    const history = await editor.locator('.image-history').innerText()
    console.log('HISTORY', JSON.stringify(history.slice(0, 200)))
    expect(history).toContain('蒙版标记')
    // back on the layers page: disable, then remove the mask
    await editor.locator('.image-side-tab', { hasText: '图层' }).click()
    await expect(panel).toBeVisible({ timeout: 10_000 })
    const titles = await panel
      .getByRole('button')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('title') ?? node.textContent))
    console.log('PANEL-BUTTONS', JSON.stringify(titles))
    await panel.getByLabel('停用蒙版', { exact: true }).click()
    await expect(panel.getByLabel('启用蒙版', { exact: true })).toBeVisible()
    await panel.getByTitle('删除蒙版', { exact: true }).click()
    await expect(panel.getByTitle('添加蒙版', { exact: true })).toBeVisible()
    // two visible layers merge into one row
    await panel.getByTitle('合并可见图层').click()
    await expect(editor.locator('.image-layer-row')).toHaveCount(1)
    console.log('MASK-OK')
  } finally {
    await closeAndSaveVideo(launched, 'mask').catch(() => undefined)
  }
})
