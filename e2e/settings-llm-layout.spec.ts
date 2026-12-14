import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo } from './helpers'

/**
 * 大语言模型 page layout: the recommendation sits *under* the machine numbers it
 * talks about, gives its reason, offers no download, and the model table it feeds
 * is called 可用模型列表.
 */
test('the recommendation lives under the machine card and offers no download', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh' })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click({ timeout: 60_000 })
    await page.locator('.set-nav-item').filter({ hasText: /^大语言模型$/ }).click()
    await page.locator('.set-subtab').filter({ hasText: /^本地模型$/ }).click()
    const pane = page.locator('.set-llm')
    await expect(pane).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(3000)

    // one card holds both: the machine numbers and the recommendation
    const cards = pane.locator('.set-llm-card')
    const first = cards.first()
    const firstText = await first.innerText()
    console.log('FIRST-CARD', JSON.stringify(firstText.slice(0, 320)))
    expect(firstText).toContain('机器性能与推荐')
    expect(firstText).toContain('推荐模型')
    // order: machine numbers before the recommendation
    expect(firstText.indexOf('推荐模型')).toBeGreaterThan(firstText.indexOf('预算'))

    // a reason is given
    expect(firstText).toMatch(/理由：.+/)

    // no download button inside the recommendation card
    const downloads = await first.locator('button', { hasText: '下载' }).count()
    console.log('DOWNLOAD-BUTTONS-IN-RECOMMENDATION', downloads)
    expect(downloads).toBe(0)

    // the model table is named 可用模型列表
    const tableCard = cards.filter({ hasText: '可用模型列表' })
    await expect(tableCard).toHaveCount(1)
    console.log('LLM-LAYOUT-OK')
    // close the modal so the app quits promptly (an open dialog stalls teardown)
    await page.locator('.set-close').click({ timeout: 5_000 }).catch(() => undefined)
  } finally {
    await closeAndSaveVideo(launched).catch(() => undefined)
  }
})
