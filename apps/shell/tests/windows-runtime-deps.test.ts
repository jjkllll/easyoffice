import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const shellRoot = resolve(import.meta.dirname, '..')
const repoRoot = resolve(shellRoot, '../..')
const manifest = JSON.parse(
  readFileSync(resolve(repoRoot, 'tools/windows-runtime-deps.json'), 'utf8'),
) as { target: string; dlls: string[] }

const configModule = { exports: {} as ReturnType<typeof require> }
runInNewContext(readFileSync(resolve(shellRoot, 'electron-builder.cjs'), 'utf8'), {
  module: configModule,
  __dirname: shellRoot,
  process: { platform: 'linux', arch: 'x64', env: {} },
  require: (id: string) => require(id),
})
const config = configModule.exports as {
  win: { extraResources: Array<{ from: string; to: string }> }
}

describe('Windows native runtime dependencies', () => {
  it('pins the DLLs needed by llama-server, sd-server and onnxruntime', () => {
    expect(manifest.target).toBe('apps/shell/build/win-runtime')
    for (const name of [
      'msvcp140.dll',
      'msvcp140_1.dll',
      'msvcp140_atomic_wait.dll',
      'msvcp140_codecvt_ids.dll',
      'vcruntime140.dll',
      'vcruntime140_1.dll',
      'vulkan-1.dll',
    ]) {
      expect(manifest.dlls).toContain(name)
    }
  })

  it('ships win-runtime only in the Windows installer and asserts it beforePack', () => {
    expect(config.win.extraResources).toContainEqual({
      from: 'build/win-runtime',
      to: 'win-runtime',
    })
    const source = readFileSync(resolve(shellRoot, 'electron-builder.cjs'), 'utf8')
    expect(source).toContain('assertWindowsRuntimeDeps()')
    expect(source).toContain('windows-runtime-deps.json')
    expect(existsSync(resolve(repoRoot, 'tools/stage-windows-runtime-deps.mjs'))).toBe(true)
    expect(existsSync(resolve(repoRoot, 'docs/windows-native-runtime-design.md'))).toBe(true)
  })
})
