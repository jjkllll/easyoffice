/**
 * The information panel shows what the file says about itself.
 *
 * The fixture is a real JPEG (encoded by the app's own canvas) with a hand-built
 * EXIF APP1 segment spliced in, so the assertion is about bytes the parser
 * really reads, and the picture still decodes.
 */
import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'

const SOURCE = join(__dirname, 'assets', 'camera-exif.jpg')

test('the info page lists the EXIF tags of a JPEG', async () => {
  test.setTimeout(180_000)
  const launched = await launchShell({ onboardingSeen: true, openFile: SOURCE, lang: 'zh' })
  try {
    const page = await waitForPageWithUrl(launched.app, '://image/')
    await page.locator('.image-canvas').waitFor({ timeout: 30_000 })

    await page.locator('.image-side-tab', { hasText: '信息' }).click()
    const info = page.locator('.image-info')
    await expect(info).toBeVisible({ timeout: 10_000 })
    await expect(info).toContainText('Canon EOS R6')
    await expect(info).toContainText('2024-05-01 18:30:00')
    await expect(info).toContainText('f/2.8')
    await expect(info).toContainText('400')
  } finally {
    await closeAndSaveVideo(launched, 'image-exif')
  }
})
