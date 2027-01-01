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

test('Markdown semantic memory recalls by embedding, toggle disables embeddings, clear stops recall', async () => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-md-memory-semantic-'))
  const mdPath = join(dir, 'semantic.md')
  writeFileSync(mdPath, '# Semantic memory\n\nSome content.\n')
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'markdown-memory-semantic',
    openFile: mdPath,
  })
  try {
    const editor = await waitForPageWithUrl(launched.app, '://markdown/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
    const rail = editor.locator('.ai-rail')
    if ((await rail.count()) > 0) await rail.first().click()
    const composer = editor.locator('.ai-input-box textarea')
    await expect(composer).toBeVisible({ timeout: 30_000 })
    await editor.evaluate((path) => {
      localStorage.setItem('easyoffice.markdown.taskMemory.v1:' + path, JSON.stringify([
        { goal: '统计华东销售', status: 'completed', lastReply: '华东销售额 12345', actions: ['query_sql'], failedActions: 0, turns: 2, updatedAt: 1000 },
      ]))
    }, mdPath)
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as {
        __capturedAi?: { messages?: Array<{ role?: string; text?: string }> }
        __embedCalls?: Array<{ kind?: string; texts?: string[] }>
      }
      g.__embedCalls = []
      g.__capturedAi = undefined
      ipcMain.removeHandler('kb:embed-memory')
      ipcMain.handle('kb:embed-memory', (_event, raw: unknown) => {
        const input = raw as { texts?: unknown; kind?: unknown }
        g.__embedCalls!.push({
          kind: typeof input.kind === 'string' ? input.kind : '',
          texts: Array.isArray(input.texts) ? input.texts.filter((text): text is string => typeof text === 'string') : [],
        })
        return (Array.isArray(input.texts) ? input.texts : []).map(() => [1, 0])
      })
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string; messages?: unknown[] }) => {
        g.__capturedAi = request
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
        }
        setTimeout(() => { send({ type: 'delta', text: 'MD_MEMORY_OK' }); send({ type: 'done' }) }, 20)
      })
    })
    const ask = async () => {
      await composer.fill('上次那个结果是什么')
      await composer.press('Enter')
    }
    const resetCapture = async () => {
      await launched.app.evaluate(() => {
        const g = globalThis as unknown as { __capturedAi: unknown; __embedCalls: unknown[] }
        g.__capturedAi = undefined
        g.__embedCalls = []
      })
    }
    const lastUser = () => launched.app.evaluate(() => {
      const g = globalThis as unknown as { __capturedAi?: { messages?: Array<{ role?: string; text?: string }> } }
      return g.__capturedAi?.messages?.filter((m) => m.role === 'user').at(-1)?.text ?? ''
    })
    await ask()
    await expect.poll(lastUser, { timeout: 30_000 }).toContain('<task-memory>')
    const first = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __embedCalls?: Array<{ kind?: string }> }
      return g.__embedCalls ?? []
    })
    expect(first.map((call) => call.kind)).toEqual(['query', 'doc'])
    expect(await lastUser()).toContain('统计华东销售')
    await expect(editor.locator('.ai-chat')).toContainText('MD_MEMORY_OK')
    await editor.waitForTimeout(400)
    const actions = editor.locator('.ai-panel-header-actions')
    await actions.getByRole('button', { name: 'Semantic memory: on' }).click()
    await resetCapture()
    await ask()
    await expect.poll(lastUser, { timeout: 30_000 }).toContain('<task-memory>')
    const offCalls = await launched.app.evaluate(() => (globalThis as unknown as { __embedCalls?: unknown[] }).__embedCalls ?? [])
    expect(offCalls).toHaveLength(0)
    await editor.waitForTimeout(400)
    await actions.getByRole('button', { name: 'Clear memory' }).click()
    await resetCapture()
    await ask()
    await expect.poll(lastUser, { timeout: 30_000 }).not.toContain('<task-memory>')
    const afterClearCalls = await launched.app.evaluate(() => (globalThis as unknown as { __embedCalls?: unknown[] }).__embedCalls ?? [])
    expect(afterClearCalls).toHaveLength(0)
  } finally {
    await closeAndSaveVideo(launched, 'markdown-memory-semantic')
  }
})
