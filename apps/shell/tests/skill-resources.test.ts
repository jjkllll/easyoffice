import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listSkillResources, readSkillResource } from '../src/main/imported-skills'

let dirs: string[] = []
function createUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-skillres-'))
  dirs.push(dir)
  const skill = join(dir, 'skills', 'demo-skill')
  mkdirSync(join(skill, 'references'), { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo\n---\n\n# Body\n')
  writeFileSync(join(skill, 'references', 'guide.md'), 'guide content for reading')
  writeFileSync(join(skill, '.hidden'), 'secret')
  return dir
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('skill bundled resources', () => {
  it('lists non-hidden resource files and reads pages with offsets', () => {
    const userData = createUserData()
    expect(listSkillResources(userData, 'demo-skill')).toEqual(['references/guide.md'])
    const page = readSkillResource(userData, 'demo-skill', 'references/guide.md', 0, 500)
    expect(page.ok).toBe(true)
    expect(page.text).toBe('guide content for reading')
    const next = readSkillResource(userData, 'demo-skill', 'references/guide.md', 6, 500)
    expect(next.text?.startsWith('content')).toBe(true)
  })

  it('refuses traversal, unknown skills and binary/absolute paths', () => {
    const userData = createUserData()
    expect(readSkillResource(userData, 'demo-skill', '../SKILL.md', 0, 500).ok).toBe(false)
    expect(readSkillResource(userData, 'demo-skill', '/etc/passwd', 0, 500).ok).toBe(false)
    expect(readSkillResource(userData, 'unknown', 'README.md', 0, 500).ok).toBe(false)
    expect(listSkillResources(userData, 'unknown')).toEqual([])
  })
})