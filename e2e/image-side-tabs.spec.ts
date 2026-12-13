import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

test('the side tabs are layers-first with history last, and 属性 holds the file info', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'side-tabs' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: 'AI 图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })
    const labels = await editor.locator('.image-side-tab').allInnerTexts()
    console.log('TABS', JSON.stringify(labels))
    expect(labels[0]).toBe('图层')
    expect(labels[labels.length - 1]).toBe('历史')
    expect(labels).not.toContain('信息')
    expect(await editor.locator('.image-side-tab.on').innerText()).toBe('图层')

    // 文件 → 属性… opens the dialog that replaced the 信息 page
    await editor.locator('.image-ribbon-tab, .ribbon-tab').first().click().catch(() => undefined)
    await editor.getByRole('button', { name: '属性…' }).click()
    await expect(editor.locator('.image-dialog')).toContainText('属性')
    await expect(editor.locator('.image-dialog')).toContainText('未命名')
    await editor.locator('.image-dialog').getByRole('button', { name: '关闭' }).click()
    console.log('TABS-OK')
  } finally {
    await closeAndSaveVideo(launched, 'side-tabs').catch(() => undefined)
  }
})
