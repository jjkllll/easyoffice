/**
 * The editor's shape after the tidy-up:
 *
 *  - only 开始 / 图像 / 视图 are ribbon tabs (调整, 滤镜, 操作, 裁剪 live in the
 *    side panel, so a tab for each was a second door to the same room);
 *  - 图像 no longer repeats 打开 / 导出 / 批量, which the 文件 menu and the
 *    quick-access row already carry;
 *  - 裁剪 runs on the picture itself: drag the frame, apply, the outside is gone.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 600, height: 400 })
  png.data.fill(250)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const status = async (page: Page): Promise<string> =>
  (await page.locator('.image-status').innerText()).replace(/\s+/g, ' ')

const ink = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs((data[i] as number) - 250) +
          Math.abs((data[i + 1] as number) - 250) +
          Math.abs((data[i + 2] as number) - 250) >
        40
      )
        count += 1
    }
    return count
  })

test('the ribbon has three tabs, no duplicate file buttons, and crops on the canvas', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-tabs-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    // 1. the duplicates are gone from the tab row (文件 is the file menu, not a tab)
    const tabs = (await page.locator('.ribbon-tabs .ribbon-tab').allInnerTexts()).filter(
      (label) => label !== '文件',
    )
    expect(tabs).toEqual(['开始', '图像', '视图'])

    // 2. 图像 no longer carries the file commands
    await page.locator('.ribbon-tab', { hasText: '图像' }).click()
    const imageButtons = await page.locator('.rb-big').allInnerTexts()
    expect(imageButtons.some((label) => label.includes('打开'))).toBe(false)
    expect(imageButtons.some((label) => label.includes('导出'))).toBe(false)
    expect(imageButtons.some((label) => label.includes('批量'))).toBe(false)

    // 3. drawing works from the panel, opened from 开始 (not from a ribbon tab)
    await page.locator('.ribbon-tab', { hasText: '开始' }).click()
    await page.getByRole('button', { name: '操作…' }).click()
    const layer = page.locator('.image-mark-layer')
    await layer.waitFor({ timeout: 10_000 })
    const box = (await layer.boundingBox())!
    await page.mouse.move(box.x + 60, box.y + 60)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 60 + i * 12, box.y + 60 + i * 5)
    await page.mouse.up()
    // the stroke stays on the picture after the pointer is released
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBeGreaterThan(200)

    // 4. crop lives on the 图像 page and runs on the canvas: start, drag, apply
    await page.locator('.image-side-tab', { hasText: '图像' }).click()
    await page.getByRole('button', { name: '开始裁剪' }).click()
    const hint = page.locator('.image-mark-hint').filter({ hasText: '选区' })
    await expect(hint).toContainText('600 × 400')
    const frame = (await layer.boundingBox())!
    await page.mouse.move(frame.x + frame.width - 2, frame.y + frame.height - 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(frame.x + frame.width - 2 - i * 25, frame.y + frame.height - 2 - i * 18)
    }
    await page.mouse.up()
    await expect(hint).not.toContainText('600 × 400')
    await page.getByRole('button', { name: '应用裁剪' }).click()
    // the picture really shrank, and no dialog was ever opened
    await expect.poll(async () => status(page), { timeout: 15_000 }).not.toContain('600 × 400')
    await expect(page.locator('.image-dialog')).toHaveCount(0)

    // 5. the crop is one undo step
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(async () => status(page), { timeout: 15_000 }).toContain('600 × 400')
  } finally {
    await closeAndSaveVideo(launched, 'image-tabs-crop')
  }
})
