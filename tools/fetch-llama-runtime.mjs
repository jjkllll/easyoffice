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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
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

/** Locate the executable inside the unpacked archive (releases may nest a folder). */
function findBinary(dir, want, depth = 0) {
  if (depth > 3 || !existsSync(dir)) return null
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir && name === want) return full
  }
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    const hit = findBinary(full, want, depth + 1)
    if (hit) return hit
  }
  return null
}

/** How long a stalled transfer may make no progress before the fetch gives up. */
const STALL_TIMEOUT_MS = 120_000

/**
 * Stream a release asset to disk. Buffering a 40 MB zip in memory is fine, but a
 * silent hang is not: with a stall timeout and periodic progress a network that
 * blocks github.com fails loudly instead of looking like a slow download.
 */
async function downloadWithProgress(url, outPath) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(STALL_TIMEOUT_MS * 5),
  })
  if (!response.ok || !response.body) fail(`HTTP ${response.status} for ${url}`)
  const total = Number(response.headers.get('content-length') ?? 0)
  const file = (await import('node:fs')).createWriteStream(outPath)
  const hash = createHash('sha256')
  let received = 0
  let lastAt = Date.now()
  let lastBytes = 0
  const watchdog = setInterval(() => {
    if (Date.now() - lastAt > STALL_TIMEOUT_MS) {
      console.error('fetch-llama-runtime: transfer stalled, giving up')
      process.exit(1)
    }
  }, 5_000)
  try {
    for await (const chunk of response.body) {
      const buf = Buffer.from(chunk)
      hash.update(buf)
      received += buf.length
      if (!file.write(buf)) await new Promise((resolve) => file.once('drain', resolve))
      if (Date.now() - lastAt >= 5_000) {
        const rate = (received - lastBytes) / ((Date.now() - lastAt) / 1000) / 1024 / 1024
        console.log(
          `     ${(received / 1024 / 1024).toFixed(1)}${total > 0 ? `/${(total / 1024 / 1024).toFixed(1)}` : ''} MB · ${rate.toFixed(1)} MB/s`,
        )
        lastAt = Date.now()
        lastBytes = received
      }
    }
  } finally {
    clearInterval(watchdog)
    await new Promise((resolve) => file.end(null, resolve))
  }
  return hash.digest()
}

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
  mkdirSync(target, { recursive: true })
  const archive = join(target, `download.${entry.archive}`)
  const bytes = await downloadWithProgress(entry.url, archive)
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
  if (!existsSync(binary)) {
    // nested release folder: flatten its contents into the target directory
    const found = findBinary(target, entry.binary)
    if (!found) fail(`${key}: ${entry.binary} missing after extraction`)
    const nested = dirname(found)
    if (nested !== target) {
      for (const name of readdirSync(nested)) renameSync(join(nested, name), join(target, name))
      rmSync(nested, { recursive: true, force: true })
    }
  }
  if (!existsSync(binary)) fail(`${key}: ${entry.binary} missing after extraction`)
  console.log(`ok   ${key}: ${entry.binary}`)
}
