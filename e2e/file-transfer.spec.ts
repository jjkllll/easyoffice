import { test, expect } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo } from './helpers'

test.describe('file transfer (trusted LAN sharing)', () => {
  test('shared files are visible without tokens, phone can upload, panel shows state', async () => {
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
      if ((await urlCode.count()) === 0) return
      const url = (await urlCode.textContent())!.trim()
      expect(url).toMatch(/^http:\/\/.+:\d+\/$/)

      // phone / LAN visitor opens the page without any token
      const pageRes = await fetch(url)
      expect(pageRes.status).toBe(200)
      expect(await pageRes.text()).toContain('选择文件发送')

      // phone uploads -> desktop panel and disk both show it
      const uploaded = await fetch(url + 'api/upload?name=' + encodeURIComponent(uploadName), {
        method: 'POST',
        body: 'hello from phone',
      })
      expect(uploaded.status).toBe(200)
      await expect(
        page
          .locator('.file-transfer-section', { hasText: '接收文件' })
          .locator('.file-transfer-name'),
      ).toHaveText(uploadName)
      const state = await page.evaluate(() => window.aiOffice.getFileTransferState())
      expect(state.running).toBe(true)
      expect(state.received[0]!.name).toBe(uploadName)
      receivedPath = state.received[0]!.savedPath
      expect(readFileSync(receivedPath, 'utf8')).toBe('hello from phone')

      // desktop shares a file to the LAN -> listed and downloadable without auth
      const source = join(work, 'from-desktop.txt')
      writeFileSync(source, 'desktop content')
      await page.evaluate(
        (path) => window.aiOffice.addFileTransferPaths([path], { kind: 'lan' }),
        source,
      )
      const shares = (await (await fetch(url + 'api/shares')).json()) as {
        files: Array<{ id: string; name: string; url: string; scope: string }>
      }
      const shared = shares.files.find((file) => file.name === 'from-desktop.txt')
      expect(shared).toBeTruthy()
      expect(shared!.scope).toBe('lan')
      const downloaded = await fetch(url + shared!.url.replace(/^\//, ''))
      expect(await downloaded.text()).toBe('desktop content')
      await expect(
        page
          .locator('.file-transfer-section', { hasText: '共享本机文件' })
          .locator('.file-transfer-meta'),
      ).toContainText('已被下载 1 次')

      // leaving the panel keeps the LAN node alive: shares stay visible
      await page.locator('.nav-item', { hasText: '最近' }).click()
      await expect(page.locator('.file-transfer-page')).toHaveCount(0)
      expect((await page.evaluate(() => window.aiOffice.getFileTransferState())).running).toBe(true)
      await expect.poll(async () => (await fetch(url).catch(() => null))?.status ?? 0).toBe(200)
      expect(existsSync(receivedPath)).toBe(true)
    } finally {
      await closeAndSaveVideo(launched, 'file-transfer')
      if (receivedPath) rmSync(receivedPath, { force: true })
      rmSync(work, { recursive: true, force: true })
    }
  })

  test('two desktop nodes discover each other and one downloads the other share', async () => {
    const a = await launchShell({ onboardingSeen: true, lang: 'zh-CN' })
    const b = await launchShell({ onboardingSeen: true, lang: 'zh-CN' })
    const work = mkdtempSync(join(tmpdir(), 'eo-nearby-e2e-'))
    const shareName = 'nearby-share-' + Date.now() + '.txt'
    const source = join(work, shareName)
    writeFileSync(source, 'content from node A')
    let downloadedPath = ''
    try {
      await a.page.locator('.nav-item', { hasText: '文件传输' }).click()
      await b.page.locator('.nav-item', { hasText: '文件传输' }).click()
      await expect(a.page.locator('.file-transfer-connect')).toBeVisible()
      await expect(b.page.locator('.file-transfer-connect')).toBeVisible()

      await a.page.evaluate(
        (path) => window.aiOffice.addFileTransferPaths([path], { kind: 'lan' }),
        source,
      )

      // b discovers a's UDP announcement and shows the shared file
      const peerRow = b.page.locator('.file-transfer-peer').filter({ hasText: shareName })
      await expect(peerRow).toBeVisible({ timeout: 20_000 })
      await peerRow.getByRole('button', { name: '下载' }).click()

      await expect(
        b.page
          .locator('.file-transfer-section', { hasText: '接收文件' })
          .locator('.file-transfer-name'),
      ).toHaveText(shareName, { timeout: 15_000 })
      const stateB = await b.page.evaluate(() => window.aiOffice.getFileTransferState())
      downloadedPath = stateB.received[0]!.savedPath
      expect(readFileSync(downloadedPath, 'utf8')).toBe('content from node A')
    } finally {
      await closeAndSaveVideo(a, 'file-transfer-a')
      await closeAndSaveVideo(b, 'file-transfer-b')
      if (downloadedPath) rmSync(downloadedPath, { force: true })
      rmSync(work, { recursive: true, force: true })
    }
  })

  test('LAN and workgroup management page opens with both tabs', async () => {
    const launched = await launchShell({ onboardingSeen: true, lang: 'zh-CN' })
    const { page } = launched
    try {
      await page.locator('.nav-item', { hasText: '局域网与组' }).click()
      await expect(
        page.locator('.file-transfer-title', { hasText: '局域网与组管理' }),
      ).toBeVisible()
      await expect(page.locator('.lan-group-tab.active')).toHaveText('局域网管理')
      await expect(
        page.locator('.file-transfer-section', { hasText: '本机共享文件' }),
      ).toBeVisible()
      await expect(page.locator('.file-transfer-section', { hasText: '附近设备' })).toBeVisible()

      await page.locator('.lan-group-tab', { hasText: '联系人与工作组' }).click()
      await expect(page.locator('.lan-group-tab.active')).toHaveText('联系人与工作组')
      // fresh test profile has no official login
      await expect(page.locator('.file-transfer-warning')).toContainText('登录官网账号')
      // contacts list area and groups area both render
      await expect(page.locator('.lan-contacts-col')).toBeVisible()
      await expect(page.locator('.lan-groups-col')).toBeVisible()
    } finally {
      await closeAndSaveVideo(launched, 'lan-group-manager')
    }
  })
})
