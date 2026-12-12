/**
 * M4: canvas size, an arbitrary rotation, and background removal.
 *
 * Each one is checked on the rendered canvas and on the status bar, so an op
 * that only moved a number in the panel fails here.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/** a white card with a solid blue square in the middle: cutout has a clear subject */
function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 400; x++) {
      const i = (400 * y + x) << 2
      const inside = x > 120 && x < 280 && y > 90 && y < 210
      const value = inside ? [30, 90, 220] : [255, 255, 255]
      png.data[i] = value[0] as number
      png.data[i + 1] = value[1] as number
      png.data[i + 2] = value[2] as number
      png.data[i + 3] = 255
    }
  }
  const path = join(dir, 'card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const status = (page: Page): Promise<string> =>
  page.locator('.image-status').innerText().then((text) => text.replace(/\s+/g, ' ').trim())

/** transparent pixels on the rendered canvas */
const transparentPixels = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let clear = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] === 0) clear += 1
    return clear
  })

const canvasSize = (page: Page): Promise<{ width: number; height: number }> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    return { width: canvas.width, height: canvas.height }
  })

test('canvas size, arbitrary rotation and background removal reach the picture', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-ops-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await expect.poll(() => canvasSize(page), { timeout: 15_000 }).toEqual({
      width: 400,
      height: 300,
    })

    // 1. canvas size: 400x300 -> 600x500, picture centred on white
    await page.locator('.ribbon-tab', { hasText: '图像' }).click()
    await page.getByRole('button', { name: '画布大小…' }).click()
    await page.locator('.image-image-panel').waitFor({ timeout: 10_000 })
    await page.getByLabel('画布宽度').fill('600')
    await page.getByLabel('画布高度').fill('500')
    await page.getByLabel('画布留白').selectOption('#ffffff')
    await page.getByRole('button', { name: '应用画布大小' }).click()
    await expect.poll(() => canvasSize(page), { timeout: 15_000 }).toEqual({
      width: 600,
      height: 500,
    })
    await expect.poll(() => status(page), { timeout: 10_000 }).toContain('600 × 500')

    // 2. a 10° rotation grows the canvas past both sides, never clipping
    await page.getByLabel('旋转角度').evaluate((element) => {
      const input = element as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '10')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.getByRole('button', { name: '按此角度旋转' }).click()
    await expect.poll(async () => (await canvasSize(page)).width, { timeout: 15_000 }).toBeGreaterThan(
      600,
    )
    const rotated = await canvasSize(page)
    expect(rotated.height).toBeGreaterThan(500)

    // 3. 容差抠图: pick the white corner with the eyedropper, then 抠图 clears the
    //    background but keeps the blue subject
    const before = await transparentPixels(page)
    await page.getByRole('button', { name: '取色' }).click()
    const layer = page.locator('.image-mark-layer')
    await layer.waitFor({ timeout: 10_000 })
    // the layer is sized from the rendered picture: wait for a real box
    await expect.poll(async () => (await layer.boundingBox())?.width ?? 0, { timeout: 10_000 }).toBeGreaterThan(100)
    // the resize + rotate left the picture bigger than the window: fit it so the
    // whole sheet is on screen, then click a corner that is actually visible
    await page.keyboard.press('Control+0')
    await page.waitForTimeout(300)
    const box = (await layer.boundingBox())!
    const clickX = Math.max(box.x, 0) + Math.min(24, box.width / 4)
    const clickY = Math.max(box.y, 0) + Math.min(24, box.height / 4)
    await page.mouse.click(clickX, clickY)
    await expect(page.locator('.image-cutout-colour')).not.toHaveClass(/empty/)
    await page.getByRole('button', { name: '抠图', exact: true }).click()
    await expect
      .poll(() => transparentPixels(page), { timeout: 20_000 })
      .toBeGreaterThan(before + 1000)
    const kept = await page.evaluate(() => {
      const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no canvas context')
      // the centre pixel is the blue square and must still be opaque
      const data = ctx.getImageData(Math.round(canvas.width / 2), Math.round(canvas.height / 2), 1, 1).data
      return { alpha: data[3] as number, blue: data[2] as number }
    })
    expect(kept.alpha).toBe(255)
    expect(kept.blue).toBeGreaterThan(150)

    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('画布 600×500')
    await expect(page.locator('.image-history')).toContainText('去背景')
  } finally {
    await closeAndSaveVideo(launched, 'image-ops')
  }
})