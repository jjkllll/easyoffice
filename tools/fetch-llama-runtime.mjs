#!/usr/bin/env node
/**
 * Download the pinned llama.cpp runtime into apps/shell/build/llama/<platform>-<arch>/,
 * so electron-builder can ship it as extraResources.
 *
 *   node tools/fetch-llama-runtime.mjs            # current platform
 *   node tools/fetch-llama-runtime.mjs --all      # every supported platform
 *
 * Integrity: tools/llama-runtime.json carries the sha256 of each release asset.
 * An empty digest is refused (the script prints the observed one so a maintainer
 * can commit it after a verified download) — an unchecked auto-download would be
 * exactly the supply-chain hole the local-model page is supposed to avoid.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = join(root, 'tools', 'llama-runtime.json')
const outRoot = join(root, 'apps', 'shell', 'build', 'llama')

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const wanted = process.argv.includes('--all')
  ? Object.keys(manifest.platforms)
  : [`${process.platform}-${process.arch}`]

function fail(message) {
  console.error(`fetch-llama-runtime: ${message}`)
  process.exit(1)
}

const digest = (buffer) => createHash('sha256').update(buffer).digest('hex')

for (const key of wanted) {
  const entry = manifest.platforms[key]
  if (!entry) {
    console.log(`skip ${key}: no pinned build`)
    continue
  }
  const target = join(outRoot, key)
  const binary = join(target, entry.binary)
  if (existsSync(binary)) {
    console.log(`ok   ${key}: already present`)
    continue
  }
  console.log(`get  ${key}: ${entry.url}`)
  const response = await fetch(entry.url, { redirect: 'follow' })
  if (!response.ok) fail(`${key}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const actual = digest(bytes)
  if (!entry.sha256) {
    fail(
      `${key}: no sha256 recorded in tools/llama-runtime.json.\n` +
        `     observed: ${actual}\n` +
        `     verify this matches the release page, then commit the digest.`,
    )
  }
  if (actual !== entry.sha256.toLowerCase()) {
    fail(`${key}: checksum mismatch (expected ${entry.sha256}, got ${actual})`)
  }

  mkdirSync(target, { recursive: true })
  const archive = join(target, `download.${entry.archive}`)
  writeFileSync(archive, bytes)
  try {
    if (entry.archive === 'zip') {
      execFileSync(
        process.platform === 'win32' ? 'powershell' : 'unzip',
        process.platform === 'win32'
          ? [
              '-NoProfile',
              '-Command',
              `Expand-Archive -Force -LiteralPath '${archive}' -DestinationPath '${target}'`,
            ]
          : ['-oq', archive, '-d', target],
        { stdio: 'inherit' },
      )
    } else {
      // tar handles .tar.gz on Windows 10+ as well as on macOS/Linux
      execFileSync('tar', ['-xzf', archive, '-C', target], { stdio: 'inherit' })
    }
  } finally {
    rmSync(archive, { force: true })
  }
  if (!existsSync(binary)) fail(`${key}: ${entry.binary} missing after extraction`)
  console.log(`ok   ${key}: ${entry.binary}`)
}
