import { test, expect } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const STYLE_JSON = JSON.stringify({
  colors: { background: '#FFFFFF', text: '#1F2937', accent1: '#2563EB', surface: '#F3F4F6' },
  fonts: { body: 'Arial', title: 'Arial' },
  text: { title: { sizePt: 36, bold: true, color: 'text' }, body: { sizePt: 18, color: 'text' } },
  boxes: {},
  language: 'Minimal white slides with a blue accent.',
})
const OUTLINE_JSON = JSON.stringify({
  core_hook: 'E2E generated deck',
  pages: [
    {
      title: 'E2E Page One',
      type: 'cover',
      layout: 'cover_minimal',
      brief: 'Minimal cover.',
      image_queries: [],
    },
    {
      title: 'E2E Page Two',
      type: 'content',
      layout: 'one_column',
      brief: 'One content page.',
      image_queries: [],
    },
  ],
})
const PAGE_JSON = JSON.stringify({
  background: '#FFFFFF',
  elements: [
    {
      type: 'text',
      x: 80,
      y: 60,
      w: 1120,
      h: 90,
      paragraphs: [
        { runs: [{ text: 'E2E Page', sizePt: 36, bold: true, color: '#111827', font: 'Arial' }] },
      ],
    },
    {
      type: 'text',
      x: 80,
      y: 200,
      w: 1120,
      h: 240,
      paragraphs: [
        {
          runs: [
            {
              text: 'Generated body text for the end-to-end test.',
              sizePt: 18,
              color: '#374151',
              font: 'Arial',
            },
          ],
        },
      ],
    },
  ],
})

/**
 * Real Electron deck-generation smoke: the main LLM transport and the internal
 * style/outline/page requests are stubbed over ipcMain, while the real
 * generate_deck pipeline (style parse, outline, page spec build, landing) runs.
 */
test('generate_deck builds and lands a two-page deck through the real pipeline', async () => {
  test.setTimeout(240_000)
  const userDataDir = await mkdtemp(join(tmpdir(), 'easyoffice-e2e-gen-'))
  const launched = await launchShell({
    onboardingSeen: true,
    videoDir: 'slides-ai-generate',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
    openFile: resolve(
      __dirname,
      '../packages/pptx-engine/tests/fixtures/01_standard_business.pptx',
    ),
  })
  const { app } = launched
  try {
    await app.evaluate(
      ({ ipcMain }, payload: { style: string; outline: string; page: string }) => {
        let mainCalls = 0
        ipcMain.removeHandler('ai:stream')
        ipcMain.handle('ai:stream', async (event, request) => {
          const send = (chunk: Record<string, unknown>) => {
            if (!event.sender.isDestroyed())
              event.sender.send('ai:stream-chunk', { requestId: request.requestId, ...chunk })
          }
          const system = String(request.system ?? '')
          const isMainAgent = Array.isArray(request.tools) && request.tools.length > 0
          if (isMainAgent) {
            mainCalls += 1
            if (mainCalls === 1) {
              send({
                type: 'tool-call',
                toolCall: {
                  id: 'e2e-gen',
                  name: 'generate_deck',
                  input: {
                    topic: 'Artificial Intelligence',
                    approx_pages: 2,
                    context: 'E2E generated two-page deck.',
                    insert_mode: 'replace',
                  },
                },
              })
            } else {
              const messages = Array.isArray(request.messages) ? request.messages : []
              const last = messages[messages.length - 1] as
                { role?: string; text?: string; results?: Array<{ output?: string }> } | undefined
              const toolResult =
                last?.role === 'tool'
                  ? (last.results ?? []).map((r) => r.output ?? '').join('\n')
                  : typeof last?.text === 'string'
                    ? last.text
                    : ''
              send({ type: 'delta', text: `Deck generation finished.\n${toolResult}` })
            }
            send({ type: 'done' })
            return
          }
          let text = payload.page
          if (system.includes("design the deck's visual style")) text = payload.style
          else if (system.includes('plan the deck page by page')) text = payload.outline
          send({ type: 'delta', text })
          send({ type: 'done' })
        })
      },
      { style: STYLE_JSON, outline: OUTLINE_JSON, page: PAGE_JSON },
    )
    const editorPage = await waitForPageWithUrl(app, '://slides/')
    await editorPage.waitForSelector('.stage-wrap canvas', { timeout: 30_000 })
    await editorPage.evaluate(() => {
      localStorage.setItem('ai-slides-qc', '0')
      localStorage.setItem('ai-slides-page-variant', 'flat')
    })
    const input = editorPage.locator('[data-slides-ai-input="true"]')
    await expect(input).toBeVisible()
    await input.fill('帮我做一份关于人工智能的 2 页 PPT')
    await input.press('Enter')
    await expect(editorPage.locator('.ai-chat')).toContainText(
      'Self-driven generation produced 2/2 pages',
      { timeout: 120_000 },
    )
    await expect(editorPage.locator('.thumb')).toHaveCount(2, { timeout: 30_000 })
  } finally {
    await closeAndSaveVideo(launched, 'slides-ai-generate')
  }
})
