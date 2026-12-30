import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clampCommandTimeout, resolveLocalCommandCwd, runLocalCommand, validateLocalCommand } from '../src/main/local-command'

let dirs: string[] = []
function tempWork(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-cmd-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

const node = `"${process.execPath}"`

describe('local command validation', () => {
  it('accepts non-empty commands and rejects empty/oversized ones', () => {
    expect(validateLocalCommand('echo hi')).toEqual({ ok: true, command: 'echo hi' })
    expect(validateLocalCommand('   ').ok).toBe(false)
    expect(validateLocalCommand('x'.repeat(3000)).ok).toBe(false)
    expect(validateLocalCommand(42).ok).toBe(false)
  })

  it('keeps cwd inside the work folder', () => {
    const work = tempWork()
    expect(resolveLocalCommandCwd(work, undefined).ok).toBe(true)
    expect(resolveLocalCommandCwd(work, 'sub/dir').ok).toBe(true)
    expect(resolveLocalCommandCwd(work, '../escape').ok).toBe(false)
    expect(resolveLocalCommandCwd(work, 'C:/Windows').ok).toBe(false)
    expect(resolveLocalCommandCwd(work, '/etc').ok).toBe(false)
  })
})

describe('local command runner', () => {
  it('runs a command in the work folder and reports exit code 0', async () => {
    const work = tempWork()
    const result = await runLocalCommand(`${node} -e "console.log('cmd-ok')"`, { cwd: work, timeoutMs: 5000 })
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('cmd-ok')
    expect(result.cwd).toBe(resolve(work))
  })

  it('reports a non-zero exit code as failure', async () => {
    const work = tempWork()
    const result = await runLocalCommand(`${node} -e "process.stderr.write('bad'); process.exit(3)"`, { cwd: work, timeoutMs: 5000 })
    expect(result.ok).toBe(false)
    expect(result.exitCode).toBe(3)
    expect(result.output).toContain('bad')
  })

  it('kills a long command on timeout and caps output', async () => {
    const work = tempWork()
    const timed = await runLocalCommand(`${node} -e "setTimeout(()=>{}, 5000)"`, { cwd: work, timeoutMs: 1000 })
    expect(timed.ok).toBe(false)
    expect(timed.timedOut).toBe(true)
    // long output must NOT kill the command (installs/builds are verbose); the
    // head and the late tail (where errors usually are) are kept.
    const big = await runLocalCommand(
      `${node} -e "process.stdout.write('x'.repeat(40000)); process.stderr.write('LAST-ERR')"`,
      { cwd: work, timeoutMs: 5000 },
    )
    expect(big.ok).toBe(true)
    expect(big.exitCode).toBe(0)
    expect(big.truncated).toBe(true)
    expect((big.output ?? '').length).toBeLessThanOrEqual(20000)
    expect(big.output).toContain('LAST-ERR')
    expect(big.output).toContain('[output truncated')
  }, 15000)

  it('allows longer timeouts for installs and can operate outside the work folder by absolute path', async () => {
    expect(clampCommandTimeout(undefined)).toBe(120_000)
    expect(clampCommandTimeout(999_999)).toBe(600_000)
    const work = tempWork()
    const target = join(tempWork(), 'project')
    const script = `const fs=require('fs');fs.mkdirSync(${JSON.stringify(target)},{recursive:true});fs.writeFileSync(${JSON.stringify(join(target, 'installed.txt'))},'ok')`
    const result = await runLocalCommand(`${node} -e ${JSON.stringify(script)}`, { cwd: work, timeoutMs: 5000 })
    expect(result.ok).toBe(true)
    expect(existsSync(join(target, 'installed.txt'))).toBe(true)
    expect(readFileSync(join(target, 'installed.txt'), 'utf8')).toBe('ok')
  }, 15000)
})