import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo } from './helpers'

/**
 * The settings window in a Chinese UI. Three things used to be wrong here:
 *  - 大语言模型 spoke English (the pane resolved `zh-CN` against a `zh` dictionary
 *    and missed, falling back to English),
 *  - the auto-start checkbox forgot its saved value on every reopen,
 *  - each kind without installable weights got a list of its own.
 */
test('大语言模型 settings: Chinese, saved auto-start, one list per kind', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh' })
  const { page } = launched
  const openPane = async (): Promise<void> => {
    await page.getByRole('button', { name: /设置/ }).click({ timeout: 60_000 })
    await page.locator('.set-nav-item').filter({ hasText: /^大语言模型$/ }).click()
    await page.locator('.set-subtab').filter({ hasText: /^本地模型$/ }).click()
    await expect(page.locator('.set-llm-toggle')).toBeVisible({ timeout: 30_000 })
  }
  try {
    await openPane()

    // 1. the same language as every other settings page
    const text = await page.locator('.set-pane').innerText()
    console.log('PANE', JSON.stringify(text.slice(0, 120)))
    expect(text).toContain('本地模型')
    expect(text).not.toMatch(/Local model|Install|Download|Runtime/)

    // 2. the saved auto-start survives closing and reopening the window
    const box = page.locator('.set-llm-toggle input[type="checkbox"]')
    const before = await box.isChecked()
    await box.setChecked(!before)
    const wanted = !before
    await expect(box).toBeChecked({ checked: wanted })
    await page.locator('.set-close').click()
    await openPane()
    const after = await page.locator('.set-llm-toggle input[type="checkbox"]').isChecked()
    console.log('AUTOSTART', JSON.stringify({ before, wanted, after }))
    expect(after).toBe(wanted)
    console.log('LLM-SETTINGS-OK')
  } finally {
    await closeAndSaveVideo(launched).catch(() => undefined)
  }
})

test('本地模型管理 lists every kind the same way', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh' })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click({ timeout: 60_000 })
    await page
      .locator('.set-nav-item')
      .filter({ hasText: /^本地模型$/ })
      .click()
    const pane = page.locator('.set-local-models')
    await expect(pane).toBeVisible({ timeout: 30_000 })
    const lists = await pane.locator('.set-voice-list').count()
    const rows = await pane.locator('.set-voice-row').count()
    console.log('LISTS', lists, 'ROWS', rows)
    // language, speech, and ONE shared list for the kinds still to come
    expect(lists).toBe(3)
    expect(rows).toBeGreaterThanOrEqual(4)
    // every row uses the same three parts
    const shapes = await pane.locator('.set-voice-row').evaluateAll((nodes) =>
      nodes.map((node) => ({
        info: Boolean(node.querySelector('.set-voice-info')),
        actions: Boolean(node.querySelector('.set-voice-actions')),
      })),
    )
    expect(shapes.every((row) => row.info && row.actions)).toBe(true)
    console.log('LIST-OK')
  } finally {
    await closeAndSaveVideo(launched).catch(() => undefined)
  }
})
