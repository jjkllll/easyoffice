/**
 * The 操作 panel's 图片尺寸 section (percentage slider drives the width/height
 * boxes) and 去背景's colour picker, both in the panel now rather than in dialogs.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/** green screen everywhere, a blue subject in the middle */
function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 400; x++) {
      const i = (400 * y + x) << 2
      const inSubject = (x - 200) ** 2 + (y - 150) ** 2 < 60 ** 2
      png.data[i] = inSubject ? 40 : 20
      png.data[i + 1] = inSubject ? 90 : 200
      png.data[i + 2] = inSubject ? 220 : 60
      png.data[i + 3] = 255
    }
  }
  const path = join(dir, 'green.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const status = async (page: Page): Promise<string> =>
  (await page.locator('.image-status').innerText()).replace(/\s+/g, ' ')

const transparent = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let i = 3; i < data.length; i += 4) if ((data[i] as number) < 8) count += 1
    return count
  })

test('the 图片尺寸 section takes a percentage and the eyedropper removes a picked colour', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-pick-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('400 × 300')

    // 1. 操作 → 图片尺寸: everything applies live to the whole canvas, no apply/save
    await page.locator('.image-side-tab', { hasText: '操作' }).click()
    const sections = page.locator('.image-panel-section')
    const sizeSection = sections.filter({ hasText: '图片尺寸' }).first()
    await sizeSection.locator('.image-panel-section-toggle').click()
    await expect(sizeSection.getByRole('button', { name: '应用到文档' })).toHaveCount(0)
    await expect(sizeSection.getByRole('button', { name: '保存…' })).toHaveCount(0)
    // typed dimensions resize the picture live, with the aspect locked
    const widthInput = sizeSection.locator('input[aria-label="宽度"]')
    await widthInput.fill('800')
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('800 × 600')
    await expect(sizeSection.locator('input[aria-label="高度"]')).toHaveValue('600')
    await widthInput.blur()
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('400 × 300')
    await expect(widthInput).toHaveValue('400')
    // the percentage slider resizes live too
    await sizeSection.locator('input[aria-label="缩放百分比"]').fill('50')
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('200 × 150')
    await expect(widthInput).toHaveValue('200')
    await expect(sizeSection.locator('input[aria-label="高度"]')).toHaveValue('150')
    // rotation is an immediate whole-canvas turn (each is undoable)
    await sizeSection.getByRole('button', { name: '顺时针 90°' }).click()
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('150 × 200')
    // no dialog was opened on the way
    await expect(page.locator('.image-dialog')).toHaveCount(0)

    // back to full size for the cutout, so the numbers below stay round
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('200 × 150')
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('400 × 300')

    // 2. 容差抠图 lives in the 去背景 section of the same page: the colour box
    //    starts empty, 取色 arms the eyedropper, the click fills the box
    await sections.filter({ hasText: '去背景' }).first().locator('.image-panel-section-toggle').click()
    const before = await transparent(page)
    const swatch = page.locator('.image-cutout-colour')
    await expect(swatch).toHaveClass(/empty/)
    // 抠图 has nothing to work with until a colour is picked
    await expect(page.getByRole('button', { name: '抠图', exact: true })).toBeDisabled()

    await page.getByRole('button', { name: '取色' }).click()
    const layer = page.locator('.image-mark-layer')
    await layer.waitFor({ timeout: 10_000 })
    // the pointer becomes the eyedropper while the pick is armed
    await expect(layer).toHaveClass(/picking/)
    await expect.poll(async () => (await layer.boundingBox())?.width ?? 0, { timeout: 10_000 }).toBeGreaterThan(100)
    const box = (await layer.boundingBox())!
    // a corner is the green screen, not the subject
    await page.mouse.click(box.x + 8, box.y + 8)
    await expect(swatch).not.toHaveClass(/empty/)
    await expect(page.getByRole('button', { name: '抠图', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '抠图', exact: true }).click()

    const after = await transparent(page)
    expect(after).toBeGreaterThan(before + 1000)
    // the subject is still there: only the green went away
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
            const ctx = canvas.getContext('2d')
            if (!ctx) throw new Error('no canvas context')
            const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
            // the middle of the subject keeps its blue and its opacity
            const i = (Math.round(canvas.height / 2) * canvas.width + Math.round(canvas.width / 2)) * 4
            return { alpha: data[i + 3], blue: data[i + 2] }
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({ alpha: 255, blue: 220 })
  } finally {
    await closeAndSaveVideo(launched, 'image-size-pick')
  }
})
