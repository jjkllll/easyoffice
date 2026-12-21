import { test, expect } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo } from './helpers'

test.describe('file transfer (LAN)', () => {
  test('panel opens, phone page can upload, desktop files can be downloaded', async () => {
    const launched = await launchShell({ onboardingSeen: true, lang: 'zh-CN' })
    const { page } = launched
    const work = mkdtempSync(join(tmpdir(), 'eo-transfer-e2e-'))
    const uploadName = 'phone-note-' + Date.now() + '.txt'
    let receivedPath = ''
    try {
      await page.locator('.nav-item', { hasText: '文件传输' }).click()
      await expect(page.locator('.file-transfer-title')).toHaveText('文件传输')
      await expect(page.locator('.file-transfer-connect')).toBeVisible()

      const urlCode = page.locator('.file-transfer-urls code').first()
      // a machine with no non-loopback IPv4 cannot hand a URL to a phone
      if ((await urlCode.count()) === 0) return
      const url = (await urlCode.textContent())!.trim()
      expect(url).toMatch(/^http:\/\/.+:\d+\/t\/[0-9a-f]+$/)

      // phone opens the served page
      const pageRes = await fetch(url)
      expect(pageRes.status).toBe(200)
      expect(await pageRes.text()).toContain('选择文件发送')

      // phone uploads a file -> appears on the desktop panel and on disk
      const uploaded = await fetch(url + '/upload?name=' + encodeURIComponent(uploadName), {
        method: 'POST',
        body: 'hello from phone',
      })
      expect(uploaded.status).toBe(200)
      await expect(
        page
          .locator('.file-transfer-section', { hasText: '手机传来的文件' })
          .locator('.file-transfer-name'),
      ).toHaveText(uploadName)

      const state = await page.evaluate(() => window.aiOffice.getFileTransferState())
      expect(state.running).toBe(true)
      expect(state.received[0]!.name).toBe(uploadName)
      expect(state.receiveDir).toBeTruthy()
      receivedPath = state.received[0]!.savedPath
      expect(readFileSync(receivedPath, 'utf8')).toBe('hello from phone')

      // desktop adds a file -> phone state lists it and the download streams it
      const source = join(work, 'from-desktop.txt')
      writeFileSync(source, 'desktop content')
      await page.evaluate((path) => window.aiOffice.addFileTransferPaths([path]), source)
      const phoneState = (await (await fetch(url + '/state')).json()) as {
        files: Array<{ name: string; url: string }>
      }
      const shared = phoneState.files.find((file) => file.name === 'from-desktop.txt')
      expect(shared).toBeTruthy()
      const origin = new URL(url).origin
      const downloaded = await fetch(origin + shared!.url)
      expect(await downloaded.text()).toBe('desktop content')
      await expect(
        page
          .locator('.file-transfer-section', { hasText: '发送到手机' })
          .locator('.file-transfer-meta'),
      ).toContainText('手机已下载')

      // leaving the panel stops the local server
      await page.locator('.nav-item', { hasText: '最近' }).click()
      await expect(page.locator('.file-transfer-page')).toHaveCount(0)
      await expect
        .poll(
          async () => (await page.evaluate(() => window.aiOffice.getFileTransferState())).running,
        )
        .toBe(false)
      await expect.poll(async () => (await fetch(url).catch(() => null))?.status ?? 0).not.toBe(200)
      // receive dir was created and the upload is still there
      expect(existsSync(receivedPath)).toBe(true)
    } finally {
      await closeAndSaveVideo(launched, 'file-transfer')
      if (receivedPath) rmSync(receivedPath, { force: true })
      rmSync(work, { recursive: true, force: true })
    }
  })
})
