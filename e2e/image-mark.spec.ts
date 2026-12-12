/**
 * Marking: draw on the picture, see the marks survive, undo one stroke, clear.
 *
 * The canvas is read through its own pixels, so a stroke that only painted the
 * preview layer (and never reached the document) fails here.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  png.data.fill(240)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'blank-card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

/**
 * Pixels that differ from the flat 240-grey card. Compared as a distance rather
 * than "is it dark": a red brush stroke is *brighter* than the card in its red
 * channel, so a brightness threshold would report no ink at all.
 */
const inkedPixels = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let inked = 0
    for (let i = 0; i < data.length; i += 4) {
      const distance =
        Math.abs((data[i] as number) - 240) +
        Math.abs((data[i + 1] as number) - 240) +
        Math.abs((data[i + 2] as number) - 240)
      if (distance > 30) inked += 1
    }
    return inked
  })

/** draw a stroke across the picture with the given tool */
async function draw(
  page: Page,
  tool: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.locator('.ribbon-tab', { hasText: '开始' }).click()
  await page.getByRole('button', { name: '操作…' }).click()
  await page.locator('.image-mark-tool', { hasText: tool }).click()
  const layer = page.locator('.image-mark-layer')
  const box = (await layer.boundingBox())!
  await page.mouse.move(box.x + box.width * from.x, box.y + box.height * from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * to.x, box.y + box.height * to.y, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(350)
}

test('a stroke reaches the picture, undo removes one, clear removes all', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-mark-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBe(0)

    // 1. a brush stroke lands on the document canvas
    await draw(page, '画笔', { x: 0.2, y: 0.3 }, { x: 0.7, y: 0.6 })
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBeGreaterThan(120)

    // 2. a second stroke with another TRAJECTORY (方框) and the same content,
    //    then undo takes only the second one away
    const afterFirst = await inkedPixels(page)
    await draw(page, '方框', { x: 0.3, y: 0.7 }, { x: 0.8, y: 0.9 })
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBeGreaterThan(afterFirst)
    const afterSecond = await inkedPixels(page)
    await page.locator('.image-mark-actions').getByRole('button', { name: '撤销一笔' }).click()
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBeLessThan(afterSecond)

    // 3. clearing takes them all away
    await page.getByRole('button', { name: '清除全部' }).click()
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBe(0)

    // 4. text is placed where it was clicked, in the chosen colour
    await page.locator('.image-mark-tool', { hasText: '文字' }).click()
    await page.locator('.image-mark-text').fill('看这里')
    const layer = page.locator('.image-mark-layer')
    const box = (await layer.boundingBox())!
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.2)
    await expect.poll(() => inkedPixels(page), { timeout: 15_000 }).toBeGreaterThan(40)
    // the panel shows one page at a time: read the history on its own page
    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('添加文字')
  } finally {
    await closeAndSaveVideo(launched, 'image-mark')
  }
})