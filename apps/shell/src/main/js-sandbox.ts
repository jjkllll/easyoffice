import { runInNewContext } from 'node:vm'

export interface RunJsResult {
  ok: boolean
  output?: string
  error?: string
}

const MAX_CODE_CHARS = 20_000
const MAX_INPUT_CHARS = 200_000
const MAX_OUTPUT_CHARS = 20_000
const TIMEOUT_MS = 2_000

/**
 * Run a small data-processing function over JSON input in a fresh V8 context
 * with no fs/network/process globals and a hard timeout. The code is model-
 * written; this computes and validates data, it is not a hostile-code
 * security sandbox (Node's vm is not a security boundary).
 */
export function runSandboxedJs(code: unknown, input: unknown, timeoutMs = TIMEOUT_MS): RunJsResult {
  if (typeof code !== 'string' || !code.trim()) return { ok: false, error: 'code must not be empty' }
  if (code.length > MAX_CODE_CHARS) return { ok: false, error: 'code is too long' }
  let inputJson: string
  try {
    inputJson = JSON.stringify(input ?? null)
  } catch {
    return { ok: false, error: 'input must be JSON-serializable' }
  }
  if (inputJson === undefined) return { ok: false, error: 'input must be JSON-serializable' }
  if (inputJson.length > MAX_INPUT_CHARS) return { ok: false, error: 'input is too large' }
  // Parse the input literal now, and inline the JSON text as a literal argument
  // so the timer covers the user function body too, not only script creation.
  try {
    JSON.parse(inputJson)
  } catch {
    return { ok: false, error: 'input could not be parsed as JSON' }
  }
  const script = `(function(input){\n"use strict";\n${code}\n})(${inputJson})`
  try {
    const result = runInNewContext(script, Object.create(null), { timeout: timeoutMs, displayErrors: false })
    const serialized = JSON.stringify(result ?? null)
    if (serialized === undefined) return { ok: false, error: 'return a JSON-serializable value' }
    return { ok: true, output: serialized.slice(0, MAX_OUTPUT_CHARS) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message.slice(0, 1000) }
  }
}