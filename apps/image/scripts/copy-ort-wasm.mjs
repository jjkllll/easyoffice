/**
 * onnxruntime-web ships its wasm inside the package, and its `exports` map does
 * not expose that path, so Vite cannot bundle it with `?url`. Copy the two files
 * the wasm-only build loads into the renderer's public folder instead; the loader
 * then fetches them from the app's own origin (no CDN: it has to work offline).
 */
import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const app = join(here, '..')
const from = join(app, '..', '..', 'node_modules', 'onnxruntime-web', 'dist')
const to = join(app, 'src', 'renderer', 'public', 'ort')

// the webgpu build loads the jsep flavour of the runtime
const files = ['ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.mjs']
mkdirSync(to, { recursive: true })
for (const file of files) {
  const source = join(from, file)
  if (!existsSync(source)) {
    console.error(`missing ${source}: run npm install first`)
    process.exit(1)
  }
  copyFileSync(source, join(to, file))
  console.log(`copied ${file}`)
}