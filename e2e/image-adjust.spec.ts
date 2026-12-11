/**
 * The adjustments panel: a slider changes the picture, the canvas repaints, and
 * auto-enhance lands on values the user can keep tuning.
 *
 * The canvas is read through its own pixels, so a slider that only moved a
 * number in the panel (and never reached the render) fails here.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/** a mid-grey card with a bright and a dark patch: every control has something to act on */
function makeSource(dir: string): string {
  const png = new PNG({ width: 320, height: 200 })
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 320; x++) {
      const i = (320 * y + x) << 2
      const value = x < 100 ? 40 : x < 220 ? 128 : 230
      png.data[i] = value
      png.data[i + 1] = value
      png.data[i + 2] = value
      png.data[i + 3] = 255
    }
  }
  const path = join(dir, 'tones.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

/** average luminance of the rendered canvas */
const canvasMean = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let total = 0
    for (let i = 0; i < data.length; i += 4) {
      total += 0.2126 * (data[i] as number) + 0.7152 * (data[i + 1] as number) + 0.0722 * (data[i + 2] as number)
    }
    return total / (data.length / 4)
  })

const setSlider = async (page: Page, label: string, value: number): Promise<void> => {
  const slider = page.getByRole('slider', { name: label })
  // React tracks the previous value on the element: setting `value` directly
  // makes the change invisible to it, so write through the prototype setter.
  await slider.evaluate((element, next) => {
    const input = element as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, String(next))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
  // releasing commits the history step
  await slider.dispatchEvent('pointerup')
}

test('a slider repaints the picture and auto enhance produces tunable values', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-adjust-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await expect.poll(() => canvasMean(page), { timeout: 15_000 }).toBeGreaterThan(50)

    const before = await canvasMean(page)

    // 1. the 调整 tab opens the panel
    await page.locator('.ribbon-tab', { hasText: '开始' }).click()
    await page.getByRole('button', { name: '调整…' }).click()
    await expect(page.locator('.image-adjust')).toBeVisible()

    // 2. brightness actually reaches the canvas
    await setSlider(page, '亮度', 60)
    await expect.poll(() => canvasMean(page), { timeout: 15_000 }).toBeGreaterThan(before + 8)
    // the panel shows one page at a time: the history row is on its own page
    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('调整颜色')
    await page.locator('.image-side-tab', { hasText: '调整' }).click()

    // 3. resetting puts the pixels back
    await page.locator('.image-adjust').getByRole('button', { name: '全部重置' }).click()
    await expect.poll(async () => Math.abs((await canvasMean(page)) - before), { timeout: 15_000 }).toBeLessThan(1.5)

    // 4. auto enhance fills the sliders in instead of hiding what it did
    await page.locator('.image-adjust').getByRole('button', { name: '自动增强' }).click()
    await expect(page.locator('.image-adjust')).toBeVisible()
    const values = await page.locator('.image-adjust-row em').allInnerTexts()
    expect(values.some((text) => text.trim() !== '0')).toBe(true)

    // 5. holding the compare key shows the picture as opened
    const adjusted = await canvasMean(page)
    await page.keyboard.down('\\')
    await page.waitForTimeout(400)
    const comparing = await canvasMean(page)
    await page.keyboard.up('\\')
    expect(Math.abs(comparing - adjusted)).toBeGreaterThan(0.5)
  } finally {
    await closeAndSaveVideo(launched, 'image-adjust')
  }
})