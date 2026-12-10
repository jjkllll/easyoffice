/**
 * The signature pad: draw in the dialog, then stamp it onto the picture as
 * vector strokes — which means it lands, it is undoable, and the picture gets
 * ink where the signature was placed.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string): string {
  const png = new PNG({ width: 600, height: 400 })
  png.data.fill(252)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const path = join(dir, 'doc.png')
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
        Math.abs((data[i] as number) - 252) +
        Math.abs((data[i + 1] as number) - 252) +
        Math.abs((data[i + 2] as number) - 252)
      if (distance > 40) count += 1
    }
    return count
  })

test('a signature drawn in the pad lands on the picture and can be undone', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-signature-'))
  const source = makeSource(dir)

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBe(0)

    await page.locator('.ribbon-tab', { hasText: '标记' }).click()
    await page.getByRole('button', { name: '签名…' }).click()
    const dialog = page.getByRole('dialog', { name: '签名' })
    await expect(dialog).toBeVisible({ timeout: 10_000 })

    // sign with two strokes in the pad
    const pad = page.locator('.image-signature-pad')
    const box = (await pad.boundingBox())!
    const sign = async (offsetY: number) => {
      await page.mouse.move(box.x + 40, box.y + box.height / 2 + offsetY)
      await page.mouse.down()
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(
          box.x + 40 + i * 30,
          box.y + box.height / 2 + offsetY + Math.sin(i / 2) * 18,
        )
      }
      await page.mouse.up()
    }
    await sign(-20)
    await sign(20)

    await dialog.getByRole('button', { name: '放到图片上' }).click()
    await expect(dialog).toBeHidden()

    // ink is on the picture now
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBeGreaterThan(300)

    // and one undo takes it away
    await page.locator('.qa-btn[aria-label="撤销"]').click()
    await expect.poll(() => ink(page), { timeout: 15_000 }).toBe(0)

    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('添加签名')
  } finally {
    await closeAndSaveVideo(launched, 'image-signature')
  }
})
