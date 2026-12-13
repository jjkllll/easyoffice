#!/usr/bin/env node
/**
 * CI smoke for the bundled local-LLM runtime. Skipping is a success when the
 * binary was never fetched (a plain source build ships no llama.cpp); once it is
 * present, a runtime that cannot even print its version is a broken package.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const key = `${process.platform}-${process.arch}`
const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
const binary = join(root, 'apps', 'shell', 'build', 'llama', key, exe)

if (!existsSync(binary)) {
  console.log(`check-llama-runtime: no runtime for ${key}, skipping (settings will ask for a path)`)
  process.exit(0)
}

try {
  const version = execFileSync(binary, ['--version'], { timeout: 15000, encoding: 'utf8' })
  console.log(`check-llama-runtime: ok — ${version.split('\n')[0]?.trim()}`)
} catch (error) {
  console.error(`check-llama-runtime: ${exe} failed to run: ${error.message}`)
  process.exit(1)
}
