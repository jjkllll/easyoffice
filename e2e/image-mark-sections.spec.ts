import { test, expect } from '@playwright/test'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

test('the 操作 sections are exclusive: opening one closes the others', async () => {
  test.setTimeout(300_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'zh', videoDir: 'mark-sections' })
  const { app, page } = launched
  try {
    await page.locator('.quick-card', { hasText: '图片' }).first().click()
    const editor = await waitForPageWithUrl(app, '://image/')
    await expect(editor.locator('.image-side-tab').first()).toBeVisible({ timeout: 60_000 })
    await editor.keyboard.press('Control+n')
    await editor.locator('.image-dialog').getByRole('button', { name: '新建' }).click()
    await editor.locator('.image-side-tab', { hasText: '操作' }).click()

    const sections = editor.locator('.image-panel-section')
    await expect(sections).toHaveCount(6)
    const titles = await sections.evaluateAll((list) =>
      list.map((node) => node.querySelector('.image-panel-section-title')?.textContent ?? ''),
    )
    // 图片尺寸 sits between 裁剪 and 去背景
    expect(titles.slice(0, 3)).toEqual(['裁剪', '图片尺寸', '去背景'])
    const openTitles = async () => {
      const nodes = await sections.evaluateAll((list) =>
        list.map((node) => ({
          title: node.querySelector('.image-panel-section-title')?.textContent ?? '',
          open: node.classList.contains('open'),
        })),
      )
      return nodes.filter((node) => node.open).map((node) => node.title)
    }
    // exactly one open on arrival
    expect(await openTitles()).toHaveLength(1)

    // open 裁剪: 标记 closes
    await sections.filter({ hasText: '裁剪' }).locator('.image-panel-section-toggle').click()
    expect(await openTitles()).toEqual(['裁剪'])

    // open 文字: still exactly one
    await sections.filter({ hasText: '文字' }).locator('.image-panel-section-toggle').click()
    expect(await openTitles()).toEqual(['文字'])

    // click 文字 again: none open
    await sections.filter({ hasText: '文字' }).locator('.image-panel-section-toggle').click()
    expect(await openTitles()).toEqual([])
    console.log('SECTIONS-OK')
  } finally {
    await closeAndSaveVideo(launched, 'mark-sections').catch(() => undefined)
  }
})
