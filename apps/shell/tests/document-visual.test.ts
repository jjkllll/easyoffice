import { describe, expect, it } from 'vitest'
import { parsePageSelection } from '../src/main/document-visual'

describe('document page selection', () => {
  it('parses ranges, single pages and caps the count', () => {
    expect(parsePageSelection(undefined, 5, 3)).toEqual([1, 2, 3])
    expect(parsePageSelection('1-3,5', 6)).toEqual([1, 2, 3, 5])
    expect(parsePageSelection('2,2,4', 5)).toEqual([2, 4])
    expect(parsePageSelection('1-10', 4, 2)).toEqual([1, 2])
    expect(parsePageSelection('', 0)).toEqual([])
  })

  it('rejects out-of-range or malformed specs', () => {
    expect(() => parsePageSelection('9', 3)).toThrow('invalid page number')
    expect(() => parsePageSelection('3-1', 3)).toThrow('invalid page range')
    expect(() => parsePageSelection('abc', 3)).toThrow('invalid page number')
    expect(parsePageSelection('1-2', 3, 99)).toEqual([1, 2])
  })
})