import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeAndSaveVideo, launchShell, screenshotPath } from './helpers'

/**
 * The voice pane must let a user pick an already installed local model right
 * there (previously it only linked to the Local models page). A dummy model
 * folder is enough: the catalog judges installed-ness by the file names.
 */
test('an installed model can be picked from the voice settings pane', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'easyoffice-voice-pick-'))
  const modelDir = join(userDataDir, 'voice-models', 'zipformer-stream-zh-14m')
  mkdirSync(modelDir, { recursive: true })
  for (const name of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx']) {
    writeFileSync(join(modelDir, name), 'not a real model')
  }
  writeFileSync(join(modelDir, 'tokens.txt'), '<blk> 0\n')
  writeFileSync(
    join(userDataDir, 'ai-settings.json'),
    JSON.stringify({
      provider: 'openai',
      providers: {},
      voice: { enabled: true, engine: 'local', local: { runtime: 'builtin' } },
    }),
  )

  const launched = await launchShell({
    userDataDir,
    onboardingSeen: true,
    lang: 'zh',
    settings: { starPrompt: { resolved: true } },
    videoDir: 'voice-pick',
  })
  const { page } = launched
  try {
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()

    // no model chosen yet: the local test cannot run
    await expect(page.getByRole('button', { name: '测试' })).toBeDisabled()

    await page.getByRole('button', { name: '当前模型' }).click()
    await page.getByRole('option', { name: 'Zipformer streaming zh 14M' }).click()
    await expect(page.getByRole('button', { name: '当前模型' })).toContainText(
      'Zipformer streaming zh 14M',
    )
    await expect(page.getByRole('button', { name: '测试' })).toBeEnabled()

    // live-only switches follow the output mode and the picked streaming model
    const continuous = page.getByRole('switch', { name: '持续监听' })
    await expect(continuous).toBeDisabled()
    await page.getByRole('button', { name: '输出方式' }).click()
    await page.getByRole('option', { name: '实时（流式）' }).click()
    await expect(continuous).toBeEnabled()
    await continuous.click()
    await expect(page.getByRole('spinbutton', { name: '空闲休眠（分钟）' })).toBeVisible()
    await page.screenshot({ path: screenshotPath('voice-model-picked') })

    // whole-take output disables the sentence switches again
    await page.getByRole('button', { name: '输出方式' }).click()
    await page.getByRole('option', { name: '整段转写' }).click()
    await expect(page.getByRole('switch', { name: '断句后自动发送' })).toBeDisabled()

    // the pick is saved immediately: reopening shows it again
    await page.locator('.set-close').click()
    await page.getByRole('button', { name: /设置/ }).click()
    await page.locator('.set-nav-item').filter({ hasText: '语音输入' }).click()
    await expect(page.getByRole('button', { name: '当前模型' })).toContainText(
      'Zipformer streaming zh 14M',
    )
  } finally {
    await closeAndSaveVideo(launched)
  }
})
