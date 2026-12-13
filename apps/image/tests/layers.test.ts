import { describe, expect, it } from 'vitest'
import {
  BLEND_MODES,
  applyMaskToPixels,
  blendToComposite,
  clampOpacity,
  createMask,
  editAllowed,
  findNode,
  flattenLayers,
  groupLayer,
  nodeVisible,
  paintableLayers,
  rasterLayer,
  replaceNode,
} from '../src/renderer/src/layers'

/**
 * The layer tree's pure rules: what paints, in which order, whether an edit is
 * allowed, and how a mask eats alpha. Drawing itself needs a canvas and is
 * covered on a real machine; these are the decisions a wrong answer breaks.
 */
const picture = { width: 100, height: 50 } as unknown as CanvasImageSource
const size = { width: 100, height: 50 }

describe('blend modes', () => {
  it('maps every mode to a canvas composite operation', () => {
    for (const mode of BLEND_MODES) {
      const mapped = blendToComposite(mode)
      expect(typeof mapped).toBe('string')
      expect(mapped.length).toBeGreaterThan(0)
    }
    expect(blendToComposite('normal')).toBe('source-over')
    expect(blendToComposite('multiply')).toBe('multiply')
    expect(blendToComposite('add')).toBe('lighter')
  })
})

describe('opacity', () => {
  it('clamps outside 0..1 and treats junk as fully opaque', () => {
    expect(clampOpacity(0.4)).toBe(0.4)
    expect(clampOpacity(-1)).toBe(0)
    expect(clampOpacity(3)).toBe(1)
    expect(clampOpacity(Number.NaN)).toBe(1)
  })
})

describe('what paints', () => {
  it('skips hidden nodes and fully transparent ones', () => {
    const layer = rasterLayer(picture, size, 'a')
    expect(nodeVisible(layer)).toBe(true)
    expect(nodeVisible({ ...layer, visible: false })).toBe(false)
    expect(nodeVisible({ ...layer, opacity: 0 })).toBe(false)
  })

  it('a hidden group hides its children', () => {
    const inner = rasterLayer(picture, size, 'inner')
    const group = groupLayer('组', [inner])
    expect(paintableLayers([group])).toEqual([inner])
    expect(paintableLayers([{ ...group, visible: false }])).toEqual([])
  })

  it('paints bottom first and inside-out for groups', () => {
    const bottom = rasterLayer(picture, size, 'bottom')
    const inner = rasterLayer(picture, size, 'inner')
    const top = rasterLayer(picture, size, 'top')
    const nodes = [bottom, groupLayer('组', [inner]), top]
    expect(paintableLayers(nodes).map((layer) => layer.name)).toEqual(['bottom', 'inner', 'top'])
    expect(flattenLayers(nodes).map((layer) => layer.name)).toEqual(['bottom', 'inner', 'top'])
  })
})

describe('finding and patching nodes', () => {
  it('finds a layer nested in a group', () => {
    const inner = rasterLayer(picture, size, 'inner')
    const nodes = [groupLayer('组', [inner])]
    expect(findNode(nodes, inner.id)?.name).toBe('inner')
    expect(findNode(nodes, 'nope')).toBeNull()
  })

  it('replaces one node without mutating the tree', () => {
    const inner = rasterLayer(picture, size, 'inner')
    const nodes = [groupLayer('组', [inner])]
    const renamed = replaceNode(nodes, inner.id, (node) => ({ ...node, name: '改过' }))
    expect(findNode(renamed, inner.id)?.name).toBe('改过')
    expect(findNode(nodes, inner.id)?.name).toBe('inner')
  })
})

describe('locks', () => {
  it('all blocks every edit kind', () => {
    const layer = { ...rasterLayer(picture, size, 'a'), locked: 'all' as const }
    expect(editAllowed(layer, 'paint')).toBe(false)
    expect(editAllowed(layer, 'transform')).toBe(false)
    expect(editAllowed(layer, 'alpha')).toBe(false)
  })

  it('position blocks transforms only', () => {
    const layer = { ...rasterLayer(picture, size, 'a'), locked: 'position' as const }
    expect(editAllowed(layer, 'paint')).toBe(true)
    expect(editAllowed(layer, 'transform')).toBe(false)
  })

  it('alpha blocks alpha-only edits but allows painting', () => {
    const layer = { ...rasterLayer(picture, size, 'a'), locked: 'alpha' as const }
    expect(editAllowed(layer, 'paint')).toBe(true)
    expect(editAllowed(layer, 'alpha')).toBe(false)
  })
})

describe('masks', () => {
  it('creates a fully opaque mask of the picture size', () => {
    const mask = createMask({ width: 4, height: 3 })
    expect(mask.width).toBe(4)
    expect(mask.height).toBe(3)
    expect(mask.alpha).toHaveLength(12)
    expect([...mask.alpha].every((value) => value === 255)).toBe(true)
  })

  it('multiplies alpha where the mask is dark and leaves the rest alone', () => {
    // two pixels: the first is fully visible, the second half masked
    const pixels = new Uint8ClampedArray([10, 20, 30, 200, 10, 20, 30, 200])
    const mask = { alpha: new Uint8Array([255, 128]), width: 2, height: 1, enabled: true }
    applyMaskToPixels(pixels, mask)
    expect(pixels[3]).toBe(200)
    expect(pixels[7]).toBe(100)
  })

  it('a fully black mask hides everything', () => {
    const pixels = new Uint8ClampedArray([1, 2, 3, 255, 1, 2, 3, 255])
    applyMaskToPixels(pixels, { alpha: new Uint8Array([0, 0]), width: 2, height: 1, enabled: true })
    expect([...pixels]).toEqual([1, 2, 3, 0, 1, 2, 3, 0])
  })
})
