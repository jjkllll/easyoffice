#!/usr/bin/env node
/**
 * CI smoke for the bundled local-LLM runtime. Skipping is a success when the
 * binary was never fetched (a plain source build ships no llama.cpp); once it is
 * present, a runtime that cannot even print its version is a broken package.
 *
 * llama-server writes its version line to stderr, so both streams are read.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const key = `${process.platform}-${process.arch}`
const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
const binary = join(root, 'apps', 'shell', 'build', 'llama', key, exe)

if (!existsSync(binary)) {
  console.log(`check-llama-runtime: no runtime for ${key}, skipping (settings can download one)`)
  process.exit(0)
}

const result = spawnSync(binary, ['--version'], { timeout: 15000, encoding: 'utf8' })
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
const line = output
  .split('\n')
  .map((l) => l.trim())
  .find((l) => l.length > 0)
if (result.error || !line) {
  console.error(
    `check-llama-runtime: ${exe} failed to run: ${result.error?.message ?? 'no output'}`,
  )
  process.exit(1)
}
console.log(`check-llama-runtime: ok — ${line}`)
