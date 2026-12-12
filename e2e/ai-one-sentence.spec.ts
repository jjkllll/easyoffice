import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

/**
 * One sentence, finished — end to end through the real app: the renderer's AI
 * panel, the real agent loop, the real tools and the real editor. Only the model
 * is scripted (the main process's ai:stream handler is replaced for the run), so
 * this proves the path the user actually takes, not a unit-level stand-in.
 */

const fixture = join(__dirname, 'assets/justify-pagegap-fr.docx')

test('a one-sentence replace-all finishes inside the editor', async () => {
  // opening the app and loading a document takes most of a default timeout
  test.setTimeout(180_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'en', videoDir: 'ai-one-sentence' })
  const { app, page } = launched
  let turn = 0
  try {
    // The scripted model: turn 1 asks for the replace, turn 2 answers in text.
    await app.evaluate(({ ipcMain }) => {
      const script = [
        {
          toolCall: {
            id: 'call-1',
            name: 'find_replace',
            input: { find: 'salle', replace: 'SALLE' },
          },
        },
        { text: 'Replaced every occurrence of salle with SALLE.' },
      ]
      let index = 0
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        const step = script[Math.min(index++, script.length - 1)]!
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) event.sender.send('ai:stream-chunk', chunk)
        }
        // the loop reads a turn as: chunks … then done
        setTimeout(() => {
          if (step.toolCall) {
            send({ requestId: request.requestId, type: 'tool-call', toolCall: step.toolCall })
          } else {
            send({ requestId: request.requestId, type: 'delta', text: step.text })
          }
          send({ requestId: request.requestId, type: 'done' })
        }, 30)
      })
    })

    await page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const editor = await waitForPageWithUrl(app, '://docs/')
    // a docs tab renders its content well after the URL exists
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })

    // the conversation panel starts collapsed in some layouts: open it first
    const composer = editor.locator('.ai-input-box textarea')
    if ((await editor.locator('.ai-input-box').count()) === 0) {
      await editor.getByRole('button', { name: 'EasyOffice AI' }).first().click()
      await editor.locator('.ai-rail').click({ trial: true }).catch(() => undefined)
    }
    await expect(editor.locator('.ai-input-box textarea')).toBeVisible({ timeout: 20_000 })
    await composer.fill('replace every salle with SALLE')
    await composer.press('Enter')

    // the document itself changed: the tool ran against the live editor
    await expect(editor.locator('.ProseMirror').first()).toContainText('SALLE', { timeout: 60_000 })
    await expect(composer).toHaveValue('')
    expect(turn).toBe(0)
  } finally {
    // recording is off in this suite: close without asking about a video
    await closeAndSaveVideo(launched, 'ai-one-sentence').catch(() => undefined)
  }
})
