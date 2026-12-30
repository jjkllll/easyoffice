#!/usr/bin/env node
/**
 * Stage the redistributable Windows runtime DLLs into apps/shell/build/win-runtime.
 *
 * Native runtimes (llama-server, sd-server, onnxruntime for matting) are MSVC
 * binaries. A clean Windows PC without the VC++ 2015-2022 redistributable kills
 * them at process start with 0xC0000135 (STATUS_DLL_NOT_FOUND) — the llama
 * Vulkan build additionally needs vulkan-1.dll. Shipping these DLLs and putting
 * the folder on the native child PATH removes that host prerequisite
 * (docs/windows-native-runtime-design.md).
 *
 *   node tools/stage-windows-runtime-deps.mjs
 *   node tools/stage-windows-runtime-deps.mjs --check
 *   node tools/stage-windows-runtime-deps.mjs --source "C:/Windows/System32"
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'tools', 'windows-runtime-deps.json'), 'utf8'))
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const sourceAt = args.indexOf('--source')
const sourceArg = sourceAt >= 0 ? (args[sourceAt + 1] ?? '') : ''
const targetDir = join(root, manifest.target)

function fail(message) {
  console.error('stage-windows-runtime-deps: ' + message)
  process.exit(1)
}

if (process.platform !== 'win32') {
  if (checkOnly) fail('Windows runtime DLLs must be staged on Windows')
  console.log('skip: Windows-only runtime dependencies')
  process.exit(0)
}

const wantArm64 = process.env.EASYOFFICE_WIN_ARM64 === '1'
if ((process.arch === 'arm64') !== wantArm64) {
  fail(
    'architecture mismatch: stage on a ' +
      (wantArm64 ? 'arm64' : 'x64') +
      ' Windows host (or pass --source with matching DLLs; System32 DLLs must match the package arch)',
  )
}

const systemDir = resolve(sourceArg || join(process.env.SystemRoot || 'C:\\Windows', 'System32'))
const electronVulkan = join(root, 'node_modules', 'electron', 'dist', 'vulkan-1.dll')

function present(path) {
  try {
    return existsSync(path) && statSync(path).size > 0
  } catch {
    return false
  }
}

if (!checkOnly) {
  mkdirSync(targetDir, { recursive: true })
  for (const name of manifest.dlls) {
    const target = join(targetDir, name)
    if (present(target)) {
      console.log('ok   ' + name)
      continue
    }
    const source =
      name.toLowerCase() === 'vulkan-1.dll' && present(electronVulkan)
        ? electronVulkan
        : join(systemDir, name)
    if (!present(source)) {
      fail('missing ' + name + ' in ' + systemDir + ' (and no Electron copy of vulkan-1.dll)')
    }
    copyFileSync(source, target)
    if (!present(target)) fail('copy failed for ' + name)
    console.log('copy ' + name + ' <- ' + source)
  }
}

for (const name of manifest.dlls) {
  if (!present(join(targetDir, name))) {
    fail(
      'missing staged DLL ' +
        join(targetDir, name) +
        ' (run node tools/stage-windows-runtime-deps.mjs)',
    )
  }
}
console.log('windows runtime deps verified: ' + manifest.dlls.length + ' files')
