#!/usr/bin/env node
/**
 * zip/unzip shims for hosts without them (Windows). The e2e specs shell out to
 * the system tools with POSIX flags; playwright.config.ts puts this folder on
 * PATH on win32, so the same specs run unchanged. Only the flags the suite uses
 * are implemented, plus a tolerant path normaliser (Windows shells hand over
 * backslashes).
 */
import JSZip from 'jszip'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const [mode, ...argv] = process.argv.slice(2)

function normalise(entry) {
  return entry.replace(/\+/g, '/').replace(/^'|'$/g, '')
}

function walk(dir, base, zip) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name)
    if (e.isDirectory()) walk(full, base, zip)
    else zip.file(relative(base, full).split('\\').join('/'), readFileSync(full))
  }
}

async function main() {
  if (mode === 'unzip') {
    const printable = argv.includes('-p')
    const list = argv.includes('-l')
    const rest = argv.filter((a) => !a.startsWith('-'))
    const file = resolve(rest[0])
    const zip = await JSZip.loadAsync(readFileSync(file))
    if (list) {
      for (const name of Object.keys(zip.files)) console.log(name)
      return
    }
    if (printable) {
      const entry = normalise(rest[1])
      const found = zip.file(entry) ?? zip.file(entry.replace(/\\/g, ''))
      if (!found) {
        console.error(`unzip: ${entry} not found in ${file}`)
        process.exit(1)
      }
      process.stdout.write(await found.async('nodebuffer'))
      return
    }
    console.error('unzip shim: only -p and -l are implemented')
    process.exit(2)
  }

  if (mode === 'zip') {
    const rest = argv.filter((a) => !a.startsWith('-'))
    const out = resolve(rest[0])
    const target = resolve(rest[1] ?? '.')
    const zip = new JSZip()
    if (statSync(target).isDirectory()) walk(target, target, zip)
    else zip.file(relative(process.cwd(), target).split('\\').join('/'), readFileSync(target))
    writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
    return
  }

  console.error('usage: zip-cli.mjs zip <out> <dir> | unzip -p|-l <file> [entry]')
  process.exit(2)
}

main().catch((error) => {
  console.error(String(error))
  process.exit(1)
})
