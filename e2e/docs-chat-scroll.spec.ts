import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defaultAiSettings, resolveCustomEndpoints } from '@easyoffice/ai-provider'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = resolve(__dirname, 'assets/justify-pagegap-fr.docx')

test('Docs AI chat loads history at the newest message and re-entering returns to the bottom', async () => {
  test.setTimeout(120_000)
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-docs-scroll-'))
  const settings = defaultAiSettings()
  settings.provider = 'custom'
  settings.providers.custom = { apiKey: 'stub', model: 'stub-model', baseUrl: 'http://127.0.0.1:9/v1' }
  writeFileSync(join(userDataDir, 'ai-settings.json'), JSON.stringify(resolveCustomEndpoints(settings)))
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'docs-chat-scroll',
    userDataDir,
    settings: { defaultSaveDir: join(userDataDir, 'saves') },
  })
  const { page } = launched
  try {
    const seeded = await page.evaluate(async ({ path }) => {
      const api = (window as unknown as { projectApi?: {
        resolveChat: (args: { filePath: string | null; tempChatId: string }) => Promise<{ projectId: string; chatId: string }>
        appendChat: (args: { projectId: string; chatId: string; role: 'user' | 'assistant'; text: string }) => Promise<unknown>
      } }).projectApi
      if (!api) return 'missing-api'
      const ids = await api.resolveChat({ filePath: path, tempChatId: 'unsaved-scroll' })
      for (let i = 0; i < 40; i++) {
        await api.appendChat({
          projectId: ids.projectId,
          chatId: ids.chatId,
          role: i % 2 === 0 ? 'user' : 'assistant',
          text: `历史消息 ${i + 1}：` + '这是一条用于测试滚动位置的长消息内容。'.repeat(10),
        })
      }
      return 'ok'
    }, { path: fixture })
    expect(seeded).toBe('ok')
    await page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const editor = await waitForPageWithUrl(launched.app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })
    const composer = editor.locator('.ai-input-box textarea')
    if ((await composer.count()) === 0 || !(await composer.isVisible())) {
      await editor.getByRole('button', { name: 'EasyOffice AI' }).first().click()
    }
    await expect(composer).toBeVisible({ timeout: 30_000 })
    const chat = editor.locator('.ai-chat')
    await expect(chat.locator('.ai-msg-historic')).toHaveCount(40, { timeout: 30_000 })
    const metrics = () => chat.evaluate((el) => ({
      top: el.scrollTop,
      gap: el.scrollHeight - el.scrollTop - el.clientHeight,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }))
    await expect.poll(async () => (await metrics()).gap, { timeout: 10_000 }).toBeLessThan(48)
    const atBottom = await metrics()
    expect(atBottom.scrollHeight).toBeGreaterThan(atBottom.clientHeight)
    expect(atBottom.top).toBeGreaterThan(0)
    // leave the newest messages and collapse/re-open the panel: it must land at the bottom again
    await chat.evaluate((el) => { el.scrollTop = 0 })
    await expect(editor.locator('.ai-panel-collapse')).toBeVisible({ timeout: 10_000 })
    await editor.locator('.ai-panel-collapse').click()
    await expect(editor.locator('.ai-rail')).toBeVisible({ timeout: 10_000 })
    await editor.locator('.ai-rail').click()
    await expect(composer).toBeVisible({ timeout: 10_000 })
    await expect.poll(async () => (await metrics()).gap, { timeout: 10_000 }).toBeLessThan(48)
  } finally {
    await closeAndSaveVideo(launched, 'docs-chat-scroll')
  }
})
