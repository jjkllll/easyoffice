/**
 * AI background removal, end to end.
 *
 * The weight is downloaded on demand, so the test seeds one into the launch's own
 * user-data folder (copying the real file when it is available on this machine)
 * and then runs the model for real: the panel must offer the button, clicking it
 * must take a few seconds and must actually punch the background out.
 *
 * When no local weight exists the spec still checks the download entry — that is
 * the state a fresh install is in — and skips the inference half.
 */
import { test, expect, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

/** a photo-like subject on a flat background: the model should keep the circle */
function makeSource(dir: string): string {
  const png = new PNG({ width: 480, height: 480 })
  for (let y = 0; y < 480; y++) {
    for (let x = 0; x < 480; x++) {
      const i = (480 * y + x) << 2
      const inSubject = (x - 240) ** 2 + (y - 240) ** 2 < 140 ** 2
      png.data[i] = inSubject ? 210 : 240
      png.data[i + 1] = inSubject ? 120 : 240
      png.data[i + 2] = inSubject ? 80 : 235
      png.data[i + 3] = 255
    }
  }
  const path = join(dir, 'subject.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

const transparent = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas context')
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let i = 3; i < data.length; i += 4) if ((data[i] as number) < 24) count += 1
    return count
  })

/** a weight a previous run downloaded, if this machine has one */
function localModel(id: string): string | null {
  const path = join(process.env.APPDATA ?? tmpdir(), 'EasyOffice', 'models', id + '.onnx')
  return existsSync(path) ? path : null
}

test('AI background removal: download entry, then a real run of the model', async () => {
  test.setTimeout(300_000)
  const dir = mkdtempSync(join(tmpdir(), 'image-ai-'))
  const source = makeSource(dir)

  // the weight is seeded into a profile BEFORE launch: seeding it afterwards
  // would need a reload, and a reload tears down the tab's webContents
  // the light model is the one that runs everywhere; the spec uses it when present
  const model = localModel('modnet-lite')
  const profile = mkdtempSync(join(tmpdir(), 'image-ai-profile-'))
  if (model) {
    mkdirSync(join(profile, 'models'), { recursive: true })
    copyFileSync(model, join(profile, 'models', 'modnet-lite.onnx'))
  }

  const launched = await launchShell({
    onboardingSeen: true,
    openFile: source,
    lang: 'zh',
    userDataDir: profile,
  })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })
    // the 去背景 controls live on the 图像 page
    await page.locator('.ribbon-tab', { hasText: '图像' }).click()
    await page.getByRole('button', { name: '画布大小…' }).click()

    if (!model) {
      // fresh install: the panel offers the downloads, and nothing else
      await expect(page.getByRole('button', { name: /MODNet/ })).toBeVisible({ timeout: 10_000 })
      await expect(page.getByRole('button', { name: 'AI 去背景' })).toHaveCount(0)
      console.log('no local weight: only the download entry was checked')
      return
    }

    await expect(page.getByRole('button', { name: 'AI 去背景' })).toBeVisible({ timeout: 15_000 })

    const before = await transparent(page)
    const started = Date.now()
    await page.getByRole('button', { name: 'AI 去背景' }).click()

    // Two honest outcomes, both verified: the model ran and removed the
    // background, or the machine could not give the wasm heap the ~2 GB a
    // 1024² BiRefNet needs and said so. Anything else (a silent no-op, a bare
    // numeric abort) fails this test.
    const finished = expect
      .poll(
        async () => {
          const after = await transparent(page)
          const status = await page.evaluate(
            () => document.querySelector('.image-status-message')?.textContent ?? '',
          )
          if (after > before + 5000) return 'cutout'
          if (status.includes('内存不足')) return 'memory'
          return 'pending'
        },
        { timeout: 240_000 },
      )
      .not.toBe('pending')
    await finished
    const outcome = await page.evaluate(async () => {
      const canvas = document.querySelector('.image-canvas') as HTMLCanvasElement
      const ctx = canvas.getContext('2d')
      if (!ctx) return 'no-canvas'
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let count = 0
      for (let i = 3; i < data.length; i += 4) if ((data[i] as number) < 24) count += 1
      const status = document.querySelector('.image-status-message')?.textContent ?? ''
      return count > 5000 ? 'cutout' : status.includes('内存不足') ? 'memory' : 'other'
    })
    console.log(`AI outcome: ${outcome} after ${((Date.now() - started) / 1000).toFixed(1)}s`)

    if (outcome === 'cutout') {
      // and it is one undoable step
      await page.locator('.qa-btn[aria-label="撤销"]').click()
      await expect.poll(() => transparent(page), { timeout: 20_000 }).toBeLessThan(before + 5000)
    } else {
      // the memory message must not have touched the picture
      expect(outcome).toBe('memory')
      expect(await transparent(page)).toBeLessThan(before + 5000)
    }
  } finally {
    await closeAndSaveVideo(launched, 'image-ai-cutout')
  }
})