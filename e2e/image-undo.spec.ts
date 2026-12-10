/**
 * Undo has to cover the whole document, not only the geometry ops: a slider
 * drag, a filter and a brush stroke are all "one edit" the user expects
 * Ctrl+Z to take back.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 320, height: 240 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 140
    png.data[i + 1] = 150
    png.data[i + 2] = 160
    png.data[i + 3] = 255
  }
  const path = join(dir, 'flat.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const meanLuma = (page: Page): Promise<number> =>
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

/** mean colourfulness: 0 for a greyscale picture */
const meanChroma = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let total = 0
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] as number
      const g = data[i + 1] as number
      const b = data[i + 2] as number
      total += Math.abs(r - g) + Math.abs(g - b) + Math.abs(r - b)
    }
    return total / (data.length / 4)
  })

const setSlider = (page: Page, label: string, value: number): Promise<void> =>
  page.getByRole('slider', { name: label }).evaluate((element, next) => {
    const input = element as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, String(next))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)

test('undo takes back a slider, a filter and a stroke — not only the ops', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-undo-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    const original = await meanLuma(page)

    // 1. a slider change is one undo step
    await page.locator('.ribbon-tab', { hasText: '调整' }).click()
    await page.getByRole('button', { name: '调整…' }).click()
    await setSlider(page, '亮度', 80)
    await page.getByRole('slider', { name: '亮度' }).dispatchEvent('pointerup')
    await expect.poll(() => meanLuma(page), { timeout: 15_000 }).toBeGreaterThan(original + 10)

    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect
      .poll(async () => Math.abs((await meanLuma(page)) - original), { timeout: 15_000 })
      .toBeLessThan(1.5)
    // and redo puts it back
    await page.locator('.qa-btn[aria-label="重做"]').click()
    await expect.poll(() => meanLuma(page), { timeout: 15_000 }).toBeGreaterThan(original + 10)

    // 2. a filter is one undo step too. 黑白 keeps the brightness (it mixes
    // toward the pixel's own luma), so the signal is colour, not luma.
    const chromaBefore = await meanChroma(page)
    expect(chromaBefore).toBeGreaterThan(1)
    await page.locator('.ribbon-tab', { hasText: '滤镜' }).click()
    await page.getByRole('button', { name: '滤镜…' }).click()
    await page.locator('.image-filter-card', { hasText: '黑白' }).click()
    await expect.poll(() => meanChroma(page), { timeout: 15_000 }).toBeLessThan(chromaBefore / 2)
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect
      .poll(async () => Math.abs((await meanChroma(page)) - chromaBefore), { timeout: 15_000 })
      .toBeLessThan(1)

    // 3. a brush stroke is one undo step
    const clean = await meanLuma(page)
    await page.locator('.ribbon-tab', { hasText: '标记' }).click()
    await page.getByRole('button', { name: '标记…' }).click()
    const layer = page.locator('.image-mark-layer')
    const box = (await layer.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7, { steps: 10 })
    await page.mouse.up()
    await expect
      .poll(async () => Math.abs((await meanLuma(page)) - clean), { timeout: 15_000 })
      .toBeGreaterThan(1)
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect
      .poll(async () => Math.abs((await meanLuma(page)) - clean), { timeout: 15_000 })
      .toBeLessThan(0.5)
  } finally {
    await closeAndSaveVideo(launched, 'image-undo')
  }
})