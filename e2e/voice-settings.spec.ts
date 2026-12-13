import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, screenshotPath } from './helpers'

test('voice settings section renders and saves', async () => {
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'zh',
    settings: { starPrompt: { resolved: true } },
    videoDir: 'voice-smoke',
  })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()
    await expect(page.getByText('启用语音输入')).toBeVisible()
    await page.screenshot({ path: screenshotPath('voice-settings-cloud') })

    // sentence auto-send only applies to live output; whole-take leaves it off
    const autoSend = page.getByRole('switch', { name: '断句后自动发送' })
    await expect(autoSend).toBeDisabled()
    await page.getByRole('button', { name: '输出方式' }).click()
    await page.getByRole('option', { name: '实时（流式）' }).click()
    await expect(autoSend).toBeEnabled()
    await expect(autoSend).toHaveAttribute('aria-checked', 'false')
    await autoSend.click()
    await expect(autoSend).toHaveAttribute('aria-checked', 'true')
    await page.locator('.set-pane-actions .set-btn.primary').click()
    await page.locator('.set-close').click()

    // persists across a reopen
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()
    await expect(page.getByRole('switch', { name: '断句后自动发送' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await page.locator('.set-close').click()

    // switch the engine to the local branch and screenshot the model manager
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()
    await page.getByRole('button', { name: '引擎' }).click()
    await page.getByRole('option', { name: '本地模型' }).click()
    await page.screenshot({ path: screenshotPath('voice-settings-local') })

    await page
      .locator('.set-nav-item')
      .filter({ hasText: /^本地模型$/ })
      .click()
    await expect(page.getByText('Paraformer streaming zh+en')).toBeVisible()
    await page.screenshot({ path: screenshotPath('voice-settings-models') })
  } finally {
    await closeAndSaveVideo(launched)
  }
})
