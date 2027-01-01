import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, 'assets/justify-pagegap-fr.docx')

async function docText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __aidocs?: { editor?: { state: { doc: { textBetween: (a: number, b: number, sep: string) => string; content: { size: number } } } } }
    }
    const ed = w.__aidocs?.editor
    return ed ? ed.state.doc.textBetween(0, ed.state.doc.content.size, '\n') : ''
  })
}

async function setParagraphs(page: Page, paragraphs: string[]) {
  await page.evaluate((lines) => {
    const w = window as unknown as { __aidocs?: { editor?: { commands: { setContent: (value: unknown) => void } } } }
    w.__aidocs?.editor?.commands.setContent({
      type: 'doc',
      content: lines.map((text) => ({
        type: 'docParagraph',
        attrs: { docxIndex: null, styleId: 'Normal' },
        content: text ? [{ type: 'text', text }] : [],
      })),
    })
  }, paragraphs)
}

async function launchForContent() {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-docs-content-'))
  const settings = defaultAiSettings()
  settings.provider = 'custom'
  settings.providers.custom = {
    apiKey: 'stub',
    model: 'stub-model',
    baseUrl: 'http://127.0.0.1:9/v1',
  }
  writeFileSync(join(userDataDir, 'ai-settings.json'), JSON.stringify(resolveCustomEndpoints(settings)))
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'docs-content-process',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixture)
  const editor = await waitForPageWithUrl(launched.app, '://docs/')
  await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
  const composer = editor.locator('.ai-input-box textarea')
  if ((await composer.count()) === 0 || !(await composer.isVisible())) {
    await editor.getByRole('button', { name: 'EasyOffice AI' }).first().click()
  }
  await expect(editor.locator('.ai-input-box textarea')).toBeVisible({ timeout: 30_000 })
  return { launched, editor }
}

test('Docs content processing previews, applies and undoes the deterministic remove route without chat', async () => {
  test.setTimeout(120_000)
  const { launched, editor } = await launchForContent()
  try {
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __contentAiRequests: unknown[] }
      g.__contentAiRequests = []
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        g.__contentAiRequests.push(request)
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
          }
        }
        setTimeout(() => {
          send({ type: 'delta', text: '{"answers":[]}' })
          send({ type: 'done' })
        }, 20)
      })
    })
    await setParagraphs(editor, [
      '1. 中国的首都是哪里？',
      'A. 上海 B. 北京',
      '答案：B',
      '解析：北京是中国的首都。',
    ])
    const composer = editor.locator('.ai-input-box textarea')
    await expect(editor.locator('.ai-content-actions')).toHaveCount(0)
    await expect(editor.locator('.ai-content-action')).toHaveCount(0)
    await composer.fill('Remove answers from the whole document')
    await composer.press('Enter')
    const card = editor.locator('.ai-content-process')
    await expect(card).toHaveAttribute('data-status', 'review')
    await expect(card).toContainText('答案：B')
    await expect(card).toContainText('解析：北京是中国的首都。')
    const callsBefore = await launched.app.evaluate(() => (globalThis as unknown as { __contentAiRequests: unknown[] }).__contentAiRequests.length)
    expect(callsBefore).toBe(0)
    await card.locator('.ai-queue-send').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    const removed = await docText(editor)
    expect(removed).not.toContain('答案：B')
    expect(removed).not.toContain('解析：北京是中国的首都。')
    expect(removed).toContain('1. 中国的首都是哪里？')
    await card.locator('.ai-queue-discard').click()
    await expect(card).toHaveAttribute('data-status', 'undone')
    expect(await docText(editor)).toContain('答案：B')
    await card.locator('.ai-queue-send').click()
    await expect(card).toHaveCount(0)
    await expect(editor.locator('.ai-chat .ai-msg-user')).toHaveCount(0)
  } finally {
    await closeAndSaveVideo(launched, 'docs-content-remove')
  }
})

test('Docs content processing calls one minimal fill request with no chat history or tools', async () => {
  test.setTimeout(120_000)
  const { launched, editor } = await launchForContent()
  try {
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __contentAiRequests: unknown[]; __contentAiReply: string }
      g.__contentAiRequests = []
      g.__contentAiReply = JSON.stringify({
        fills: [
          { id: 1, answer: 'Beijing', confidence: 0.95 },
          { id: 2, answer: 'Shanghai', confidence: 0.9 },
        ],
        warnings: [],
      })
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        g.__contentAiRequests.push(request)
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
          }
        }
        setTimeout(() => {
          send({ type: 'delta', text: g.__contentAiReply })
          send({ type: 'done' })
        }, 30)
      })
    })
    await setParagraphs(editor, ['1. （ ）是中国的首都。', '2. ____ 是中国的经济中心。'])
    const composer = editor.locator('.ai-input-box textarea')
    await composer.fill('Fill answers for the whole document')
    await composer.press('Enter')
    const card = editor.locator('.ai-content-process')
    await expect(card).toHaveAttribute('data-status', 'review', { timeout: 30_000 })
    await expect(card).toContainText('Beijing')
    await expect(card).toContainText('Shanghai')
    const requests = await launched.app.evaluate(() => {
      const g = globalThis as unknown as {
        __contentAiRequests: Array<{ system: string; messages: Array<{ role: string; text: string }>; tools: unknown[] }>
      }
      return g.__contentAiRequests
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.tools).toEqual([])
    expect(requests[0]!.messages).toHaveLength(1)
    expect(requests[0]!.messages[0]!.role).toBe('user')
    expect(requests[0]!.messages[0]!.text).toContain('{{BLANK:1}}')
    expect(requests[0]!.messages[0]!.text).toContain('{{BLANK:2}}')
    expect(requests[0]!.system).toContain('bounded content-processing task')
    await card.locator('.ai-queue-send').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    const filled = await docText(editor)
    expect(filled).toContain('（Beijing）是中国的首都。')
    expect(filled).toContain('Shanghai')
    await expect(editor.locator('.ai-chat .ai-msg-user')).toHaveCount(0)
  } finally {
    await closeAndSaveVideo(launched, 'docs-content-fill')
  }
})

test('Docs content processing extracts answers into a panel without changing the document', async () => {
  test.setTimeout(120_000)
  const { launched, editor } = await launchForContent()
  try {
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __contentAiRequests: unknown[] }
      g.__contentAiRequests = []
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        g.__contentAiRequests.push(request)
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
          }
        }
        setTimeout(() => {
          send({ type: 'delta', text: '{"answers":[{"number":"1","answer":"Beijing","source":"existing"}],"warnings":[]}' })
          send({ type: 'done' })
        }, 20)
      })
    })
    await setParagraphs(editor, ['1. 中国的首都是？ A. 上海 B. 北京', '答案：B'])
    const before = await docText(editor)
    const composer = editor.locator('.ai-input-box textarea')
    await composer.fill('Extract answers from the whole document')
    await composer.press('Enter')
    const card = editor.locator('.ai-content-process')
    await expect(card).toHaveAttribute('data-status', 'review', { timeout: 30_000 })
    await expect(card).toContainText('Beijing')
    await expect(card).toContainText('Extract answers')
    const after = await docText(editor)
    expect(after).toBe(before)
    const requests = await launched.app.evaluate(() => {
      const g = globalThis as unknown as {
        __contentAiRequests: Array<{ system: string; messages: Array<{ text: string }>; tools: unknown[] }>
      }
      return g.__contentAiRequests
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.tools).toEqual([])
    expect(requests[0]!.system).toContain('identify the answer')
    expect(requests[0]!.messages).toHaveLength(1)
    await expect(editor.locator('.ai-chat .ai-msg-user')).toHaveCount(0)
    await card.locator('.ai-queue-discard').click()
    await expect(card).toHaveCount(0)
  } finally {
    await closeAndSaveVideo(launched, 'docs-content-extract')
  }
})

test('Docs content processing respects the selected range when removing answers', async () => {
  test.setTimeout(120_000)
  const { launched, editor } = await launchForContent()
  try {
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __contentAiRequests: unknown[] }
      g.__contentAiRequests = []
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        g.__contentAiRequests.push(request)
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
          }
        }
        setTimeout(() => {
          send({ type: 'delta', text: '{}' })
          send({ type: 'done' })
        }, 20)
      })
    })
    await setParagraphs(editor, ['1. 题目一', '答案：A', '2. 题目二', '答案：B'])
    await editor.evaluate(() => {
      const w = window as unknown as {
        __aidocs?: {
          editor?: {
            state: { doc: { forEach: (fn: (node: { nodeSize: number }, offset: number, index: number) => void) => void } }
            commands: { setTextSelection: (value: { from: number; to: number }) => void }
          }
        }
      }
      const ed = w.__aidocs?.editor
      if (!ed) return
      let from = 0
      let to = 0
      ed.state.doc.forEach((node, offset, index) => {
        if (index === 0) from = offset + 1
        if (index === 1) to = offset + node.nodeSize - 1
      })
      ed.commands.setTextSelection({ from, to })
    })
    const composer = editor.locator('.ai-input-box textarea')
    await composer.fill('Remove answers from the selected content')
    await composer.press('Enter')
    const card = editor.locator('.ai-content-process')
    await expect(card).toHaveAttribute('data-status', 'review')
    await expect(card).toContainText('答案：A')
    await expect(card).not.toContainText('答案：B')
    const calls = await launched.app.evaluate(() => (globalThis as unknown as { __contentAiRequests: unknown[] }).__contentAiRequests.length)
    expect(calls).toBe(0)
    await card.locator('.ai-queue-send').click()
    await expect(card).toHaveAttribute('data-status', 'applied')
    const text = await docText(editor)
    expect(text).not.toContain('答案：A')
    expect(text).toContain('答案：B')
    expect(text).toContain('1. 题目一')
    expect(text).toContain('2. 题目二')
  } finally {
    await closeAndSaveVideo(launched, 'docs-content-selection')
  }
})