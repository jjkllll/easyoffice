import type { AgentToolDef } from './types'
import type { AgentSkill } from './skill'

/**
 * Knowledge base skill: search/read over the user's explicit knowledge-base
 * sources (folders/files) indexed locally with embeddings + full-text. The
 * corpus file listing is NOT injected; each turn carries only a compact summary
 * and the model retrieves passages with semantic search.
 *
 * Citation contract: cite as [file name](filenav:///abs/path) using the cite
 * link a search result gave verbatim. verifyResponse rejects citations that were
 * not handed out by search/read in this conversation (or by a sibling skill).
 */

export interface KbFileInfo {
  path: string
  folder: string
  name: string
  ext: string
  sizeBytes: number
}

export interface KbSearchHit {
  path: string
  name: string
  ext: string
  folder: string
  snippet: string
  docId?: string
  mode?: 'vector' | 'lexical' | 'hybrid'
}

export interface KbReadPage {
  text: string
  totalChars: number
  offset: number
}

export type KbSearchScope = 'auto' | 'local' | 'lan'

export interface KbSummary {
  sources: number
  documents: number
  chunks: number
  embedded: number
  pending: number
  failed: number
  embeddingState: 'idle' | 'ready' | 'lexical-only'
  embeddingModel?: string
  embeddingDims?: number
}

export interface KnowledgeBaseDeps {
  /** cheap snapshot of the corpus as of this turn (synchronous; refreshed by the panel) */
  summary(): KbSummary
  search(
    query: string,
    limit: number,
    options?: { scope?: KbSearchScope },
  ): Promise<KbSearchHit[]>
  /** one page of indexed text; path must be a knowledge-base document */
  read(path: string, offset: number): Promise<KbReadPage>
  /** paths outside the corpus an answer may still cite (files a sibling skill wrote this session) */
  alsoCitable?(): readonly string[]
  /** how the how-to guide reaches the model: injected with each turn's context (editors, default) or fetched on demand via load_guide (general assistant) */
  guideDelivery?: 'context' | 'tool'
}

const FILE_NAV_SCHEME = 'filenav://'

export function formatKbSize(bytes: number): string {
  if (bytes < 1024) return bytes + 'B'
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + 'KB'
  return (bytes / 1024 / 1024).toFixed(1) + 'MB'
}

export const KB_GUIDE = [
  '## Knowledge base',
  "The user's knowledge base holds documents added as sources (folders/files), indexed locally as chunks with embedding vectors plus keyword search. This turn's context gives only a short summary, not a file list.",
  '- Use it only when the request refers to knowledge-base content; drafting, rewriting or formatting the open document from the request alone never needs it.',
  '- When the request touches the knowledge base, search first (search_knowledge_base) and read promising hits (read_knowledge_file with the returned path, paged by offset) before answering. Never answer corpus questions from snippets or file names alone.',
  '- Search is semantic: query by meaning; if results are weak or empty retry with synonyms, a rephrasing, or the other language. Use scope "local" to stay local, or "lan" to also ask shared LAN peers when available.',
  '- Long documents are paged: the result reports totalChars and the next offset; keep reading with offset while it matters.',
  '- Cite what you used: right after a statement drawn from a file, write [file name](cite link) — copy the cite link exactly as a search result gave it (already encoded). Cite ONLY links returned by search results; never invent or edit one.',
  '- Say so plainly when the knowledge base does not contain the answer.',
].join('\n')

/** Same encoding as @easyoffice/ui file-nav (agent-core must not depend on the renderer package). */
export function kbCiteHref(path: string): string {
  const encoded = encodeURIComponent(path)
    .replace(/%2F/g, '/')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
  return FILE_NAV_SCHEME + encoded
}

const KB_EMPTY =
  'The knowledge base has no indexed documents (no sources added yet). Do not search it again; work from the request and the open document.'

function pathLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.slice(-2).join('/') || path
}

export function createKnowledgeBaseSkill(deps: KnowledgeBaseDeps): AgentSkill & { resetLoadedGuides(): void } {
  const readTool: AgentToolDef = {
    name: 'read_knowledge_file',
    description:
      'Read a page of a knowledge-base document’s indexed text, using the path returned by a search result. ' +
      'Read offset=0 first; continue with the returned offset while totalChars says more remains.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'path from a knowledge-base search result' },
        offset: { type: 'integer', description: 'character offset to read from; default 0' },
      },
      required: ['path'],
    },
  }
  const searchTool: AgentToolDef = {
    name: 'search_knowledge_base',
    description:
      'Semantic + keyword search over the knowledge base (the user’s added sources). ' +
      'Returns the best matching passages with folder/name, path, cite link and snippet. ' +
      'Query by meaning; if nothing useful returns, retry with synonyms or another language.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'what you are looking for' },
        limit: { type: 'integer', description: 'max results, default 8, at most 20' },
        scope: {
          type: 'string',
          enum: ['auto', 'local', 'lan'],
          description: 'search scope: auto (default), local only, or LAN peers too when available',
        },
      },
      required: ['query'],
    },
  }
  const empty = () => deps.summary().documents === 0
  /** Signature of the corpus whose guide was already delivered in this conversation. */
  let guideSignature = ''
  /** Paths handed out by search/read in this conversation; citations must come from here. */
  const knownPaths = new Set<string>()
  return {
    id: 'knowledge-base',
    systemPrompt: '',
    get tools() {
      return empty() ? [] : [readTool, searchTool]
    },
    buildContext: () => {
      // A general assistant keeps the always-on context small: the guide is
      // fetched on demand (load_guide domain "knowledge-base") and a compact
      // summary comes from its capability index instead.
      if (deps.guideDelivery === 'tool') return ''
      const summary = deps.summary()
      if (summary.documents === 0) {
        guideSignature = ''
        return ''
      }
      const signature = summary.sources + ':' + summary.documents + ':' + summary.chunks + ':' + summary.embeddingState
      const prefix =
        guideSignature === signature
          ? '<loaded-guides>knowledge-base (rules loaded earlier; call load_guide if needed)</loaded-guides>'
          : KB_GUIDE
      guideSignature = signature
      const model = summary.embeddingModel
        ? ' (' + summary.embeddingModel + (summary.embeddingDims ? ', ' + summary.embeddingDims + ' dims' : '') + ')'
        : ''
      const state =
        summary.embeddingState === 'ready'
          ? 'Semantic search is ready' + model + '.'
          : 'Embedding vectors are not active yet (' + summary.pending + ' chunks pending' +
            (summary.failed ? ', ' + summary.failed + ' failed' : '') + '); search falls back to keyword-only.'
      return (
        prefix +
        '\n\nKnowledge base summary: ' + summary.sources + ' sources, ' + summary.documents + ' documents, ' + summary.chunks + ' chunks. ' + state +
        '\nCall search_knowledge_base to find passages; search results carry the paths and cite links.'
      )
    },
    resetLoadedGuides: () => {
      guideSignature = ''
      knownPaths.clear()
    },
    executeTool: async (call) => {
      if (empty()) {
        return { output: KB_EMPTY, isError: true, summary: 'knowledge base empty' }
      }
      if (call.name === 'search_knowledge_base') {
        const query = typeof call.input.query === 'string' ? call.input.query : ''
        if (!query.trim()) {
          return { output: 'query must not be empty', isError: true, summary: 'search ""' }
        }
        const limitRaw = Number(call.input.limit)
        const limit = Number.isFinite(limitRaw)
          ? Math.min(Math.max(1, Math.floor(limitRaw)), 20)
          : 8
        const rawScope = call.input.scope
        const scope =
          rawScope === 'local' || rawScope === 'lan' || rawScope === 'auto' ? rawScope : 'auto'
        const hits = await deps.search(query, limit, { scope })
        if (hits.length === 0)
          return {
            output:
              'no match. Retry with synonyms, a rephrasing, or the other language before concluding the knowledge base does not cover it.',
            summary: query,
          }
        const lines = hits.map((h) => {
          knownPaths.add(h.path)
          return h.folder + '/' + h.name + '\n  path: ' + h.path + '\n  cite: ' + kbCiteHref(h.path) + '\n  snippet: ' + h.snippet
        })
        return { output: lines.join('\n\n'), summary: query + ' → ' + hits.length }
      }
      if (call.name === 'read_knowledge_file') {
        const path = typeof call.input.path === 'string' ? call.input.path.trim() : ''
        if (!path) {
          return { output: 'path must not be empty', isError: true, summary: 'read ""' }
        }
        const offsetRaw = Number(call.input.offset)
        const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0
        try {
          const page = await deps.read(path, offset)
          knownPaths.add(path)
          const more = page.offset + page.text.length < page.totalChars
          return {
            output:
              pathLabel(path) + ' — characters ' + page.offset + '..' + (page.offset + page.text.length) + ' of ' + page.totalChars +
              (more ? ' (continue with offset)' : ' (end)') + '\n\n' + page.text,
            summary: pathLabel(path) + '@' + page.offset,
          }
        } catch (error) {
          return {
            output: error instanceof Error ? error.message : String(error),
            isError: true,
            summary: 'read ' + pathLabel(path),
          }
        }
      }
      return { output: 'unknown tool: ' + call.name, isError: true, summary: call.name }
    },
    verifyResponse: (response) => {
      const cited = [...response.matchAll(/\]\((filenav:\/\/[^)\s]+)\)/g)].map((m) => m[1]!)
      if (cited.length === 0) return null
      const known = new Set([...knownPaths, ...(deps.alsoCitable?.() ?? [])])
      const unknown = cited.filter((href) => {
        const raw = href.slice(FILE_NAV_SCHEME.length)
        let decoded = raw
        try {
          decoded = decodeURIComponent(raw)
        } catch {
          // keep the raw text
        }
        return !known.has(decoded)
      })
      if (unknown.length === 0) return null
      return (
        'These citations are not knowledge-base paths: ' + unknown.join(', ') + '. ' +
        'Cite only the cite links given verbatim in a knowledge-base search result, or remove the citation.'
      )
    },
  }
}
