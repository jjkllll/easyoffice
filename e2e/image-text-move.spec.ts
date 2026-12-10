/**
 * A placed text can be dragged. The move previews on the overlay canvas and only
 * commits on release, so dragging never re-runs the document render — the first
 * attempt wrote state on every pointermove and crashed the renderer.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 480, height: 320 })
  png.data.fill(250)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'card.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

/** the box the drawn text covers, read from the rendered canvas */
const inkBox = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let left = width
    let top = height
    let count = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) << 2
        const distance =
          Math.abs((data[i] as number) - 250) +
          Math.abs((data[i + 1] as number) - 250) +
          Math.abs((data[i + 2] as number) - 250)
        if (distance > 40) {
          count += 1
          if (x < left) left = x
          if (y < top) top = y
        }
      }
    }
    return { left, top, count }
  })

test('placed text can be dragged and the move is one undo step', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-text-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    await page.locator('.ribbon-tab', { hasText: '标记' }).click()
    await page.getByRole('button', { name: '标记…' }).click()
    await page.locator('.image-mark-tool', { hasText: '文字' }).click()
    await page.locator('.image-mark-text').fill('看这里')

    const layer = page.locator('.image-mark-layer')
    const box = (await layer.boundingBox())!
    const layerSize = await layer.evaluate((element) => ({
      width: (element as HTMLCanvasElement).width,
      height: (element as HTMLCanvasElement).height,
    }))
    const toScreen = (x: number, y: number) => ({
      x: box.x + (x / layerSize.width) * box.width,
      y: box.y + (y / layerSize.height) * box.height,
    })

    // place the text in the upper-left quadrant
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.2)
    await expect.poll(async () => (await inkBox(page)).count, { timeout: 15_000 }).toBeGreaterThan(50)
    const placed = await inkBox(page)

    // grab the glyphs and drag them right; nothing may crash mid-drag
    const grab = toScreen(placed.left + 8, placed.top + 12)
    const drop = toScreen(placed.left + 150, placed.top + 12)
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    for (let step = 1; step <= 6; step++) {
      await page.mouse.move(grab.x + ((drop.x - grab.x) * step) / 6, grab.y)
      await page.waitForTimeout(40)
    }
    const duringDrag = await inkBox(page)
    // the base render hides the dragged text while the overlay previews it
    expect(duringDrag.count).toBeLessThan(placed.count)
    await page.mouse.up()

    await expect.poll(async () => (await inkBox(page)).left, { timeout: 15_000 }).toBeGreaterThan(
      placed.left + 60,
    )
    const moved = await inkBox(page)
    expect(Math.abs(moved.count - placed.count)).toBeLessThan(placed.count * 0.3)

    // one undo puts it back
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect
      .poll(async () => Math.abs((await inkBox(page)).left - placed.left), { timeout: 15_000 })
      .toBeLessThan(8)

    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('移动文字')
  } finally {
    await closeAndSaveVideo(launched, 'image-text')
  }
})
