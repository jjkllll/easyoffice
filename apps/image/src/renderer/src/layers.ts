/**
 * Layers: the document as an ordered tree of raster layers and groups.
 *
 * A raster layer is a picture plus its own op stack, opacity, blend mode and
 * optional alpha mask; a group only composites its children. Canvas-level ops
 * (crop / rotate / canvas size) stay on the document and apply to the composite,
 * so opening a file and editing it behaves exactly as before there is one layer.
 *
 * The pure half (order, visibility clamping, blend mapping, mask maths) is kept
 * free of the DOM so it can be tested in Node; the drawing half takes canvases.
 */
import { renderOps, type RenderOptions } from './render'
import type { Op, Size } from './document'

export type LayerLock = 'none' | 'all' | 'position' | 'alpha'

/** The canvas blend modes the editor offers (the ones with a 2D equivalent). */
export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'add',
  'difference',
] as const
export type BlendMode = (typeof BLEND_MODES)[number]

const CANVAS_BLEND: Record<BlendMode, GlobalCompositeOperation> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  add: 'lighter',
  difference: 'difference',
}

export function blendToComposite(blend: BlendMode): GlobalCompositeOperation {
  return CANVAS_BLEND[blend] ?? 'source-over'
}

/** A layer's own alpha channel, full size of the picture. 0 hides a pixel. */
export interface LayerMask {
  alpha: Uint8Array
  width: number
  height: number
  enabled: boolean
}

export interface RasterLayer {
  kind: 'raster'
  id: string
  name: string
  visible: boolean
  locked: LayerLock
  opacity: number
  blend: BlendMode
  source: CanvasImageSource
  sourceSize: Size
  /** layer-local ops: adjust / filter / mark / cutout / aiCutout */
  ops: Op[]
  mask: LayerMask | null
  /** whether the mask moves with the pixels (Photoshop's chain link) */
  maskLinked: boolean
  /** which of the two is being edited */
  editTarget: 'pixels' | 'mask'
}

export interface LayerGroup {
  kind: 'group'
  id: string
  name: string
  visible: boolean
  locked: LayerLock
  opacity: number
  blend: BlendMode
  collapsed: boolean
  /** bottom first, like the panel reads */
  children: LayerNode[]
}

export type LayerNode = RasterLayer | LayerGroup

export interface LayerDoc {
  size: Size
  /** recorded from the new-canvas dialog; never changes the pixels on export */
  dpi: number
  nodes: LayerNode[]
  activeId: string
  /** canvas-level ops applied after compositing */
  docOps: Op[]
  /** reserved: the marquee a region generator will paint into */
  selection: { x: number; y: number; width: number; height: number } | null
}

let nextLayerId = 1

/** A new id: stable across renders, unique per session. */
export function newLayerId(): string {
  return `layer-${nextLayerId++}`
}

export function rasterLayer(
  source: CanvasImageSource,
  sourceSize: Size,
  name: string,
  ops: Op[] = [],
): RasterLayer {
  return {
    kind: 'raster',
    id: newLayerId(),
    name,
    visible: true,
    locked: 'none',
    opacity: 1,
    blend: 'normal',
    source,
    sourceSize: { ...sourceSize },
    ops,
    mask: null,
    maskLinked: true,
    editTarget: 'pixels',
  }
}

export function groupLayer(name: string, children: LayerNode[] = []): LayerGroup {
  return {
    kind: 'group',
    id: newLayerId(),
    name,
    visible: true,
    locked: 'none',
    opacity: 1,
    blend: 'normal',
    collapsed: false,
    children,
  }
}

/** 0..1, clamped: a slider or an AI call can hand us anything. */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
}

/** Whether this node contributes pixels at all (hidden nodes are skipped). */
export function nodeVisible(node: LayerNode): boolean {
  return node.visible === true && clampOpacity(node.opacity) > 0
}

/** Every raster layer under `nodes`, bottom first, hidden branches included. */
export function flattenLayers(nodes: readonly LayerNode[]): RasterLayer[] {
  const out: RasterLayer[] = []
  const walk = (list: readonly LayerNode[]): void => {
    for (const node of list) {
      if (node.kind === 'group') walk(node.children)
      else out.push(node)
    }
  }
  walk(nodes)
  return out
}

/** Layers that actually paint, bottom first (a hidden group hides its children). */
export function paintableLayers(nodes: readonly LayerNode[]): RasterLayer[] {
  const out: RasterLayer[] = []
  const walk = (list: readonly LayerNode[]): void => {
    for (const node of list) {
      if (!nodeVisible(node)) continue
      if (node.kind === 'group') walk(node.children)
      else out.push(node)
    }
  }
  walk(nodes)
  return out
}

/** Find a node anywhere in the tree. */
export function findNode(nodes: readonly LayerNode[], id: string): LayerNode | null {
  for (const node of nodes) {
    if (node.id === id) return node
    if (node.kind === 'group') {
      const hit = findNode(node.children, id)
      if (hit) return hit
    }
  }
  return null
}

/** Replace one node (by id) in a tree, returning a new tree. */
export function replaceNode(
  nodes: readonly LayerNode[],
  id: string,
  patch: (node: LayerNode) => LayerNode,
): LayerNode[] {
  return nodes.map((node) => {
    if (node.id === id) return patch(node)
    if (node.kind === 'group') {
      return { ...node, children: replaceNode(node.children, id, patch) }
    }
    return node
  })
}

/**
 * A locked layer refuses edits: drawing, sliders and moving all go through this.
 * 'position' only blocks transforms, 'alpha' only blocks painting outside the
 * existing pixels — the caller says which kind of edit it is.
 */
export function editAllowed(
  node: LayerNode,
  kind: 'paint' | 'transform' | 'alpha' = 'paint',
): boolean {
  if (node.locked === 'none') return true
  if (node.locked === 'all') return false
  if (node.locked === 'position') return kind !== 'transform'
  // 'alpha': painting is allowed, but only where the layer already has pixels
  return kind !== 'alpha'
}

/** Bytes a mask needs for a size, and a fresh fully-opaque one. */
export function createMask(size: Size, alpha = 255): LayerMask {
  const width = Math.max(1, Math.round(size.width))
  const height = Math.max(1, Math.round(size.height))
  const bytes = new Uint8Array(width * height)
  bytes.fill(Math.min(255, Math.max(0, alpha)))
  return { alpha: bytes, width, height, enabled: true }
}

/**
 * Multiply a layer's pixels by its mask: what the canvas does with
 * `destination-in`, expressed on plain arrays so the rule is testable.
 */
export function applyMaskToPixels(pixels: Uint8ClampedArray, mask: LayerMask): void {
  const total = Math.min(pixels.length / 4, mask.alpha.length)
  for (let i = 0; i < total; i++) {
    const factor = mask.alpha[i]! / 255
    if (factor === 1) continue
    pixels[i * 4 + 3] = Math.round(pixels[i * 4 + 3]! * factor)
  }
}

/** The document's layer tree painted into one canvas, at `scale`. */
export function renderDocument(doc: LayerDoc, options: RenderOptions = {}): HTMLCanvasElement {
  const scale = options.scale ?? 1
  const composite = createCanvas(doc.size.width * scale, doc.size.height * scale)
  const ctx = composite.getContext('2d')
  if (!ctx) throw new Error('the canvas has no 2D context')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  paintNodes(ctx, doc.nodes, scale)
  // canvas-level ops (crop / rotate / resize …) act on the composite
  return doc.docOps.length > 0 ? renderOps(composite, doc.size, doc.docOps, options) : composite
}

function paintNodes(
  ctx: CanvasRenderingContext2D,
  nodes: readonly LayerNode[],
  scale: number,
): void {
  for (const node of nodes) {
    if (!nodeVisible(node)) continue
    const paint = node.kind === 'group' ? groupCanvas(node, scale) : layerCanvas(node, scale)
    if (!paint) continue
    ctx.save()
    ctx.globalAlpha = clampOpacity(node.opacity)
    ctx.globalCompositeOperation = blendToComposite(node.blend)
    ctx.drawImage(paint, 0, 0)
    ctx.restore()
  }
}

function groupCanvas(group: LayerGroup, scale: number): HTMLCanvasElement | null {
  const first = paintBounds(group)
  if (!first) return null
  const canvas = createCanvas(first.width * scale, first.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  paintNodes(ctx, group.children, scale)
  return canvas
}

/** The size a group's own canvas needs: the largest child picture. */
function paintBounds(group: LayerGroup): Size | null {
  const layers = flattenLayers(group.children)
  if (layers.length === 0) return null
  return layers.reduce<Size>(
    (size, layer) => ({
      width: Math.max(size.width, layer.sourceSize.width),
      height: Math.max(size.height, layer.sourceSize.height),
    }),
    { width: 0, height: 0 },
  )
}

/** One raster layer: its ops, then its mask. */
function layerCanvas(layer: RasterLayer, scale: number): HTMLCanvasElement | null {
  const base = renderOps(layer.source, layer.sourceSize, layer.ops, { scale })
  if (!layer.mask?.enabled) return base
  const masked = createCanvas(base.width, base.height)
  const ctx = masked.getContext('2d')
  if (!ctx) return base
  ctx.drawImage(base, 0, 0)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(maskCanvas(layer.mask, scale), 0, 0)
  return masked
}

/** The mask as a black/white canvas: white keeps the pixel, black hides it. */
function maskCanvas(mask: LayerMask, scale: number): HTMLCanvasElement {
  const canvas = createCanvas(mask.width * scale, mask.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  const image = ctx.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      // nearest neighbour: a mask is a coverage map, smoothing it invents edges
      const sx = Math.min(mask.width - 1, Math.floor(x / scale))
      const sy = Math.min(mask.height - 1, Math.floor(y / scale))
      const at = (sy * mask.width + sx) * 4
      const value = mask.alpha[sy * mask.width + sx] ?? 255
      image.data[at] = value
      image.data[at + 1] = value
      image.data[at + 2] = value
      image.data[at + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  return canvas
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

/** Op kinds that change the canvas itself; everything else only changes pixels. */
const CANVAS_OPS = new Set<Op['kind']>(['crop', 'rotate', 'flip', 'resize', 'canvas', 'straighten'])

export function isCanvasOp(op: Op): boolean {
  return CANVAS_OPS.has(op.kind)
}

/**
 * Split one mixed op stack the way a layered document wants it: geometry ops act
 * on the whole canvas (every layer moves with it), the rest are pixel edits of
 * the one layer that produced them.
 */
export function splitOps(ops: readonly Op[]): { layerOps: Op[]; docOps: Op[] } {
  return {
    layerOps: ops.filter((op) => !isCanvasOp(op)),
    docOps: ops.filter(isCanvasOp),
  }
}

/** Insert a node above `atIndex` (default: on top). */
export function addNode(
  nodes: readonly LayerNode[],
  node: LayerNode,
  atIndex?: number,
): LayerNode[] {
  const list = [...nodes]
  const at = atIndex === undefined ? list.length : Math.min(list.length, Math.max(0, atIndex))
  list.splice(at, 0, node)
  return list
}

/** A copy of a layer or group, with fresh ids (a copied group copies its children). */
export function cloneNode(node: LayerNode, nameSuffix = ' 副本'): LayerNode {
  if (node.kind === 'group') {
    return {
      ...node,
      id: newLayerId(),
      name: node.name + nameSuffix,
      children: node.children.map((child) => cloneNode(child, '')),
    }
  }
  return { ...node, id: newLayerId(), name: node.name + nameSuffix }
}

/** Remove a node anywhere in the tree; the caller keeps at least one layer. */
export function removeNode(nodes: readonly LayerNode[], id: string): LayerNode[] {
  return nodes
    .filter((node) => node.id !== id)
    .map((node) =>
      node.kind === 'group' ? { ...node, children: removeNode(node.children, id) } : node,
    )
}

export function countLayers(nodes: readonly LayerNode[]): number {
  return flattenLayers(nodes).length
}

type MoveDirection = 'up' | 'down'

/** Move a node one slot up (towards the top) or down within its parent list. */
export function moveNode(
  nodes: readonly LayerNode[],
  id: string,
  direction: MoveDirection,
): LayerNode[] {
  const index = nodes.findIndex((node) => node.id === id)
  if (index < 0) {
    return nodes.map((node) =>
      node.kind === 'group' ? { ...node, children: moveNode(node.children, id, direction) } : node,
    )
  }
  const target = direction === 'up' ? index + 1 : index - 1
  if (target < 0 || target >= nodes.length) return [...nodes]
  const list = [...nodes]
  const [moved] = list.splice(index, 1)
  list.splice(target, 0, moved!)
  return list
}

/** Put `id` inside the group `groupId` (on top of its children). */
export function moveIntoGroup(
  nodes: readonly LayerNode[],
  id: string,
  groupId: string,
): LayerNode[] {
  if (id === groupId) return [...nodes]
  const found: { node: LayerNode | null } = { node: null }
  const pull = (list: readonly LayerNode[]): LayerNode[] => {
    const out: LayerNode[] = []
    for (const node of list) {
      if (node.id === id) {
        found.node = node
        continue
      }
      out.push(node.kind === 'group' ? { ...node, children: pull(node.children) } : node)
    }
    return out
  }
  const without = pull(nodes)
  const moved = found.node
  if (!moved) return [...nodes]
  // a group cannot be dropped into itself or into its own subtree
  if (moved.kind === 'group' && findNode(moved.children, groupId)) return [...nodes]
  return replaceNode(without, groupId, (node) =>
    node.kind === 'group' ? { ...node, children: [...node.children, moved] } : node,
  )
}

/** Lift a node out of its group, placing it directly above that group. */
export function moveOutOfGroup(nodes: readonly LayerNode[], id: string): LayerNode[] {
  const found: { node: LayerNode | null; parent: string | null } = { node: null, parent: null }
  const pull = (list: readonly LayerNode[], parent: string | null): LayerNode[] => {
    const out: LayerNode[] = []
    for (const node of list) {
      if (node.id === id) {
        found.node = node
        found.parent = parent
        continue
      }
      out.push(node.kind === 'group' ? { ...node, children: pull(node.children, node.id) } : node)
    }
    return out
  }
  const without = pull(nodes, null)
  const moved = found.node
  const parentId = found.parent
  if (!moved || parentId === null) return [...nodes]
  const list = [...without]
  const at = list.findIndex((node) => node.id === parentId)
  list.splice(at < 0 ? list.length : at + 1, 0, moved)
  return list
}

/** Every node's pixels as flat layers, for merge operations. */
export function layerIds(nodes: readonly LayerNode[]): string[] {
  return flattenLayers(nodes).map((layer) => layer.id)
}

/** Apply a patch to whichever node carries `id`. */
export function updateNode(
  nodes: readonly LayerNode[],
  id: string,
  patch: Partial<Omit<RasterLayer, 'kind' | 'id'>> & Partial<Omit<LayerGroup, 'kind' | 'id'>>,
): LayerNode[] {
  return replaceNode(nodes, id, (node) => ({ ...node, ...patch }) as LayerNode)
}

/** A white (fully visible) mask the size of a layer's picture. */
export function maskFor(layer: RasterLayer): LayerMask {
  return createMask(layer.sourceSize)
}

/** Give a raster layer a fresh white mask; a layer that already has one keeps it. */
export function withMask(layer: RasterLayer): RasterLayer {
  if (layer.kind !== 'raster') return layer
  return layer.mask ? layer : { ...layer, mask: maskFor(layer), editTarget: 'mask' }
}

/** Drop the mask and go back to editing pixels. */
export function withoutMask(layer: RasterLayer): RasterLayer {
  if (layer.kind !== 'raster') return layer
  return { ...layer, mask: null, editTarget: 'pixels' }
}

/** Whether this layer paints into its mask rather than its picture. */
export function editsMask(layer: LayerNode | null): boolean {
  return Boolean(layer && layer.kind === 'raster' && layer.mask && layer.editTarget === 'mask')
}

/**
 * A mask the shape of one brush stroke: white where the stroke covers, black
 * elsewhere, as plain alpha bytes. The editor uses it to paint into a mask, and
 * it is expressed on arrays so the rule can be tested without a canvas.
 */
export function maskAlphaFromCoverage(
  width: number,
  height: number,
  coverage: (x: number, y: number) => boolean,
  base?: Uint8Array,
  /** what a covered pixel becomes: 255 reveals (white brush), 0 hides (eraser) */
  value = 255,
): Uint8Array {
  const alpha = new Uint8Array(Math.max(1, width) * Math.max(1, height))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      const covered = coverage(x, y)
      alpha[index] = covered ? value : (base?.[index] ?? 0)
    }
  }
  return alpha
}
