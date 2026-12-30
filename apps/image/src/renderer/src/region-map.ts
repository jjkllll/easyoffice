/**
 * Geometry for placing a region generation inside the document.
 *
 * Layers live in the base (source) pixel space; docOps (crop / rotate / flip /
 * resize / canvas / straighten) transform the whole composite afterwards. A
 * marquee drawn on the displayed picture is in final-document pixels, so the
 * generated image must be mapped back through the inverse of those ops before
 * it is painted into its new layer.
 */
import { sizeAfter, type Op, type Rect, type Size } from './document'

/** 2D affine [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Affine = readonly [number, number, number, number, number, number]

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]

/** Apply b first, then a (a composed with b). */
export function composeAffine(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

export function applyAffine(
  matrix: Affine,
  point: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: matrix[0] * point.x + matrix[2] * point.y + matrix[4],
    y: matrix[1] * point.x + matrix[3] * point.y + matrix[5],
  }
}

export function invertAffine(matrix: Affine): Affine | null {
  const [a, b, c, d, e, f] = matrix
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const ia = d / det
  const ib = -b / det
  const ic = -c / det
  const id = a / det
  return [ia, ib, ic, id, -(ia * e + ic * f), -(ib * e + id * f)]
}

function clean(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value
}

function centreMatrix(before: Size, after: Size, cos: number, sin: number): Affine {
  const c = clean(cos)
  const s = clean(sin)
  const cx = before.width / 2
  const cy = before.height / 2
  const nx = after.width / 2
  const ny = after.height / 2
  return [c, s, -s, c, nx - c * cx + s * cy, ny - s * cx - c * cy]
}

/** Forward affine of one op, from its input canvas to its output canvas (scale 1). */
function opForwardMatrix(op: Op, before: Size, after: Size): Affine {
  switch (op.kind) {
    case 'crop':
      // matches renderOps at full resolution: crop offsets are rounded pixels
      return [1, 0, 0, 1, -Math.round(op.rect.x), -Math.round(op.rect.y)]
    case 'rotate': {
      const theta = (op.turns * Math.PI) / 2
      return centreMatrix(before, after, Math.cos(theta), Math.sin(theta))
    }
    case 'flip':
      return op.axis === 'horizontal'
        ? [-1, 0, 0, 1, before.width, 0]
        : [1, 0, 0, -1, 0, before.height]
    case 'resize':
      return [
        after.width / Math.max(1, before.width),
        0,
        0,
        after.height / Math.max(1, before.height),
        0,
        0,
      ]
    case 'canvas': {
      const dx = op.anchor === 'center' ? Math.round((after.width - before.width) / 2) : 0
      const dy = op.anchor === 'center' ? Math.round((after.height - before.height) / 2) : 0
      return [1, 0, 0, 1, dx, dy]
    }
    case 'straighten': {
      const radians = (op.degrees * Math.PI) / 180
      return centreMatrix(before, after, Math.cos(radians), Math.sin(radians))
    }
    default:
      return IDENTITY
  }
}

/** Base-layer pixels -> final displayed document pixels. */
export function forwardDocMatrix(sourceSize: Size, docOps: readonly Op[]): Affine {
  let size = { ...sourceSize }
  let matrix = IDENTITY
  for (const op of docOps) {
    const next = sizeAfter(size, [op])
    matrix = composeAffine(opForwardMatrix(op, size, next), matrix)
    size = next
  }
  return matrix
}

/** Final displayed document pixels -> base-layer pixels, or null if singular. */
export function docToBaseMatrix(sourceSize: Size, docOps: readonly Op[]): Affine | null {
  return invertAffine(forwardDocMatrix(sourceSize, docOps))
}

/**
 * Matrix mapping generated-image pixels (0..rect.width, 0..rect.height) onto
 * the new base-size layer. Null when any marquee corner maps outside the base
 * picture (e.g. the selection sits in canvas-op padding with no source pixels).
 */
export function regionImageMatrix(
  sourceSize: Size,
  docOps: readonly Op[],
  rect: Rect,
): Affine | null {
  const docToBase = docToBaseMatrix(sourceSize, docOps)
  if (!docToBase) return null
  const tolerance = 1
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ]
  for (const corner of corners) {
    const mapped = applyAffine(docToBase, corner)
    if (
      mapped.x < -tolerance ||
      mapped.y < -tolerance ||
      mapped.x > sourceSize.width + tolerance ||
      mapped.y > sourceSize.height + tolerance
    ) {
      return null
    }
  }
  return composeAffine(docToBase, [1, 0, 0, 1, rect.x, rect.y])
}
