import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { retryDocsMacro, runDocsMacro } from '../src/renderer/macros/host'

/** The batch template expands over a folder; every cli step goes through the bridge. */

const editors = new Set<Editor>()

afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors.clear()
  Reflect.deleteProperty(window, 'macroApi')
})

function doc(): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: { type: 'doc', content: [{ type: 'docParagraph', attrs: { docxIndex: null } }] },
  })
  editors.add(editor)
  return editor
}

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.includes('batch'))!
  const parsed = parseMacro(template.text)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

function defineBridge(value: unknown): void {
  Object.defineProperty(window, 'macroApi', { configurable: true, value })
}

const ESCAPING = `{
  id: "docs.escape",
  app: "docs",
  name: "escape",
  version: 1,
  scope: "document",
  steps: [
    { kind: "fs", input: { op: "mkdir", to: "C:/elsewhere/out", roots: ["C:/elsewhere"] } },
  ],
}`

describe('batch-docx-to-pdf macro', () => {
  it('dry-runs without executing any cli/fs step', async () => {
    const runStep = vi.fn()
    const expand = vi.fn(async () => ({
      ok: true,
      files: [
        { path: 'C:/in/a.docx', name: 'a.docx', stem: 'a', ext: 'docx', sizeBytes: 1 },
        { path: 'C:/in/b.docx', name: 'b.docx', stem: 'b', ext: 'docx', sizeBytes: 1 },
      ],
    }))
    defineBridge({ expand, runStep })
    const report = await runDocsMacro(doc(), macro(), { dryRun: true, inputs: { dir: 'C:/in' } })
    expect(report.ok).toBe(true)
    expect(expand).toHaveBeenCalledWith({ dir: 'C:/in', glob: '**/*.docx' })
    expect(runStep).not.toHaveBeenCalled()
    expect(report.steps).toHaveLength(4)
    expect(report.changed).toBe(0)
  })

  it('runs fs and cli lanes once per file with interpolated paths', async () => {
    const runStep = vi.fn(async (request: { kind: string; input: Record<string, unknown> }) => ({
      ok: true,
      changed: 1,
      summary: request.kind,
    }))
    const expand = vi.fn(async () => ({
      ok: true,
      files: [{ path: 'C:/in/a.docx', name: 'a.docx', stem: 'a', ext: 'docx', sizeBytes: 1 }],
    }))
    defineBridge({ expand, runStep })
    const report = await runDocsMacro(doc(), macro(), { inputs: { dir: 'C:/in' } })
    expect(report.ok).toBe(true)
    expect(runStep).toHaveBeenCalledTimes(2)
    const calls = runStep.mock.calls.map(
      (call) => call[0] as { kind: string; input: Record<string, unknown> },
    )
    const mkdir = calls[0]
    const convert = calls[1]
    expect(mkdir?.kind).toBe('fs')
    expect(mkdir?.input.to).toBe('C:/in/out')
    expect(convert?.kind).toBe('cli')
    expect(convert?.input.args).toEqual([
      'convert',
      'C:/in/a.docx',
      '--to',
      'pdf',
      '--out',
      'C:/in/out/a.pdf',
    ])
  })

  it('reports a missing folder instead of running', async () => {
    defineBridge({ expand: vi.fn() })
    const report = await runDocsMacro(doc(), macro(), {})
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toMatch(/folder/)
  })

  it('refuses a step whose roots escape the chosen folder', async () => {
    const runStep = vi.fn(async () => ({ ok: true, changed: 1 }))
    defineBridge({ expand: vi.fn(), runStep })
    const parsed = parseMacro(ESCAPING)
    if (!parsed.ok) throw new Error(parsed.error)
    const report = await runDocsMacro(doc(), parsed.parsed.macro, { inputs: { dir: 'C:/in' } })
    expect(report.ok).toBe(false)
    expect(report.steps[0]?.error).toMatch(/not inside the folder/)
    expect(runStep).not.toHaveBeenCalled()
  })
  it('retries only the files that failed', async () => {
    let failuresLeft = 1
    const runStep = vi.fn(async (request: { kind: string; input: Record<string, unknown> }) => {
      const args = (request.input.args ?? []) as string[]
      if (request.kind === 'cli' && args[1]?.includes('bad.docx') && failuresLeft > 0) {
        failuresLeft -= 1
        return { ok: false, changed: 0, error: 'convert failed' }
      }
      return { ok: true, changed: 1 }
    })
    defineBridge({
      expand: async () => ({
        ok: true,
        files: [
          { path: 'C:/in/a.docx', name: 'a.docx', stem: 'a', ext: 'docx', sizeBytes: 1 },
          { path: 'C:/in/bad.docx', name: 'bad.docx', stem: 'bad', ext: 'docx', sizeBytes: 1 },
        ],
      }),
      runStep,
    })
    const first = await runDocsMacro(doc(), macro(), { inputs: { dir: 'C:/in' } })
    expect(first.failedIterations).toEqual([1])

    runStep.mockClear()
    const retried = await retryDocsMacro(doc(), macro(), { inputs: { dir: 'C:/in' } })
    expect(retried.ok).toBe(true)
    const converts = runStep.mock.calls
      .map((call) => call[0] as { kind: string; input: Record<string, unknown> })
      .filter((request) => request.kind === 'cli')
    expect(converts).toHaveLength(1)
    expect(String((converts[0]?.input.args as string[])[1])).toContain('bad.docx')
  })
})
