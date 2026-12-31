import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, 'assets/justify-pagegap-fr.docx')
const headingFixture = resolve(
  __dirname,
  '../apps/docs/tests/pagination-corpus/docx/04-headings-keepnext.docx',
)

async function docJson(page: Page): Promise<string> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __aidocs?: { editor?: { state: { doc: { toJSON(): unknown } } } }
    }
    return JSON.stringify(w.__aidocs?.editor?.state.doc.toJSON() ?? '')
  })
}

async function expectSilentDocChange(page: Page, before: string): Promise<void> {
  await expect.poll(() => docJson(page), { timeout: 30_000 }).not.toBe(before)
  await expect(page.locator('.ai-chat .ai-msg-assistant')).toHaveCount(0)
}

async function launchWithDecision(shadow: boolean, fixturePath = fixture, decision = true) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-docs-decision-'))
  const settings = defaultAiSettings()
  settings.provider = 'custom'
  settings.providers.custom = {
    apiKey: 'stub',
    model: 'stub-model',
    baseUrl: 'http://127.0.0.1:9/v1',
  }
  if (decision) {
    settings.localLlm = {
      priority: 'cloud-first',
      decision: {
        enabled: true,
        shadow,
        modelId: 'kev-4b-q4km',
        route: 'tool-turns',
        fallbackToMain: true,
        context: 8192,
        maxTokens: 1024,
        temperature: 0.2,
        jsonMode: true,
      },
    }
  }
  writeFileSync(
    join(userDataDir, 'ai-settings.json'),
    JSON.stringify(resolveCustomEndpoints(settings)),
  )
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'docs-ai-decision',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixturePath)
  const editor = await waitForPageWithUrl(launched.app, '://docs/')
  await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
  const composer = editor.locator('.ai-input-box textarea')
  if ((await composer.count()) === 0 || !(await composer.isVisible())) {
    await editor.getByRole('button', { name: 'EasyOffice AI' }).first().click()
  }
  await expect(composer).toBeVisible({ timeout: 30_000 })
  return { launched, editor, composer }
}

async function stubDecision(
  app: Awaited<ReturnType<typeof launchShell>>['app'],
  opts: { shadow?: boolean; firstFallback?: boolean; routerReply?: string },
) {
  await app.evaluate(({ ipcMain }, opts: { shadow?: boolean; firstFallback?: boolean }) => {
    const g = globalThis as unknown as { __routeCalls?: unknown[]; __aiCalls?: number }
    g.__routeCalls = []
    g.__aiCalls = 0
    ipcMain.removeHandler('local-models:decision-ready')
    ipcMain.handle('local-models:decision-ready', () => true)
    ipcMain.removeHandler('local-models:route')
    ipcMain.handle('local-models:route', (_event, raw: unknown) => {
      const input = raw as { app?: string; intent?: string; shadow?: boolean; context?: unknown }
      g.__routeCalls!.push(input)
      const calls = g.__routeCalls!.length
      const id = input.intent?.includes('salle') ? 'docs.find-replace' : 'docs.set-size'
      if (!opts.shadow && opts.firstFallback && calls === 1) {
        return {
          outcome: 'fallback',
          reason: 'try main',
          skill: null,
          confidence: 0,
          alternatives: [],
          latencyMs: 0,
        }
      }
      return {
        outcome: 'skill',
        reason: 'ok',
        skill: { id, label: id },
        confidence: 0.95,
        alternatives: [],
        latencyMs: 1,
      }
    })
    ipcMain.removeHandler('ai:stream')
    ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
      const g2 = globalThis as unknown as { __aiCalls: number; __decideMode?: boolean }
      g2.__aiCalls += 1
      const send = (chunk: Record<string, unknown>) => {
        if (!event.sender.isDestroyed())
          event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
      }
      const call = g2.__aiCalls
      setTimeout(() => {
        if (opts.routerReply && call === 1) {
          send({ type: 'delta', text: opts.routerReply })
        } else if (g2.__decideMode && call === 1) {
          send({
            type: 'tool-call',
            toolCall: {
              id: 'decide-1',
              name: 'decide',
              input: { intent: '把 salle 改成 SALLE' },
            },
          })
        } else {
          send({ type: 'delta', text: g2.__decideMode ? 'Done.' : 'LLM_OK' })
        }
        send({ type: 'done' })
      }, 20)
    })
  }, opts)
}

test('Docs pre-route executes a simple deterministic command without the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, {})
    await composer.fill('把正文改成小三号字')
    const before = await docJson(editor)
    await composer.press('Enter')
    await expectSilentDocChange(editor, before)
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'docs-ai-preroute')
  }
})

test('Docs pre-route shadow mode records the route and leaves the request to the main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(true)
  try {
    await stubDecision(launched.app, { shadow: true })
    await composer.fill('把正文改成小三号字')
    await composer.press('Enter')
    await expect(editor.locator('.ai-chat')).toContainText('LLM_OK', { timeout: 30_000 })
    await expect(editor.locator('.ai-chat')).not.toContainText('已执行')
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as {
        __aiCalls: number
        __routeCalls: Array<{ shadow?: boolean }>
      }
      return { ai: g.__aiCalls, shadow: g.__routeCalls.map((r) => r.shadow) }
    })
    expect(result.ai).toBeGreaterThan(0)
    expect(result.shadow).toEqual([true])
  } finally {
    await closeAndSaveVideo(launched, 'docs-ai-shadow')
  }
})

test('the main LLM calls decide through the local decision model and the document changes', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, { firstFallback: true })
    await launched.app.evaluate(() => {
      ;(globalThis as unknown as { __decideMode?: boolean }).__decideMode = true
    })
    await composer.fill('replace every salle with SALLE')
    await composer.press('Enter')
    await expect(editor.locator('.ProseMirror').first()).toContainText('SALLE', { timeout: 30_000 })
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(2)
    expect(result.routes.length).toBe(2)
  } finally {
    await closeAndSaveVideo(launched, 'docs-ai-decide')
  }
})

test('Docs zero-model quick command enlarges a title without decision or main LLM', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(false, headingFixture)
  try {
    await stubDecision(launched.app, {})
    await composer.fill('放大标题')
    const before = await docJson(editor)
    await composer.press('Enter')
    await expectSilentDocChange(editor, before)
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(0)
    expect(result.routes.length).toBe(0)
  } finally {
    await closeAndSaveVideo(launched, 'docs-quick-title')
  }
})

test('Docs one-shot LLM route takes over a simple command after the local route fails', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(false)
  try {
    await stubDecision(launched.app, {
      firstFallback: true,
      routerReply: '{"skill":"docs.text.format"}',
    })
    await composer.fill('把正文改成红色')
    const before = await docJson(editor)
    await composer.press('Enter')
    await expectSilentDocChange(editor, before)
    const result = await launched.app.evaluate(() => {
      const g = globalThis as unknown as { __aiCalls: number; __routeCalls: unknown[] }
      return { ai: g.__aiCalls, routes: g.__routeCalls }
    })
    expect(result.ai).toBe(1)
    expect(result.routes.length).toBe(1)
  } finally {
    await closeAndSaveVideo(launched, 'docs-quick-llm-route')
  }
})

test('Docs recalls compact task memory semantically through the local embedding bridge', async () => {
  test.setTimeout(120_000)
  const { launched, editor, composer } = await launchWithDecision(false, fixture, false)
  try {
    await editor.evaluate((path) => {
      localStorage.setItem(
        'easyoffice.docs.taskMemory.v1:' + path,
        JSON.stringify([
          {
            goal: '统计华东销售',
            status: 'completed',
            lastReply: '华东销售额 12345',
            actions: ['query_sql'],
            failedActions: 0,
            turns: 2,
            updatedAt: 1000,
          },
        ]),
      )
    }, fixture)
    await launched.app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as {
        __capturedAi?: { messages?: Array<{ role?: string; text?: string }> }
        __embedCalls?: Array<{ kind?: string; texts?: string[] }>
      }
      g.__embedCalls = []
      ipcMain.removeHandler('kb:embed-memory')
      ipcMain.handle('kb:embed-memory', (_event, raw: unknown) => {
        const input = raw as { texts?: unknown; kind?: unknown }
        g.__embedCalls!.push({
          kind: typeof input.kind === 'string' ? input.kind : '',
          texts: Array.isArray(input.texts)
            ? input.texts.filter((text): text is string => typeof text === 'string')
            : [],
        })
        return (Array.isArray(input.texts) ? input.texts : []).map(() => [1, 0])
      })
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string; messages?: unknown[] }) => {
        g.__capturedAi = request
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed())
            event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
        }
        setTimeout(() => {
          send({ type: 'delta', text: 'MEMORY_OK' })
          send({ type: 'done' })
        }, 20)
      })
    })
    await composer.fill('上次那个结果是什么')
    await composer.press('Enter')
    await expect(editor.locator('.ai-chat')).toContainText('MEMORY_OK', { timeout: 30_000 })
    const captured = await launched.app.evaluate(() => {
      const g = globalThis as unknown as {
        __capturedAi?: { messages?: Array<{ role?: string; text?: string }> }
        __embedCalls?: Array<{ kind?: string; texts?: string[] }>
      }
      return {
        user: g.__capturedAi?.messages?.filter((message) => message.role === 'user').at(-1)?.text ?? '',
        calls: g.__embedCalls ?? [],
      }
    })
    expect(captured.user).toContain('<task-memory>')
    expect(captured.user).toContain('统计华东销售')
    expect(captured.user).toContain('华东销售额 12345')
    expect(captured.calls.map((call) => call.kind)).toEqual(['query', 'doc'])
    expect(captured.calls[0]?.texts?.[0]).toContain('上次那个结果')
  } finally {
    await closeAndSaveVideo(launched, 'docs-ai-memory')
  }
})
