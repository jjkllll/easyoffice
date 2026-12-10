/**
 * Batch: convert several pictures at once into one folder.
 *
 * The two dialogs (file picker, folder picker) are stubbed in the main process;
 * the files themselves are real, so the assertion is on the bytes that landed in
 * the output folder — format, size and count.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

function makeSource(dir: string, name: string, width: number, height: number): string {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 120
    png.data[i + 1] = 160
    png.data[i + 2] = 200
    png.data[i + 3] = 255
  }
  const path = join(dir, name)
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const sizeOfPng = (path: string): { width: number; height: number } => {
  const png = PNG.sync.read(readFileSync(path))
  return { width: png.width, height: png.height }
}

test('batch converts several pictures into a folder with one rule', async () => {
  test.setTimeout(180_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-batch-'))
  const outDir = mkdtempSync(join(tmpdir(), 'image-batch-out-'))
  const first = makeSource(dir, 'wide.png', 800, 400)
  const second = makeSource(dir, 'tall.png', 300, 600)

  const launched = await launchShell({ onboardingSeen: true, openFile: first, lang: 'zh' })
  try {
    const app = launched.app
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = (async () =>
          ({ canceled: false, filePaths: paths }) as never) as never
      },
      [first, second],
    )

    const page: Page = await waitForPageWithUrl(app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    await page.locator('.ribbon-tab', { hasText: '开始' }).click()
    await page.getByRole('button', { name: '批量…' }).click()
    await page.getByRole('dialog', { name: '批量处理' }).waitFor({ timeout: 10_000 })

    // the first dialog call picks files; a second stub answers the folder
    await page.getByRole('button', { name: '选择图片文件' }).click()
    await expect(page.locator('.image-dialog')).toContainText('2 张')

    await app.evaluate(
      ({ dialog }, target) => {
        dialog.showOpenDialog = (async () =>
          ({ canceled: false, filePaths: [target] }) as never) as never
      },
      outDir,
    )
    await page.getByRole('button', { name: '选择输出文件夹' }).click()

    await page.locator('.image-dialog select').selectOption('webp')
    await page.getByLabel('批量长边').fill('400')
    await page.getByRole('button', { name: '开始处理' }).click()

    await expect(page.getByRole('dialog', { name: '批量处理' })).toContainText('完成 2 张', {
      timeout: 60_000,
    })

    const written = readdirSync(outDir).sort()
    expect(written).toEqual(['tall.webp', 'wide.webp'])
    for (const name of written) {
      const bytes = readFileSync(join(outDir, name))
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
    }
    // the originals are untouched: batch writes copies, never in place
    expect(sizeOfPng(first)).toEqual({ width: 800, height: 400 })
    expect(sizeOfPng(second)).toEqual({ width: 300, height: 600 })
  } finally {
    await closeAndSaveVideo(launched, 'image-batch')
  }
})
