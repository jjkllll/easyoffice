import { net, protocol } from 'electron'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DOCX_MEDIA_SCHEME_PRIVILEGE,
  SLIDE_MEDIA_SCHEME_PRIVILEGE,
  RENDERER_SCHEME,
  RENDERER_SCHEME_PRIVILEGE,
  resolveGeneratedImageFile,
  resolveRendererFile,
} from './renderer-scheme'

/** Before app ready; a process may call registerSchemesAsPrivileged only once,
 * so hosts that register other schemes spread RENDERER_SCHEME_PRIVILEGE into
 * their own list instead. */
export function registerRendererScheme(): void {
  protocol.registerSchemesAsPrivileged([
    RENDERER_SCHEME_PRIVILEGE,
    DOCX_MEDIA_SCHEME_PRIVILEGE,
    SLIDE_MEDIA_SCHEME_PRIVILEGE,
  ])
}

/** The types a renderer module needs Chromium to know about explicitly. */
const contentTypes = new Map([
  ['.wasm', 'application/wasm'],
  ['.mjs', 'text/javascript'],
  ['.json', 'application/json'],
])

/** After app ready: serve each module's built renderer directory. */
export function installRendererProtocol(roots: Record<string, string>): void {
  const table = new Map(Object.entries(roots))
  protocol.handle(RENDERER_SCHEME, (request) => {
    // AI-generated images arrive as file:// URLs from the local store; the
    // renderer asks for them on its own origin instead.
    const generated = resolveGeneratedImageFile(request.url)
    const file = generated ?? resolveRendererFile(table, request.url)
    if (!file) return new Response(null, { status: 404 })
    return (
      net
        .fetch(pathToFileURL(file).toString())
        // WebAssembly.instantiateStreaming refuses a wasm body without this type,
        // and ononnxruntime's wasm build asks for exactly that: without it the
        // cutout engine never initialises in the packaged app
        .then((response) => {
          const type = contentTypes.get(extname(file).toLowerCase())
          if (!type || response.headers.get('content-type') === type) return response
          const headers = new Headers(response.headers)
          headers.set('content-type', type)
          return new Response(response.body, { status: response.status, headers })
        })
        .catch(() => new Response(null, { status: 404 }))
    )
  })
}
