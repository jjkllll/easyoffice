import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '../src'
import { createCliSkill } from '../src/cli-skill'
import { createDocumentSkill } from '../src/create-document-skill'
import { createKnowledgeBaseSkill } from '../src/knowledge-base-skill'
import { createAttachmentsSkill } from '../src/attachments-skill'

describe('Home knowledge-base ask prompt budget', () => {
  it('keeps the composed Home Ask system prompt within 3,000 characters', () => {
    const cli = createCliSkill({
      context: () => ({ workDir: '/tmp/work', outDir: '/tmp/out' }),
      run: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
    } as never)
    const doc = createDocumentSkill({ create: async () => ({ ok: true }) } as never)
    const kb = createKnowledgeBaseSkill({} as never)
    const files = createAttachmentsSkill({
      list: () => [],
      read: async () => ({ text: '', totalChars: 0, offset: 0 }),
    } as never)
    const total =
      runtimePreamble().length +
      cli.systemPrompt.length +
      doc.systemPrompt.length +
      kb.systemPrompt.length +
      files.systemPrompt.length
    console.log('HOME-ASK-SYSTEM-CHARS', total, 'cli', cli.systemPrompt.length, 'doc', doc.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(cli.systemPrompt).toContain('load_guide(domain:"cli")')
    expect(cli.systemPrompt).not.toContain('slides check')
  })
})