#!/usr/bin/env node
/**
 * Stage the two models the main installer ships (u2netp matting + one default
 * speech model) into apps/shell/build/models from the current EasyOffice
 * userData (or --source <userData dir>). Every copied file is verified against
 * tools/bundled-models.json (size + sha256); extra files are never copied.
 *
 *   node tools/stage-bundled-models.mjs
 *   node tools/stage-bundled-models.mjs --source "C:/Users/me/AppData/Roaming/EasyOffice"
 *   node tools/stage-bundled-models.mjs --check
 *
 * The staged tree is gitignored build input; electron-builder asserts it with
 * the same manifest at beforePack time (docs/bundled-models-design.md).
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'tools', 'bundled-models.json'), 'utf8'))
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const sourceAt = args.indexOf('--source')
const sourceArg = sourceAt >= 0 ? (args[sourceAt + 1] ?? '') : ''

function defaultSourceRoot() {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'EasyOffice')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'EasyOffice')
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'EasyOffice')
}

const sourceRoot = resolve(sourceArg || defaultSourceRoot())
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const fail = (message) => {
  console.error('stage-bundled-models: ' + message)
  process.exit(1)
}

const entries = [
  {
    label: 'matting/' + manifest.matting.id,
    source: join(sourceRoot, manifest.matting.source),
    target: join(root, manifest.matting.target),
    bytes: manifest.matting.bytes,
    sha256: manifest.matting.sha256,
    urls: manifest.matting.urls ?? [],
  },
  ...manifest.voice.files.map((file) => ({
    label: 'voice/' + manifest.voice.id + '/' + file.name,
    source: join(sourceRoot, manifest.voice.sourceDir, file.name),
    target: join(root, manifest.voice.targetDir, file.name),
    bytes: file.bytes,
    sha256: file.sha256,
    urls: file.urls ?? [],
  })),
]

function valid(path, entry) {
  try {
    if (!existsSync(path) || statSync(path).size !== entry.bytes) return false
    return sha256(path) === entry.sha256
  } catch {
    return false
  }
}

async function download(url, target) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60_000),
  })
  if (!response.ok || !response.body) throw new Error('HTTP ' + response.status)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(target))
}

if (!checkOnly) {
  for (const entry of entries) {
    if (valid(entry.target, entry)) {
      console.log('ok   ' + entry.label)
      continue
    }
    if (existsSync(entry.source)) {
      if (!valid(entry.source, entry)) {
        fail('source ' + entry.source + ' does not match tools/bundled-models.json (size/sha256)')
      }
      mkdirSync(dirname(entry.target), { recursive: true })
      copyFileSync(entry.source, entry.target)
      if (!valid(entry.target, entry)) fail('copied ' + entry.label + ' failed verification')
      console.log('copy ' + entry.label)
      continue
    }
    let lastError = 'no source and no pinned URL'
    let done = false
    const temp = entry.target + '.download'
    for (const url of entry.urls) {
      try {
        console.log('get  ' + entry.label + ' <- ' + url)
        mkdirSync(dirname(entry.target), { recursive: true })
        rmSync(temp, { force: true })
        await download(url, temp)
        if (!valid(temp, entry)) {
          rmSync(temp, { force: true })
          throw new Error('download did not match pinned size/sha256')
        }
        rmSync(entry.target, { force: true })
        renameSync(temp, entry.target)
        done = true
        break
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        rmSync(temp, { force: true })
      }
    }
    if (!done) {
      fail(
        'cannot stage ' +
          entry.label +
          ': ' +
          lastError +
          ' (copy it from an installed EasyOffice with --source <userData dir>, or retry with network access)',
      )
    }
  }
  // Drop stray files from the staged voice folder (partial .part, old weights).
  const voiceDir = join(root, manifest.voice.targetDir)
  if (existsSync(voiceDir)) {
    const expected = new Set(manifest.voice.files.map((file) => file.name))
    for (const name of readdirSync(voiceDir)) {
      if (!expected.has(name)) rmSync(join(voiceDir, name), { recursive: true, force: true })
    }
  }
}

for (const entry of entries) {
  if (!valid(entry.target, entry)) {
    fail(
      'pinned model missing or changed: ' +
        entry.target +
        ' (run "node tools/stage-bundled-models.mjs")',
    )
  }
}
console.log('bundled models verified: ' + entries.length + ' files')
