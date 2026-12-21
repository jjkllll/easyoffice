import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { sectionFromSectPr, type StyleUpsert } from '@easyoffice/docx-engine'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { AGENT_TOOLS, executeTool, type AiDocExtras } from '../src/renderer/ai/tools'
import { toolsFor, packsFor, resetPacks, setTurnText } from '../src/renderer/ai/prompt-packs'
import {
  describeSection,
  type AiPageSetupAccess,
  type ResolvedPageSetup,
} from '../src/renderer/ai/page-setup'
import {
  BUILTIN_WORD_TEMPLATES,
  allWordTemplates,
  applyWordTemplateToDoc,
  customWordTemplates,
  deleteCustomWordTemplate,
  findWordTemplate,
  listTemplatesText,
  saveCurrentDocAsTemplate,
  type TemplateToolContext,
} from '../src/renderer/ai/word-templates'

const LETTER_SECT_PR =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr>'

function makeCtx() {
  const upserts: StyleUpsert[] = []
  const sections = [sectionFromSectPr(LETTER_SECT_PR, 0, 2)]
  const setCalls: Array<{ index: number; resolved: ResolvedPageSetup }> = []
  const hfState = {
    header: '',
    footer: '',
    headerFirst: null as string | null,
    footerFirst: null as string | null,
    headerEven: null as string | null,
    footerEven: null as string | null,
    titlePg: false,
    evenOddHf: false,
    multiSection: false,
  }
  const pageSetup: AiPageSetupAccess = {
    list: () => sections.map((s, i) => describeSection(s, i, s.firstBlockIndex, s.lastBlockIndex)),
    current: (i) => sections[i],
    set: (index, resolved) => {
      setCalls.push({ index, resolved })
      sections[index] = { ...sections[index]!, settings: resolved.settings }
      return null
    },
    insertBreak: () => null,
  }
  const hf = {
    read: () => ({ ...hfState }),
    set: (kind: 'header' | 'footer', _view: 'default' | 'first' | 'even', text: string) => {
      if (kind === 'header') hfState.header = text
      else hfState.footer = text
      return null
    },
  }
  const extras: AiDocExtras = {
    styles: {
      list: () =>
        upserts.map((u) => ({
          styleId: u.styleId,
          name: u.name ?? u.styleId,
          type: 'paragraph' as const,
        })),
      upsert: (up) => {
        const i = upserts.findIndex((u) => u.styleId === up.styleId)
        if (i >= 0) upserts[i] = up
        else upserts.push(up)
        return null
      },
      exportUpserts: () => upserts,
    },
  }
  const ctx: TemplateToolContext = { styles: extras.styles, pageSetup, hf }
  return { ctx, upserts, sections, setCalls, hfState }
}

const editors = new Set<Editor>()

function createEditor(texts: string[]): Editor {
  let docxIndex = 0
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: texts.map((t) => ({
        type: 'docParagraph',
        attrs: { docxIndex: docxIndex++ },
        ...(t ? { content: [{ type: 'text', text: t }] } : {}),
      })),
    },
  })
  editors.add(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors.clear()
})

beforeEach(() => {
  localStorage.clear()
  resetPacks()
})

describe('built-in Word templates', () => {
  it('ships all ten template families with unique ids, style definitions and a skeleton', () => {
    expect(BUILTIN_WORD_TEMPLATES).toHaveLength(10)
    expect(new Set(BUILTIN_WORD_TEMPLATES.map((t) => t.id)).size).toBe(10)
    for (const t of BUILTIN_WORD_TEMPLATES) {
      expect(t.builtIn).toBe(true)
      expect(t.styleUpserts.length).toBeGreaterThan(0)
      expect(t.styleUpserts.every((u) => typeof u.styleId === 'string')).toBe(true)
      expect(Object.keys(t)).not.toContain('content')
      expect(typeof t.skeleton).toBe('string')
      expect(t.skeleton!.length).toBeGreaterThan(0)
    }
    const names = BUILTIN_WORD_TEMPLATES.map((t) => t.name)
    for (const expected of [
      '商务报告',
      '项目实施方案',
      '合同 / 协议',
      '学术论文',
      '个人简历',
      '会议纪要',
      '党政机关公文',
      '周报 / 月报',
      '通知 / 公告',
      '求职 / 培训手册',
    ]) {
      expect(names).toContain(expected)
    }
  })

  it('listTemplatesText lists builtin templates and their ids', () => {
    const text = listTemplatesText()
    expect(text).toContain('business-report | 商务报告')
    expect(text).toContain('gov-doc | 党政机关公文')
    expect(text).toContain('has skeleton')
    expect(text).toContain('10 templates (builtin + my templates)')
  })
})

describe('apply_template', () => {
  it('applies styles, page setup and footer to the current document without touching text', () => {
    const { ctx, upserts, setCalls, hfState } = makeCtx()
    const r = applyWordTemplateToDoc('business-report', ctx)
    expect(r.ok).toBe(true)
    expect(r.output).toContain('Applied template 商务报告 (business-report)')
    expect(upserts.map((u) => u.styleId)).toEqual(
      expect.arrayContaining(['Normal', 'Heading1', 'Heading2', 'Title', 'TableGrid']),
    )
    const normal = upserts.find((u) => u.styleId === 'Normal')!
    expect(normal.rPr?.eastAsiaFont).toBe('宋体')
    expect(normal.rPr?.sizeHalfPoints).toBe(24)
    expect(normal.pPr?.firstLineTwips).toBe(480)
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]!.resolved.settings.pageWidth).toBe(11906)
    expect(setCalls[0]!.resolved.settings.pageHeight).toBe(16838)
    expect(setCalls[0]!.resolved.settings.marginTop).toBe(1440)
    expect(hfState.footer).toContain('{PAGE}')
  })

  it('applies the GB/T 9704 government layout (fixed 28pt line, 3rd-size FangSong, header/footer)', () => {
    const { ctx, upserts, setCalls, hfState } = makeCtx()
    const r = applyWordTemplateToDoc('gov-doc', ctx)
    expect(r.ok).toBe(true)
    const normal = upserts.find((u) => u.styleId === 'Normal')!
    expect(normal.rPr?.eastAsiaFont).toBe('仿宋')
    expect(normal.rPr?.sizeHalfPoints).toBe(32)
    expect(normal.pPr?.lineFixed).toEqual({ rule: 'exact', twips: 560 })
    expect(setCalls[0]!.resolved.settings.marginTop).toBe(2098)
    expect(hfState.footer).toBe('— {PAGE} —')
  })

  it('auto-inserts the skeleton into an empty document and drops the blank placeholder', () => {
    const { ctx } = makeCtx()
    const editor = createEditor([''])
    const r = applyWordTemplateToDoc('business-report', {
      ...ctx,
      editor,
      numIds: { bullet: null, ordered: null },
    })
    expect(r.ok).toBe(true)
    expect(r.mutated).toBe(true)
    expect(r.output).toContain('Inserted the template skeleton')
    const doc = editor.state.doc
    expect(doc.childCount).toBeGreaterThan(5)
    const texts: string[] = []
    let hasTable = false
    doc.forEach((n) => {
      texts.push(n.textContent)
      if (n.type.name === 'docTable') hasTable = true
    })
    expect(texts[0]).toBe('报告标题')
    expect(texts).toContain('一、项目背景')
    expect(texts.some((t) => t.includes('在此填写项目背景'))).toBe(true)
    expect(texts).not.toContain('')
    expect(hasTable).toBe(true)
  })

  it('keeps existing content intact and reports that the skeleton was skipped', () => {
    const { ctx } = makeCtx()
    const editor = createEditor(['原有正文'])
    const before = editor.state.doc.toJSON()
    const r = applyWordTemplateToDoc('business-report', {
      ...ctx,
      editor,
      numIds: { bullet: null, ordered: null },
    })
    expect(r.ok).toBe(true)
    expect(r.mutated).toBe(false)
    expect(editor.state.doc.toJSON()).toEqual(before)
    expect(r.output).toContain('template skeleton not inserted')
    expect(r.output).toContain('already has content')
  })

  it('rejects an unknown template and lists available ones', () => {
    const { ctx, upserts } = makeCtx()
    const r = applyWordTemplateToDoc('nope', ctx)
    expect(r.ok).toBe(false)
    expect(r.output).toContain('Unknown template nope')
    expect(r.output).toContain('business-report')
    expect(upserts).toHaveLength(0)
  })
})

describe('my templates (save_template / local only)', () => {
  it('saves pending styles, page setup and header/footer to local templates and can re-apply them', () => {
    const { ctx } = makeCtx()
    ctx.styles!.upsert({
      styleId: 'Heading1',
      rPr: { sizeHalfPoints: 40, bold: true, color: '112233' },
    })
    ctx.styles!.upsert({ styleId: 'Normal', pPr: { lineSpacing: 1.25 } })
    ctx.pageSetup!.set(0, {
      settings: {
        ...ctx.pageSetup!.current(0)!.settings,
        pageWidth: 11906,
        pageHeight: 16838,
        marginTop: 1134,
        marginBottom: 1134,
        marginLeft: 1134,
        marginRight: 1134,
        orientation: 'portrait',
      },
    })
    ctx.hf!.set('header', 'default', '我的页眉')
    ctx.hf!.set('footer', 'default', '第 {PAGE} 页')
    const saved = saveCurrentDocAsTemplate(
      { name: '我的极简报告', description: '深色标题', category: '报告', tags: ['极简'] },
      ctx,
    )
    expect(saved.ok).toBe(true)
    expect(saved.output).toContain('我的模板')
    const mine = customWordTemplates()
    expect(mine).toHaveLength(1)
    expect(mine[0]!.name).toBe('我的极简报告')
    expect(mine[0]!.builtIn).toBeUndefined()
    expect(mine[0]!.styleUpserts.map((u) => u.styleId)).toEqual(['Heading1', 'Normal'])
    expect(mine[0]!.header).toBe('我的页眉')
    expect(mine[0]!.footer).toBe('第 {PAGE} 页')
    expect(mine[0]!.page?.paper).toBe('A4')
    expect(listTemplatesText()).toContain('我的极简报告')
    expect(findWordTemplate('我的极简报告')?.id).toBe(mine[0]!.id)

    // apply the saved template to a second document
    const fresh = makeCtx()
    const applied = applyWordTemplateToDoc('我的极简报告', fresh.ctx)
    expect(applied.ok).toBe(true)
    expect(fresh.upserts.find((u) => u.styleId === 'Heading1')?.rPr?.color).toBe('112233')
    expect(fresh.hfState.header).toBe('我的页眉')
    expect(fresh.setCalls[0]!.resolved.settings.pageWidth).toBe(11906)
    // body text never saved
    expect(JSON.stringify(mine[0])).not.toContain('paragraphText')
    // second save under the same name replaces the entry instead of duplicating it
    const again = saveCurrentDocAsTemplate({ name: '我的极简报告' }, ctx)
    expect(again.ok).toBe(true)
    expect(customWordTemplates()).toHaveLength(1)
    // delete removes it by id
    expect(deleteCustomWordTemplate(mine[0]!.id)).toBe(true)
    expect(customWordTemplates()).toHaveLength(0)
    expect(allWordTemplates()).toHaveLength(BUILTIN_WORD_TEMPLATES.length)
  })

  it('refuses to save when nothing (no styles, page setup or header/footer) is available', () => {
    const empty = saveCurrentDocAsTemplate({ name: '空模板' }, {})
    expect(empty.ok).toBe(false)
    expect(empty.output).toContain('Nothing to save')
  })

  it('rejects missing or too long names', () => {
    const { ctx } = makeCtx()
    expect(saveCurrentDocAsTemplate({ name: '   ' }, ctx).ok).toBe(false)
    expect(saveCurrentDocAsTemplate({ name: 'x'.repeat(41) }, ctx).ok).toBe(false)
  })
})

describe('template tools registration', () => {
  it('creates a blank document through the new command', async () => {
    const editor = createEditor(['原有正文'])
    const calls: string[] = []
    const r = await executeTool(
      editor,
      { id: '1', name: 'new_document', input: {} },
      { bullet: null, ordered: null },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (id) => calls.push(id),
    )
    expect(calls).toEqual(['new'])
    expect(r.isError).toBeFalsy()
    expect(r.output).toContain('已新建空白文档')
  })

  it('registers list_templates / apply_template / save_template / new_document under the template stage', () => {
    const names = AGENT_TOOLS.map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining(['list_templates', 'apply_template', 'save_template', 'new_document']),
    )
    const core = toolsFor(AGENT_TOOLS, new Set(['core'])).map((t) => t.name)
    expect(core).not.toContain('apply_template')
    expect(core).not.toContain('save_template')
    expect(core).not.toContain('new_document')
    const templ = toolsFor(AGENT_TOOLS, new Set(['core', 'template'])).map((t) => t.name)
    expect(templ).toEqual(
      expect.arrayContaining(['list_templates', 'apply_template', 'save_template', 'new_document']),
    )
    setTurnText('新建一个空白文档')
    expect([...packsFor()]).toContain('template')
    setTurnText('把这份文档换成商务报告风格')
    expect([...packsFor()]).toContain('template')
  })
})
