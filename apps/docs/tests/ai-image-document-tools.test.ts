import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { applyAiDocMedia } from '../src/renderer/file-actions'
import { createDocsSkill } from '../src/renderer/ai/docs-skill'
import { executeTool } from '../src/renderer/ai/tools'
import { resetPacks } from '../src/renderer/ai/prompt-packs'
import type { AttachmentMeta } from '../src/shared/ipc'

const NUM_IDS = { bullet: null, ordered: null }
const liveEditors: Editor[] = []

function createEditor(): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: [{ type: 'docParagraph', attrs: { docxIndex: null }, content: [{ type: 'text', text: 'Base text' }] }],
    },
  })
  liveEditors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of liveEditors.splice(0)) editor.destroy()
})

const imageAttachment = (name = 'scan.png'): AttachmentMeta => ({
  path: `C:/tmp/${name}`,
  name,
  ext: 'png',
  sizeBytes: 1024,
})

const textAttachment = (name = 'notes.txt'): AttachmentMeta => ({
  path: `C:/tmp/${name}`,
  name,
  ext: 'txt',
  sizeBytes: 1024,
})

const runTool = (
  editor: Editor,
  call: { id: string; name: string; input: Record<string, unknown> },
  attachments: AttachmentMeta[],
) =>
  executeTool(
    editor,
    call,
    NUM_IDS,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => attachments,
  )

/** jsdom never decodes images or gives a real 2D context: small stubs are enough */
function fakeImage() {
  return class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    naturalWidth = 100
    naturalHeight = 80
    set src(_v: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
}

describe('image attachment tools', () => {
  const originalImage = globalThis.Image
  const originalCreateElement = document.createElement.bind(document)

  const withStubs = async (
    desktop: Record<string, unknown>,
    fn: () => Promise<void>,
    withCanvas = false,
  ): Promise<void> => {
    const w = window as unknown as { desktop?: unknown }
    const savedDesktop = w.desktop
    w.desktop = desktop
    globalThis.Image = fakeImage() as unknown as typeof Image
    if (withCanvas) {
      ;(document as unknown as { createElement: (tag: string, opts?: unknown) => unknown }).createElement = (
        tag: string,
        opts?: unknown,
      ) => {
        if (tag !== 'canvas') return originalCreateElement(tag, opts as never)
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: () => undefined }),
          toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAAA',
        }
      }
    }
    try {
      await fn()
    } finally {
      w.desktop = savedDesktop
      globalThis.Image = originalImage
      ;(document as unknown as { createElement: typeof document.createElement }).createElement =
        originalCreateElement as never
    }
  }

  it('exposes image tools when an image attachment is present, even without image words in the prompt', () => {
    resetPacks()
    const editor = createEditor()
    const attachments = [imageAttachment()]
    const skill = createDocsSkill(
      () => editor,
      () => NUM_IDS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => attachments,
    )
    const names = skill.tools.map((tool) => tool.name)
    expect(names).toContain('insert_image')
    expect(names).toContain('crop_image')
    expect(names).toContain('image_to_document')
    expect(skill.buildContext?.()).toContain('image_to_document')
  })

  it('insert_image accepts an image attachment index', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment()]
    const desktop = {
      readAttachmentImage: async () => ({ ok: true, base64: 'iVBORw0KGgoAAAAA', mime: 'image/png' }),
    }
    await withStubs(desktop, async () => {
      const exec = await runTool(editor, { id: 't', name: 'insert_image', input: { attachmentIndex: 0 } }, attachments)
      expect(exec.isError).toBeFalsy()
      expect(exec.mutated).toBe(true)
      const json = JSON.stringify(editor.getJSON())
      expect(json).toContain('"blockType":"image"')
      expect(json).toContain('data:image/png;base64,')
    })
  })

  it('insert_image rejects a non-image attachment and an invalid index', async () => {
    const editor = createEditor()
    const attachments = [textAttachment(), imageAttachment()]
    const desktop = { readAttachmentImage: async () => ({ ok: true, base64: 'iVBORw0KGgoAAAAA', mime: 'image/png' }) }
    await withStubs(desktop, async () => {
      const wrongType = await runTool(editor, { id: 't', name: 'insert_image', input: { attachmentIndex: 0 } }, attachments)
      expect(wrongType.isError).toBe(true)
      expect(wrongType.output).toContain('not an image attachment')
      const badIndex = await runTool(editor, { id: 't', name: 'insert_image', input: { attachmentIndex: 9 } }, attachments)
      expect(badIndex.isError).toBe(true)
      expect(badIndex.output).toContain('invalid attachmentIndex')
    })
  })

  it('crop_image crops a normalized region and inserts it after a block', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment()]
    const desktop = {
      readAttachmentImage: async () => ({ ok: true, base64: 'iVBORw0KGgoAAAAA', mime: 'image/png' }),
    }
    await withStubs(
      desktop,
      async () => {
        const exec = await runTool(
          editor,
          {
            id: 't',
            name: 'crop_image',
            input: { attachmentIndex: 0, x: 0.1, y: 0.2, width: 0.5, height: 0.4, afterBlockIndex: -1 },
          },
          attachments,
        )
        expect(exec.isError).toBeFalsy()
        expect(exec.output).toContain('cropped picture (50x32px)')
        expect(editor.state.doc.child(0).attrs.blockType).toBe('image')
      },
      true,
    )
  })

  it('image_to_document calls the main conversion and reports OCR pages', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment('付款凭证.png')]
    const calls: Array<{ path: string; title?: string }> = []
    const desktop = {
      convertImageDocument: async (payload: { path: string; title?: string }) => {
        calls.push(payload)
        return {
          ok: true,
          path: 'C:/out/付款凭证.docx',
          pages: 1,
          warnings: ['page 1: scanned page, text recovered via local OCR (confidence 0.98)'],
          pageResults: [{ page: 1, status: 'ocr', confidence: 0.98 }],
          scannedDocument: false,
        }
      },
    }
    await withStubs(desktop, async () => {
      const exec = await runTool(
        editor,
        { id: 't', name: 'image_to_document', input: { attachmentIndex: 0, title: '付款凭证' } },
        attachments,
      )
      expect(exec.isError).toBeFalsy()
      expect(calls).toEqual([{ path: 'C:/tmp/付款凭证.png', title: '付款凭证' }])
      expect(exec.output).toContain('C:/out/付款凭证.docx')
      expect(exec.output).toContain('proofread')
      expect(exec.output).toContain('OCR')
    })
  })

  it('image_to_document surfaces a main-process error and rejects non-images', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment(), textAttachment()]
    const desktop = {
      convertImageDocument: async () => ({ ok: false, error: 'converting needs the full app' }),
    }
    await withStubs(desktop, async () => {
      const failed = await runTool(
        editor,
        { id: 't', name: 'image_to_document', input: { attachmentIndex: 0 } },
        attachments,
      )
      expect(failed.isError).toBe(true)
      expect(failed.output).toContain('needs the full app')
      const wrong = await runTool(
        editor,
        { id: 't', name: 'image_to_document', input: { attachmentIndex: 1 } },
        attachments,
      )
      expect(wrong.isError).toBe(true)
      expect(wrong.output).toContain('not an image attachment')
    })
  })

  it('image_to_document target current inserts converted blocks into the open document', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment()]
    const fixture = [
      resolve(process.cwd(), 'apps/docs/tests/pagination-corpus/docx/01-simple-english.docx'),
      resolve(process.cwd(), 'tests/pagination-corpus/docx/01-simple-english.docx'),
    ].find(existsSync)!
    const bytes = new Uint8Array(readFileSync(fixture))
    const calls: Array<{ path: string; mode?: string }> = []
    const desktop = {
      convertImageDocument: async (payload: { path: string; mode?: string }) => {
        calls.push(payload)
        return {
          ok: true,
          bytes,
          pages: 1,
          warnings: [],
          pageResults: [{ page: 1, status: 'ocr' }],
          scannedDocument: false,
        }
      },
    }
    await withStubs(desktop, async () => {
      const exec = await runTool(
        editor,
        {
          id: 't',
          name: 'image_to_document',
          input: { attachmentIndex: 0, target: 'current', afterBlockIndex: -1 },
        },
        attachments,
      )
      expect(exec.isError).toBeFalsy()
      expect(exec.mutated).toBe(true)
      expect(calls).toEqual([{ path: 'C:/tmp/scan.png', mode: 'current' }])
      expect(editor.state.doc.textContent).toContain('Simple English Document')
      expect(editor.state.doc.textContent).toContain('Base text')
      expect(editor.state.doc.child(0).type.name).not.toBe('docParagraph')
    })
  })

  it('create_document resolves attachment images and charts into the queued payload', async () => {
    const editor = createEditor()
    const attachments = [imageAttachment()]
    let requested: Record<string, unknown> | null = null
    const desktop = {
      readAttachmentImage: async () => ({ ok: true, base64: 'iVBORw0KGgoAAAAA', mime: 'image/png' }),
      createDocument: async (payload: Record<string, unknown>) => {
        requested = payload
        return { ok: true }
      },
    }
    await withStubs(desktop, async () => {
      const exec = await runTool(
        editor,
        {
          id: 't',
          name: 'create_document',
          input: {
            type: 'docx',
            title: 'Report',
            content: '<h1>Title</h1><p>Body</p>',
            images: [{ attachmentIndex: 0, afterBlockIndex: 0 }],
            charts: [
              {
                kind: 'bar',
                title: 'Sales',
                categories: ['A', 'B'],
                series: [{ name: '2026', values: [1, 2] }],
                afterBlockIndex: 1,
              },
            ],
          },
        },
        attachments,
      )
      expect(exec.isError).toBeFalsy()
      expect(requested).not.toBeNull()
      const images = requested!.images as Array<Record<string, unknown>>
      expect(images).toHaveLength(1)
      expect(images[0]).toMatchObject({
        base64: 'iVBORw0KGgoAAAAA',
        mime: 'image/png',
        widthPx: 100,
        heightPx: 80,
        afterBlockIndex: 0,
      })
      const charts = requested!.charts as Array<Record<string, unknown>>
      expect(charts).toHaveLength(1)
      expect(charts[0]).toMatchObject({
        kind: 'bar',
        title: 'Sales',
        categories: ['A', 'B'],
        afterBlockIndex: 1,
      })
      expect(charts[0]!.series).toEqual([{ name: '2026', values: [1, 2] }])
      const bad = await runTool(
        editor,
        {
          id: 't',
          name: 'create_document',
          input: {
            type: 'pdf',
            title: 'Report',
            content: '<p>Body</p>',
            images: [{ attachmentIndex: 0 }],
          },
        },
        attachments,
      )
      expect(bad.isError).toBe(true)
      expect(bad.output).toContain('only supported when type is docx')
    })
  })

  it('applyAiDocMedia inserts images and charts after the content anchors', () => {
    const editor = createEditor()
    applyAiDocMedia(editor, {
      title: 'Media',
      html: '',
      images: [{
        base64: 'iVBORw0KGgoAAAAA',
        mime: 'image/png',
        widthPx: 100,
        heightPx: 80,
        afterBlockIndex: 0,
      }],
      charts: [{
        kind: 'bar',
        title: 'Sales',
        categories: ['A', 'B'],
        series: [{ name: '2026', values: [1, 2] }],
        afterBlockIndex: 0,
      }],
    })
    const doc = editor.state.doc
    expect(doc.childCount).toBe(3)
    expect(doc.child(1).attrs.blockType).toBe('image')
    expect(doc.child(2).attrs.blockType).toBe('chart')
  })
})
