/**
 * Marking is live: the stroke in flight is rendered by the same pipeline as the
 * committed one, so colour, eraser and mosaic show their real result while the
 * pointer is still down. Erasing used to be invisible (a transparent overlay
 * cannot erase itself) and the mosaic only appeared on release.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  for (let i = 0; i < 400 * 300; i++) {
    png.data[i * 4] = 60
    png.data[i * 4 + 1] = 140
    png.data[i * 4 + 2] = 220
    png.data[i * 4 + 3] = 255
  }
  const path = join(dir, 'blue.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const pixels = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let painted = 0
    let transparent = 0
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i + 3] as number) < 200) transparent += 1
      const distance =
        Math.abs((data[i] as number) - 60) +
        Math.abs((data[i + 1] as number) - 140) +
        Math.abs((data[i + 2] as number) - 220)
      if (distance > 90) painted += 1
    }
    return { painted, transparent }
  })

const pickTool = (page: Page, label: string) =>
  page.evaluate((text) => {
    const button = Array.from(document.querySelectorAll('.image-mark-tool')).find(
      (entry) => entry.textContent?.trim() === text,
    )
    if (!button) throw new Error('no tool button: ' + text)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }, label)

test('colour and eraser render while the pointer is still down', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-mark-live-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await page.getByRole('button', { name: '操作…' }).click()
    await page.waitForTimeout(300)

    // the big parts of the panel are siblings, aligned and collapsible:
    // 裁剪 / 标记 / 文字 / 贴纸
    await expect(page.locator('.image-panel-section')).toHaveCount(4)
    const titles = await page.locator('.image-panel-section-title').allInnerTexts()
    expect(titles).toEqual(['裁剪', '标记', '文字', '贴纸'])
    // they line up: every header starts at the same x
    const lefts = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.image-panel-section-head')).map((head) =>
        Math.round(head.getBoundingClientRect().left),
      ),
    )
    expect(new Set(lefts).size).toBe(1)

    // the tool groups are mutually exclusive: exactly one shows 使用中
    const activeTitles = page.locator('.image-panel-section.active .image-panel-section-title')
    const section = (title: string) =>
      page.locator('.image-panel-section').filter({ has: page.locator('.image-panel-section-title', { hasText: title }) })
    await section('贴纸').getByRole('button', { name: '用贴纸' }).click()
    await expect(activeTitles).toHaveCount(1)
    await expect(activeTitles).toHaveText('贴纸')
    // choosing a path moves the active group back to 标记 and drops 贴纸
    await section('标记').getByRole('button', { name: '方框' }).click()
    await expect(activeTitles).toHaveCount(1)
    await expect(activeTitles).toHaveText('标记')
    await expect(section('贴纸').getByRole('button', { name: '用贴纸' })).toHaveAttribute('aria-pressed', 'false')
    // and 文字 is exclusive too
    await section('文字').getByRole('button', { name: '用文字' }).click()
    await expect(activeTitles).toHaveText('文字')

    // and they collapse: closing 标记 takes its tools out of the panel
    await page
      .locator('.image-panel-section', { hasText: '标记' })
      .locator('.image-panel-section-toggle')
      .click()
    await expect(page.locator('.image-mark-tool', { hasText: '方框' })).toHaveCount(0)
    await page
      .locator('.image-panel-section', { hasText: '标记' })
      .locator('.image-panel-section-toggle')
      .click()
    await expect(page.locator('.image-mark-tool', { hasText: '方框' })).toHaveCount(1)

    const layer = page.locator('.image-mark-layer')
    const box = (await layer.boundingBox())!

    // 1. colour: pixels change during the drag, not only after it
    await pickTool(page, '画笔')
    await pickTool(page, '颜色')
    await page.mouse.move(box.x + 40, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + 200, box.y + 120, { steps: 10 })
    const colourDrag = await pixels(page)
    await page.mouse.up()
    expect(colourDrag.painted).toBeGreaterThan(200)

    // 2. eraser: transparency appears during the drag
    await pickTool(page, '橡皮擦')
    await page.mouse.move(box.x + 60, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + 260, box.y + 240, { steps: 10 })
    const eraserDrag = await pixels(page)
    await page.mouse.up()
    expect(eraserDrag.transparent).toBeGreaterThan(300)

    // 3. and the committed result matches what was previewed
    await page.waitForTimeout(400)
    const settled = await pixels(page)
    expect(Math.abs(settled.transparent - eraserDrag.transparent)).toBeLessThan(200)
  } finally {
    await closeAndSaveVideo(launched, 'image-mark-live')
  }
})