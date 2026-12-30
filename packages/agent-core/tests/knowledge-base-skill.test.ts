import { describe, expect, it } from 'vitest'
import {
  createKnowledgeBaseSkill,
  kbCiteHref,
  type KbSummary,
  type KnowledgeBaseDeps,
} from '../src/knowledge-base-skill'

const SUMMARY: KbSummary = {
  sources: 2,
  documents: 2,
  chunks: 8,
  embedded: 8,
  pending: 0,
  failed: 0,
  embeddingState: 'ready',
  embeddingModel: 'qwen3-embedding-0.6b-q8',
  embeddingDims: 1024,
}

const DOC_PATH = '/Users/me/合同/租赁合同.docx'

function makeDeps(overrides: Partial<KnowledgeBaseDeps> = {}) {
  const searches: Array<[string, number, string | undefined]> = []
  const reads: Array<[string, number]> = []
  const deps: KnowledgeBaseDeps = {
    summary: () => SUMMARY,
    search: async (query, limit, options) => {
      searches.push([query, limit, options?.scope])
      return overrides.search
        ? overrides.search(query, limit, options)
        : [
            {
              path: DOC_PATH,
              name: '租赁合同.docx',
              ext: 'docx',
              folder: '合同',
              snippet: '试用期考核办法',
              mode: 'hybrid',
            },
          ]
    },
    read: async (path, offset) => {
      reads.push([path, offset])
      return overrides.read
        ? overrides.read(path, offset)
        : { text: '正文', totalChars: 100, offset }
    },
    ...overrides,
  }
  return { deps, searches, reads }
}

describe('createKnowledgeBaseSkill', () => {
  it('injects a compact summary and the guide, not a corpus file list', () => {
    const { deps } = makeDeps()
    const skill = createKnowledgeBaseSkill(deps)
    const context = skill.buildContext!()
    expect(context).toContain('## Knowledge base')
    expect(context).toContain('2 sources, 2 documents, 8 chunks')
    expect(context).toContain('Semantic search is ready')
    expect(context).toContain('qwen3-embedding-0.6b-q8, 1024 dims')
    expect(context).not.toContain(DOC_PATH)
    expect(context).not.toContain('index | folder | file')
  })

  it('delivers the guide once per summary signature and resets on demand', () => {
    const { deps } = makeDeps()
    const skill = createKnowledgeBaseSkill(deps)
    expect(skill.buildContext!()).toContain('## Knowledge base')
    const second = skill.buildContext!()
    expect(second).not.toContain('## Knowledge base')
    expect(second).toContain('<loaded-guides>knowledge-base')
    skill.resetLoadedGuides()
    expect(skill.buildContext!()).toContain('## Knowledge base')
  })

  it('mentions keyword-only fallback when embeddings are not ready', () => {
    const { deps } = makeDeps({
      summary: () => ({ ...SUMMARY, embeddingState: 'lexical-only', pending: 3, embedded: 5 }),
    })
    const context = createKnowledgeBaseSkill(deps).buildContext!()
    expect(context).toContain('keyword-only')
    expect(context).toContain('3 chunks pending')
  })

  it('an empty knowledge base contributes no context and no tools until documents exist', () => {
    let summary: KbSummary = { ...SUMMARY, documents: 0, sources: 0, chunks: 0, embedded: 0 }
    const { deps } = makeDeps({ summary: () => summary })
    const skill = createKnowledgeBaseSkill(deps)
    expect(skill.buildContext!()).toBe('')
    expect(skill.tools).toEqual([])
    summary = SUMMARY
    expect(skill.tools.map((tool) => tool.name)).toEqual([
      'read_knowledge_file',
      'search_knowledge_base',
    ])
    expect(skill.buildContext!()).toContain('## Knowledge base')
  })

  it('search forwards query/limit/scope and returns folder, path, cite and snippet', async () => {
    const { deps, searches } = makeDeps()
    const skill = createKnowledgeBaseSkill(deps)
    const result = await skill.executeTool!({
      id: 't1',
      name: 'search_knowledge_base',
      input: { query: '试用期', limit: 5, scope: 'lan' },
    })
    expect(searches).toEqual([['试用期', 5, 'lan']])
    expect(result.isError).toBeFalsy()
    expect(result.output).toContain('合同/租赁合同.docx')
    expect(result.output).toContain('path: ' + DOC_PATH)
    expect(result.output).toContain('cite: ' + kbCiteHref(DOC_PATH))
    expect(result.output).toContain('试用期考核办法')
  })

  it('search teaches the semantic retry wording when nothing matches', async () => {
    const { deps } = makeDeps({ search: async () => [] })
    const result = await createKnowledgeBaseSkill(deps).executeTool!({
      id: 't2',
      name: 'search_knowledge_base',
      input: { query: '差旅报销' },
    })
    expect(result.isError).toBeFalsy()
    expect(result.output).toContain('synonyms')
    expect(result.output).toContain('rephrasing')
  })

  it('rejects an empty query without calling the backend', async () => {
    const { deps, searches } = makeDeps()
    const result = await createKnowledgeBaseSkill(deps).executeTool!({
      id: 't3',
      name: 'search_knowledge_base',
      input: { query: '   ' },
    })
    expect(result.isError).toBe(true)
    expect(searches).toHaveLength(0)
  })

  it('read takes a search-result path and pages with offsets', async () => {
    const { deps, reads } = makeDeps()
    const skill = createKnowledgeBaseSkill(deps)
    const result = await skill.executeTool!({
      id: 't4',
      name: 'read_knowledge_file',
      input: { path: DOC_PATH, offset: 40 },
    })
    expect(reads).toEqual([[DOC_PATH, 40]])
    expect(result.output).toContain('characters 40..42 of 100')
    expect(result.output).toContain('(continue with offset)')
  })

  it('read rejects a missing path and surfaces backend errors as tool errors', async () => {
    const { deps } = makeDeps({
      read: async () => {
        throw new Error('path is not in the knowledge base')
      },
    })
    const skill = createKnowledgeBaseSkill(deps)
    expect(
      (
        await skill.executeTool!({
          id: 't5',
          name: 'read_knowledge_file',
          input: { path: '' },
        })
      ).isError,
    ).toBe(true)
    const bad = await skill.executeTool!({
      id: 't6',
      name: 'read_knowledge_file',
      input: { path: '/tmp/not-in-kb.md' },
    })
    expect(bad.isError).toBe(true)
    expect(bad.output).toContain('not in the knowledge base')
  })

  it('verifyResponse accepts citations handed out by search/read and rejects invented paths', async () => {
    const { deps } = makeDeps()
    const skill = createKnowledgeBaseSkill(deps)
    const good =
      '来源见 [租赁合同.docx](' + kbCiteHref(DOC_PATH) + ')'
    // before any search/read result, even a real KB path is not yet handed out
    expect(skill.verifyResponse!(good, [])).toContain('not knowledge-base paths')
    await skill.executeTool!({
      id: 't7',
      name: 'search_knowledge_base',
      input: { query: '试用期' },
    })
    expect(skill.verifyResponse!(good, [])).toBeNull()
    const bad = 'cited [fake.docx](filenav:///tmp/fake.docx)'
    const correction = skill.verifyResponse!(bad, [])
    expect(correction).toContain('not knowledge-base paths')
    expect(correction).toContain('filenav:///tmp/fake.docx')
    expect(skill.verifyResponse!('知识库里没有相关内容。', [])).toBeNull()
  })

  it('verifyResponse allows alsoCitable paths produced by sibling skills', () => {
    const { deps } = makeDeps({ alsoCitable: () => ['/tmp/created.md'] })
    const skill = createKnowledgeBaseSkill(deps)
    expect(
      skill.verifyResponse!('见 [created.md](filenav:///tmp/created.md)', []),
    ).toBeNull()
  })

  it('answers both tools as errors when the base is empty without calling backends', async () => {
    const { deps, searches, reads } = makeDeps({
      summary: () => ({ ...SUMMARY, documents: 0 }),
    })
    const skill = createKnowledgeBaseSkill(deps)
    const searched = await skill.executeTool!({
      id: '1',
      name: 'search_knowledge_base',
      input: { query: 'x' },
    })
    expect(searched.isError).toBe(true)
    expect(searched.output).toContain('no indexed documents')
    const read = await skill.executeTool!({
      id: '2',
      name: 'read_knowledge_file',
      input: { path: '/tmp/a.md' },
    })
    expect(read.isError).toBe(true)
    expect(searches).toEqual([])
    expect(reads).toEqual([])
  })

  it('keeps cite links percent-encoded for spaces, parens and Windows paths', () => {
    expect(kbCiteHref('/Users/me/q (2).xlsx')).toBe('filenav:///Users/me/q%20%282%29.xlsx')
    expect(kbCiteHref('C:\\Users\\me\\report.docx')).toBe(
      'filenav://C%3A%5CUsers%5Cme%5Creport.docx',
    )
    expect(decodeURIComponent(kbCiteHref('C:\\Users\\me\\a b.docx').slice('filenav://'.length))).toBe(
      'C:\\Users\\me\\a b.docx',
    )
  })
})
