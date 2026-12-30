import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildFeedbackBody,
  appendCrashRecord,
  clearPendingCrashes,
  consumePendingCrashes,
  clearRunMarker,
  detectAbnormalExit,
  formatFeedbackError,
  makeCrashRecord,
  MAX_PENDING_CRASHES,
  readPendingCrashes,
  readRunMarker,
  sanitizeFeedbackInput,
  writeRunMarker,
} from '../src/main/feedback-core'

const dirs: string[] = []
function tempFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'eo-feedback-'))
  dirs.push(dir)
  return join(dir, name)
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const NOW = Date.parse('2026-12-22T00:00:00.000Z')

describe('本地崩溃记录', () => {
  it('按时间和数量上限保留，只读取合法记录', () => {
    const file = tempFile('feedback-crash.json')
    const now = NOW
    writeFileSync(
      file,
      JSON.stringify({
        pending: [
          { at: new Date(now - 40 * 24 * 60 * 60 * 1000).toISOString(), reason: 'crashed' },
          { at: new Date(now - 1000).toISOString(), reason: 'oom', module: 'sheets' },
          { at: 'not-a-date', reason: 'crashed' },
          { at: new Date(now - 2000).toISOString(), reason: '' },
        ],
      }),
    )
    const got = readPendingCrashes(file, now)
    expect(got).toEqual([expect.objectContaining({ reason: 'oom', module: 'sheets' })])
  })

  it('追加超过上限只保留最近的记录，清除后为空', () => {
    const file = tempFile('feedback-crash.json')
    for (let i = 0; i < MAX_PENDING_CRASHES + 5; i++) {
      const record = makeCrashRecord('crashed', 'docs', '0.3.10', NOW + i * 1000)
      appendCrashRecord(file, record, NOW + i * 1000)
    }
    const got = readPendingCrashes(file, NOW + 60_000)
    expect(got).toHaveLength(MAX_PENDING_CRASHES)
    expect(got[0]?.at).toBe(new Date(NOW + 5000).toISOString())
    clearPendingCrashes(file)
    expect(readPendingCrashes(file, NOW)).toEqual([])
  })

  it('崩溃记录只含时间、原因、模块、版本和退出码', () => {
    const record = makeCrashRecord('oom', 'slides', '0.3.10', NOW, -1073741819)
    expect(Object.keys(record).sort()).toEqual(['at', 'exitCode', 'module', 'reason', 'version'])
  })

  it('复核提示期间新增的崩溃记录会被保留', () => {
    const file = tempFile('feedback-crash.json')
    const shown = makeCrashRecord('crashed', 'docs', '0.3.10', NOW)
    const later = makeCrashRecord('oom', 'sheets', '0.3.10', NOW + 1000)
    appendCrashRecord(file, shown, NOW)
    appendCrashRecord(file, later, NOW + 1000)
    consumePendingCrashes(file, [shown], NOW + 2000)
    expect(readPendingCrashes(file, NOW + 2000)).toEqual([later])
    consumePendingCrashes(file, [later], NOW + 3000)
    expect(readPendingCrashes(file, NOW + 3000)).toEqual([])
  })
})

describe('异常退出标记', () => {
  it('未清理的运行标记视为上次异常退出，清理后不再提示', () => {
    const file = tempFile('feedback-run.json')
    const empty = detectAbnormalExit(file, '0.3.10', NOW)
    expect(empty).toBeNull()
    writeRunMarker(file, '0.3.9', NOW - 60000, 4242)
    expect(readRunMarker(file)).toMatchObject({ pid: 4242, version: '0.3.9' })
    const crash = detectAbnormalExit(file, '0.3.10', NOW)
    expect(crash).toMatchObject({
      reason: 'abnormal-exit',
      module: 'app',
      version: '0.3.9',
    })
    clearRunMarker(file)
    expect(detectAbnormalExit(file, '0.3.10', NOW)).toBeNull()
  })
})

describe('提报体清洗与构造', () => {
  it('只保留约定字段，限制长度，崩溃提报需要崩溃记录', () => {
    const crashes = Array.from({ length: 8 }, (_, i) => ({
      at: new Date(NOW + i).toISOString(),
      reason: 'crashed',
      module: 'docs',
      title: 'secret-file-name.docx',
    }))
    const input = sanitizeFeedbackInput({
      source: 'crash_review',
      kind: 'suggestion',
      message: '  hello  ',
      contact: ' a@b.c ',
      module: 'docs',
      extra: 'should drop',
      crashes,
    })
    expect(input).not.toBeNull()
    expect(input?.kind).toBe('suggestion')
    expect(input?.message).toBe('hello')
    expect(input?.contact).toBe('a@b.c')
    expect(input?.crashes).toHaveLength(5)
    expect(input?.crashes?.[4]).not.toHaveProperty('title')
    expect(input).not.toHaveProperty('extra')
    // no crashes -> treated as manual, so the server never sees crash_review without data
    const downgraded = sanitizeFeedbackInput({ source: 'crash_review', message: 'x' })
    expect(downgraded?.source).toBe('manual')
    expect(sanitizeFeedbackInput({ source: 'other', message: 'x' })).toBeNull()
  })

  it('构造的请求体与服务器严格字段一致，不含文档信息', () => {
    const input = sanitizeFeedbackInput({
      source: 'manual',
      kind: 'bug',
      message: '保存失败',
      module: 'sheets',
    })
    expect(input).not.toBeNull()
    const body = buildFeedbackBody(input!, {
      appVersion: '0.3.10',
      platform: 'win32',
      arch: 'x64',
      osVersion: '10.0.22631',
      uiLanguage: 'zh',
    })
    expect(body).toEqual({
      source: 'manual',
      kind: 'bug',
      message: '保存失败',
      module: 'sheets',
      appVersion: '0.3.10',
      platform: 'win32',
      arch: 'x64',
      osVersion: '10.0.22631',
      uiLanguage: 'zh',
    })
    expect(JSON.stringify(body)).not.toMatch(/title|path|content/)
  })

  it('解析服务器错误信息', () => {
    expect(
      formatFeedbackError(400, { error: { code: 'invalid_request', message: '请填写问题描述' } }),
    ).toBe('请填写问题描述')
    expect(formatFeedbackError(500, null)).toBe('HTTP 500')
  })
})
