import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, screenshotPath, waitForPageWithUrl } from './helpers'

/**
 * The composer microphone appears only when Settings › Voice input is enabled,
 * and a click either starts a take or explains why it cannot. Transcription
 * itself needs a configured engine, so a failure message is the expected end
 * state in a scratch profile.
 *
 * Voice is enabled before a document opens: once a tab is showing, Settings
 * lives behind the shell's account menu, not the home screen.
 */
test('the AI composer offers the microphone once voice input is enabled', async () => {
  const fixture = join(__dirname, 'assets/justify-pagegap-fr.docx')
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'zh',
    videoDir: 'voice-composer',
  })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()
    await page.getByRole('switch', { name: '启用语音输入' }).click()
    await page.locator('.set-pane-actions .set-btn.primary').click()
    await page.locator('.set-close').click()

    await page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const editor = await waitForPageWithUrl(launched.app, '://docs/')
    const dock = editor.locator('.ai-dock')
    await expect(dock).toBeVisible()
    const mic = dock.locator('.ai-voice-btn')
    await expect(mic).toBeVisible({ timeout: 20_000 })
    await editor.screenshot({ path: screenshotPath('voice-composer-idle') })

    await mic.click()
    // opening the device is async: give it a moment, then either stop the take
    // (a microphone exists) or accept the error the click already produced
    await editor.waitForTimeout(1500)
    if ((await mic.getAttribute('aria-pressed')) === 'true') {
      await editor.screenshot({ path: screenshotPath('voice-composer-recording') })
      await mic.click()
    }
    await expect(dock.locator('.ai-voice-error')).toBeVisible({ timeout: 25_000 })
    await editor.screenshot({ path: screenshotPath('voice-composer-error') })
  } finally {
    await closeAndSaveVideo(launched)
  }
})
