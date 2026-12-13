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
  splitOps,
  addNode,
  cloneNode,
  removeNode,
  countLayers,
  moveNode,
  moveIntoGroup,
  moveOutOfGroup,
  updateNode,
  withMask,
  withoutMask,
  editsMask,
  maskAlphaFromCoverage,
  type LayerNode,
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

describe('canvas ops vs layer ops', () => {
  it('keeps geometry on the document and pixels on the layer', () => {
    const split = splitOps([
      { kind: 'crop', rect: { x: 0, y: 0, width: 10, height: 10 } },
      { kind: 'adjust', params: {} as never },
      { kind: 'rotate', turns: 1 },
      { kind: 'mark', strokes: [] },
      { kind: 'canvas', width: 10, height: 10, anchor: 'center', fill: '' },
    ])
    expect(split.docOps.map((op) => op.kind)).toEqual(['crop', 'rotate', 'canvas'])
    expect(split.layerOps.map((op) => op.kind)).toEqual(['adjust', 'mark'])
  })
})

describe('tree operations', () => {
  const names = (nodes: LayerNode[]): string[] => flattenLayers(nodes).map((l) => l.name)
  const tree = () => {
    const a = rasterLayer(picture, size, 'a')
    const b = rasterLayer(picture, size, 'b')
    const c = rasterLayer(picture, size, 'c')
    const group = groupLayer('组', [b, c])
    return { a, b, c, group, nodes: [a, group] }
  }

  it('adds on top by default and at an index when asked', () => {
    const { nodes } = tree()
    const top = rasterLayer(picture, size, 'top')
    expect(names(addNode(nodes, top))).toEqual(['a', 'b', 'c', 'top'])
    const bottom = rasterLayer(picture, size, 'bottom')
    expect(names(addNode(nodes, bottom, 0))).toEqual(['bottom', 'a', 'b', 'c'])
  })

  it('clones a group and its children with fresh ids', () => {
    const { group } = tree()
    const copy = cloneNode(group)
    expect(copy.kind).toBe('group')
    if (copy.kind !== 'group') return
    expect(copy.id).not.toBe(group.id)
    expect(copy.name).toBe('组 副本')
    expect(copy.children.map((child) => child.id)).not.toEqual(group.children.map((child) => child.id))
  })

  it('removes a nested node and leaves the rest intact', () => {
    const { nodes, c } = tree()
    expect(names(removeNode(nodes, c.id))).toEqual(['a', 'b'])
    expect(countLayers(nodes)).toBe(3)
  })

  it('moves a node up and down inside its own list', () => {
    const { nodes, a, group } = tree()
    // the list is bottom-first, so 'up' means a later index
    expect(moveNode(nodes, a.id, 'up').map((node) => node.id)).toEqual([group.id, a.id])
    expect(moveNode(nodes, group.id, 'down').map((node) => node.id)).toEqual([group.id, a.id])
    // already at the edge: unchanged
    expect(moveNode(nodes, group.id, 'up').map((node) => node.id)).toEqual([a.id, group.id])
    expect(moveNode(nodes, a.id, 'down').map((node) => node.id)).toEqual([a.id, group.id])
  })

  it('moves a layer into a group and back out again', () => {
    const { nodes, a, group } = tree()
    const inside = moveIntoGroup(nodes, a.id, group.id)
    expect(inside).toHaveLength(1)
    expect(names(inside)).toEqual(['b', 'c', 'a'])
    const outside = moveOutOfGroup(inside, a.id)
    expect(names(outside)).toEqual(['b', 'c', 'a'])
    expect(outside.map((node) => node.id)).toEqual([group.id, a.id])
  })

  it('refuses to move a group into itself', () => {
    const { nodes, group } = tree()
    expect(names(moveIntoGroup(nodes, group.id, group.id))).toEqual(['a', 'b', 'c'])
  })

  it('patches one node property without touching the others', () => {
    const { nodes, b } = tree()
    const patched = updateNode(nodes, b.id, { opacity: 0.5, blend: 'multiply' })
    const hit = findNode(patched, b.id)
    expect(hit?.opacity).toBe(0.5)
    expect(hit?.kind === 'raster' ? hit.blend : null).toBe('multiply')
    expect(findNode(nodes, b.id)?.opacity).toBe(1)
  })
})

describe('mask helpers', () => {
  const layer = () => rasterLayer(picture, size, 'a')

  it('gives a layer a white mask and starts editing it', () => {
    const withOne = withMask(layer())
    expect(withOne.mask?.enabled).toBe(true)
    expect(withOne.editTarget).toBe('mask')
    expect([...(withOne.mask?.alpha ?? [])].every((value) => value === 255)).toBe(true)
  })

  it('keeps an existing mask instead of replacing the painter’s work', () => {
    const once = withMask(layer())
    const painted = { ...once, mask: { ...once.mask!, alpha: new Uint8Array(once.mask!.alpha.length) } }
    expect(withMask(painted)).toBe(painted)
  })

  it('drops the mask and goes back to the pixels', () => {
    const withOne = withMask(layer())
    const without = withoutMask(withOne)
    expect(without.mask).toBeNull()
    expect(without.editTarget).toBe('pixels')
  })

  it('knows when a layer paints into its mask', () => {
    expect(editsMask(layer())).toBe(false)
    expect(editsMask(withMask(layer()))).toBe(true)
    expect(editsMask({ ...withMask(layer()), editTarget: 'pixels' })).toBe(false)
    expect(editsMask(null)).toBe(false)
  })

  it('reveals only the covered pixels when a stroke paints the mask', () => {
    // a 3x1 mask with a stroke covering the middle pixel only
    const alpha = maskAlphaFromCoverage(3, 1, (x) => x === 1, new Uint8Array([0, 0, 0]))
    expect([...alpha]).toEqual([0, 255, 0])
  })

  it('leaves the base mask alone where the stroke does not reach', () => {
    const alpha = maskAlphaFromCoverage(2, 1, (x) => x === 0, new Uint8Array([7, 9]))
    expect([...alpha]).toEqual([255, 9])
  })
})
