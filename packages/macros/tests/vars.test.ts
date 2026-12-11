import { describe, expect, it } from 'vitest'
import { evaluateWhen, interpolateAll, interpolateString } from '../src/vars'

const scope = {
  inputs: { dir: 'C:/out' },
  file: { name: 'a.docx' },
  steps: { read: { data: [1, 2] } },
}

describe('interpolateString', () => {
  it('keeps the type of a whole-string placeholder', () => {
    expect(interpolateString('${steps.read.data}', scope).value).toEqual([1, 2])
  })
  it('splices text placeholders', () => {
    expect(interpolateString('out-${file.name}', scope).value).toBe('out-a.docx')
  })
  it('reports a dangling reference instead of emptying it', () => {
    const out = interpolateString('${file.gone}', scope)
    expect(out.missing).toEqual(['file.gone'])
  })
})

describe('interpolateAll', () => {
  it('walks arrays and objects and dedupes missing paths', () => {
    const out = interpolateAll({ a: '${nope}', b: ['${nope}', '${file.name}'] }, scope)
    expect(out.value).toEqual({ a: '${nope}', b: ['${nope}', 'a.docx'] })
    expect(out.missing).toEqual(['nope'])
  })
})

describe('evaluateWhen', () => {
  it('compares strings and numbers', () => {
    expect(evaluateWhen('${file.name} == "a.docx"', scope).value).toBe(true)
    expect(evaluateWhen('${steps.read.data} == "1,2"', scope).value).toBe(true)
    expect(evaluateWhen('${file.name} != "b.docx"', scope).value).toBe(true)
  })
  it('rejects a richer expression instead of guessing', () => {
    expect(evaluateWhen('${a} > 3', scope).error).toBeTruthy()
  })
})
