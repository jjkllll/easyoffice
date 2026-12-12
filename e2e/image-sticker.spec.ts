/**
 * Stickers: pick one, click the picture, it lands as a mark with the chosen
 * colour — and it behaves like every other mark (one undo step, clearable).
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  png.data.fill(250)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const ink = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      const distance =
        Math.abs((data[i] as number) - 250) +
        Math.abs((data[i + 1] as number) - 250) +
        Math.abs((data[i + 2] as number) - 250)
      if (distance > 40) count += 1
    }
    return count
  })

test('a sticker lands on the picture and can be undone', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-sticker-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    await page.locator('.ribbon-tab', { hasText: '开始' }).click()
    await page.getByRole('button', { name: '操作…' }).click()
    await page.locator('.image-mark-tool', { hasText: '贴纸' }).click()
    const palette = page.locator('.image-mark-sticker')
    await expect(palette).toHaveCount(8)

    // star, in the third colour (yellow), dropped in the middle-left.
    // The palette lives behind the colour box in 内容 → 颜色.
    await palette.first().click()
    // the sticker has its own colour box now (the content one is a different entry)
    await page.locator('[aria-label="贴纸颜色"]').click()
    await page.locator('.image-mark-swatch').nth(2).click()
    const layer = page.locator('.image-mark-layer')
    const box = (await layer.boundingBox())!
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5)
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBeGreaterThan(200)

    // the colour really is the yellow one (red and green high, blue low)
    const tint = await page.evaluate(() => {
      const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no canvas context')
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let i = 0; i < data.length; i += 4) {
        const distance =
          Math.abs((data[i] as number) - 250) +
          Math.abs((data[i + 1] as number) - 250) +
          Math.abs((data[i + 2] as number) - 250)
        if (distance > 40) {
          r += data[i] as number
          g += data[i + 1] as number
          b += data[i + 2] as number
          n += 1
        }
      }
      return { r: r / n, g: g / n, b: b / n }
    })
    expect(tint.r).toBeGreaterThan(180)
    expect(tint.g).toBeGreaterThan(150)
    expect(tint.b).toBeLessThan(140)

    // a second sticker, then undo takes only it away
    const afterFirst = await ink(page)
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.5)
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBeGreaterThan(afterFirst)
    const afterSecond = await ink(page)
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBeLessThan(afterSecond)

    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('标记')
  } finally {
    await closeAndSaveVideo(launched, 'image-sticker')
  }
})