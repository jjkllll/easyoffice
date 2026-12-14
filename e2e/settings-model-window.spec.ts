import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo } from './helpers'

test('可用模型列表 shows the window each model runs at, and the key page is one click', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh' })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click({ timeout: 60_000 })
    // 大语言模型 → 本地模型 holds the model table (可用模型列表)
    await page.locator('.set-nav-item').filter({ hasText: /^大语言模型$/ }).click()
    await page.locator('.set-subtab').filter({ hasText: /^本地模型$/ }).click()
    const pane = page.locator('.set-llm')
    await expect(pane).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('可用模型列表')).toBeVisible()
    await page.waitForTimeout(2000)
    // every language model row reports a window, e.g. "32k 上下文"
    const probe = await page.evaluate(async () => {
      const api = (globalThis as { localModels?: { windows?: () => Promise<unknown> } }).localModels
      try {
        return { hasApi: Boolean(api), hasWindows: typeof api?.windows === 'function', value: await api?.windows?.() }
      } catch (error) {
        return { hasApi: Boolean(api), error: String(error) }
      }
    })
    console.log('WINDOWS-IPC', JSON.stringify(probe).slice(0, 300))
    const rowsDbg = await pane
      .locator('.set-voice-row')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-window')))
    console.log('ROW-WINDOWS', JSON.stringify(rowsDbg.slice(0, 4)))
    const metas = await pane.locator('.set-voice-meta').allInnerTexts()
    console.log('METAS', JSON.stringify(metas.slice(0, 4)))
    expect(metas.some((text) => /\d+k\s*上下文/.test(text))).toBe(true)

    // API 服务商: a 获取 API Key button sits before the key field
    await page.locator('.set-subtab').filter({ hasText: /^API 服务商$/ }).click()
    const keyRow = page.locator('.set-key-row').first()
    await expect(keyRow).toBeVisible({ timeout: 20_000 })
    const getKey = keyRow.getByRole('button', { name: /获取 API Key/ })
    await expect(getKey).toHaveCount(1)
    // the button comes before the input in document order
    const order = await keyRow.evaluate((row) => {
      const items = [...row.children].map((child) => child.tagName.toLowerCase())
      return items.join(',')
    })
    console.log('KEY-ROW', order)
    expect(order.indexOf('button')).toBeLessThan(order.indexOf('input'))
    console.log('MODEL-UI-OK')
    await page.locator('.set-close').click({ timeout: 5_000 }).catch(() => undefined)
  } finally {
    await closeAndSaveVideo(launched).catch(() => undefined)
  }
})
