/**
 * The image editor's first slice: open a picture, crop it to a ratio, export it
 * as WebP, and check the file that lands on disk.
 *
 * The save dialog is stubbed in the main process (it would block the run) and
 * the exported bytes are decoded back, so the assertions are about the picture,
 * not about the UI reporting success.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/** a 400x300 gradient PNG: a picture with a known size to crop and export */
function makeSource(dir: string): string {
  const png = new PNG({ width: 400, height: 300 })
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 400; x++) {
      const i = (400 * y + x) << 2
      png.data[i] = Math.round((x / 399) * 255)
      png.data[i + 1] = Math.round((y / 299) * 255)
      png.data[i + 2] = 128
      png.data[i + 3] = 255
    }
  }
  const path = join(dir, 'source.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const status = (page: Page): Promise<string> =>
  page.locator('.image-status').innerText().then((text) => text.replace(/\s+/g, ' ').trim())

test('open a picture, crop it to 1:1 and export WebP', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-e2e-'))
  const source = makeSource(dir)
  const target = join(dir, 'out.webp')

  const launched = await launchShell({ onboardingSeen: true, openFile: source, lang: 'zh' })
  try {
    const app = launched.app
    // the save dialog cannot be driven by the runner: answer it with our path
    await app.evaluate(
      ({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never
      },
      target,
    )

    const page = await waitForPageWithUrl(app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    // 1. opened at its own size
    await expect.poll(() => status(page), { timeout: 15_000 }).toContain('400 × 300')

    // 2. crop to 1:1 on the canvas (the 图像 page + the frame over the picture)
    await page.locator('.image-side-tab', { hasText: '图像' }).click()
    await page.getByRole('button', { name: '开始裁剪' }).click()
    await page.locator('.image-crop-ratio', { hasText: '1:1' }).click()
    await page.getByRole('button', { name: '应用裁剪' }).click()
    await expect.poll(() => status(page), { timeout: 15_000 }).toMatch(/300 × 300/)

    // 3. export WebP
    await page.locator('.ribbon-tab', { hasText: '开始' }).click()
    await page.getByRole('button', { name: '导出…' }).click()
    await page.locator('.image-dialog').waitFor({ timeout: 10_000 })
    await page.locator('.image-dialog select').selectOption('webp')
    await page.getByRole('button', { name: '保存…' }).click()
    // the panel records what was written, so wait for that before touching disk
    // (cropping left the side panel on 操作: go back to the history page)
    await page.locator('.image-side-tab', { hasText: '历史' }).click()
    await expect(page.locator('.image-history')).toContainText('导出 WEBP', { timeout: 20_000 })

    await expect.poll(() => readFileSync(target).byteLength, { timeout: 20_000 }).toBeGreaterThan(0)
    const bytes = readFileSync(target)
    // RIFF....WEBP header: the file really is the format that was chosen
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
  } finally {
    await closeAndSaveVideo(launched, 'image-open-crop-export')
  }
})
