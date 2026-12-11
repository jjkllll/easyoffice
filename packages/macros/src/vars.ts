/**
 * Variable interpolation for macro steps: `${inputs.dir}`, `${file.name}`,
 * `${steps.read.data[0].path}`. A dangling reference is a validation error, not
 * an empty string, so a typo cannot silently point a step at the wrong target.
 */

export interface InterpolationResult<T> {
  value: T
  missing: string[]
}

const WHOLE = /^\$\{([^}]+)\}$/

/** Resolve a dot/bracket path in a plain object; undefined when any hop is missing. */
export function resolvePath(scope: unknown, path: string): unknown {
  let current: unknown = scope
  for (const part of path.split('.')) {
    const segments = part.match(/[^[\]]+/g)
    if (!segments) return undefined
    for (const segment of segments) {
      if (current === null || typeof current !== 'object') return undefined
      current = (current as Record<string, unknown>)[segment]
      if (current === undefined) return undefined
    }
  }
  return current
}

/** Interpolate one string; a whole-string placeholder keeps the value's type. */
export function interpolateString(
  text: string,
  scope: unknown,
): { value: unknown; missing: string[] } {
  const whole = WHOLE.exec(text)
  if (whole) {
    const value = resolvePath(scope, whole[1]!.trim())
    return value === undefined
      ? { value: text, missing: [whole[1]!.trim()] }
      : { value, missing: [] }
  }
  const missing: string[] = []
  const value = text.replace(/\$\{([^}]+)\}/g, (_match, path: string) => {
    const resolved = resolvePath(scope, path.trim())
    if (resolved === undefined) {
      missing.push(path.trim())
      return _match
    }
    return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
  })
  return { value, missing }
}

/** Deep interpolation over a JSON value (arrays/objects), collecting every dangling reference. */
export function interpolateAll<T>(input: T, scope: unknown): InterpolationResult<T> {
  const missing: string[] = []
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const result = interpolateString(value, scope)
      missing.push(...result.missing)
      return result.value
    }
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(value as Record<string, unknown>))
        out[key] = walk(child)
      return out
    }
    return value
  }
  const value = walk(input) as T
  return { value, missing: [...new Set(missing)] }
}

/**
 * The only condition form supported by `step.when`: `${path} == "literal"`
 * (or `!=`). Anything richer belongs in the capability itself, not a DSL.
 */
export function evaluateWhen(
  expression: string,
  scope: unknown,
): { value: boolean; error?: string } {
  const match = /^\s*\$\{([^}]+)\}\s*(==|!=)\s*(?:"([^"]*)"|'([^']*)'|(-?[\d.]+))\s*$/.exec(
    expression,
  )
  if (!match) return { value: false, error: `unsupported condition: ${expression}` }
  const resolved = resolvePath(scope, match[1]!.trim())
  const expected = match[3] ?? match[4] ?? Number(match[5])
  const equal = resolved === expected || String(resolved) === String(expected)
  return { value: match[2] === '==' ? equal : !equal }
}
