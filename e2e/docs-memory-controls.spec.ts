import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, 'assets/justify-pagegap-fr.docx')

test('Docs AI panel has semantic-memory and clear-memory controls that persist/clear state', async () => {
  test.setTimeout(120_000)
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'docs-memory-controls',
    settings: { starPrompt: { resolved: true } },
  })
  const { page } = launched
  try {
    await page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const editor = await waitForPageWithUrl(launched.app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
    const composer = editor.locator('.ai-input-box textarea')
    if ((await composer.count()) === 0 || !(await composer.isVisible())) {
      await editor.getByRole('button', { name: 'EasyOffice AI' }).first().click()
    }
    await expect(composer).toBeVisible({ timeout: 30_000 })
    const actions = editor.locator('.ai-panel-header-actions')
    const onBtn = actions.getByRole('button', { name: 'Semantic memory: on' })
    const clearBtn = actions.getByRole('button', { name: 'Clear memory' })
    await expect(onBtn).toBeVisible()
    await expect(onBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(clearBtn).toBeVisible()
    await onBtn.click()
    await expect(actions.getByRole('button', { name: 'Semantic memory: off' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(await editor.evaluate(() => localStorage.getItem('easyoffice.docs.semanticMemory'))).toBe('off')
    await actions.getByRole('button', { name: 'Semantic memory: off' }).click()
    expect(await editor.evaluate(() => localStorage.getItem('easyoffice.docs.semanticMemory'))).toBe('on')
    const keys = await editor.evaluate((path) => {
      const scope = path
      const seeded = {
        state: `easyoffice.docs.taskState.v1:${scope}`,
        memory: `easyoffice.docs.taskMemory.v1:${scope}`,
        metrics: `easyoffice.docs.requestMetrics.v1:${scope}`,
      }
      localStorage.setItem(seeded.state, '{"goal":"整理试卷","status":"completed","updatedAt":1}')
      localStorage.setItem(seeded.memory, '[]')
      localStorage.setItem(seeded.metrics, '[]')
      return seeded
    }, fixture)
    await clearBtn.click()
    await expect.poll(async () => editor.evaluate((seeded) =>
      Object.values(seeded).every((key) => localStorage.getItem(key) === null), keys), { timeout: 5_000 }).toBe(true)
  } finally {
    await closeAndSaveVideo(launched, 'docs-memory-controls')
  }
})

test('Markdown AI panel also exposes the shared semantic-memory and clear-memory controls', async () => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-md-memory-'))
  const mdPath = join(dir, 'memory.md')
  writeFileSync(mdPath, '# Memory test\n\nSome content.\n')
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'markdown-memory-controls',
    openFile: mdPath,
  })
  try {
    const editor = await waitForPageWithUrl(launched.app, '://markdown/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
    const rail = editor.locator('.ai-rail')
    if ((await rail.count()) > 0) await rail.first().click()
    await expect(editor.locator('.ai-input-box textarea')).toBeVisible({ timeout: 30_000 })
    const actions = editor.locator('.ai-panel-header-actions')
    const onBtn = actions.getByRole('button', { name: 'Semantic memory: on' })
    const clearBtn = actions.getByRole('button', { name: 'Clear memory' })
    await expect(onBtn).toBeVisible()
    await expect(clearBtn).toBeVisible()
    await onBtn.click()
    expect(await editor.evaluate(() => localStorage.getItem('easyoffice.markdown.semanticMemory'))).toBe('off')
    const keys = await editor.evaluate((path) => {
      const seeded = {
        state: `easyoffice.markdown.taskState.v1:${path}`,
        memory: `easyoffice.markdown.taskMemory.v1:${path}`,
        metrics: `easyoffice.markdown.requestMetrics.v1:${path}`,
      }
      for (const key of Object.values(seeded)) localStorage.setItem(key, '[]')
      return seeded
    }, mdPath)
    await clearBtn.click()
    await expect.poll(async () => editor.evaluate((seeded) =>
      Object.values(seeded).every((key) => localStorage.getItem(key) === null), keys)).toBe(true)
  } finally {
    await closeAndSaveVideo(launched, 'markdown-memory-controls')
  }
})
