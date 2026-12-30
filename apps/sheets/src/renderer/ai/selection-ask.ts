export interface Point {
  x: number
  y: number
}

export interface ViewportBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface SelectionAskPosition {
  left: number
  top: number
}

export interface SelectionAskAnchor {
  /** Screen-space bounds of the grid viewport that owns the selection. */
  bounds: ViewportBounds
  /** Screen-space bounds of the selected range; null when it cannot be measured. */
  selection: ViewportBounds | null
}

export const SELECTION_DRAG_THRESHOLD_PX = 4

/** Ignore pointer jitter so an ordinary cell click never summons Ask AI. */
export function isSelectionDrag(
  start: Point,
  current: Point,
  threshold = SELECTION_DRAG_THRESHOLD_PX,
): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= threshold
}

/**
 * Place the Ask AI trigger at the top-right of the selected range (above it when
 * there is room, otherwise just inside its top-right). The bottom-right corner
 * stays clear for the fill handle. Without a measured selection the trigger
 * parks at the viewport's top-right instead of following the drag endpoint.
 */
export function selectionAskPosition(
  selection: ViewportBounds | null,
  bounds: ViewportBounds,
  width: number,
  height: number,
  gap = 8,
): SelectionAskPosition {
  const inset = 4
  const minLeft = bounds.left + inset
  const maxLeft = Math.max(minLeft, bounds.right - width - inset)
  const minTop = bounds.top + inset
  const maxTop = Math.max(minTop, bounds.bottom - height - inset)
  if (!selection) return { left: maxLeft, top: minTop }
  const above = selection.top - height - gap
  const top = above >= minTop ? above : Math.max(minTop, selection.top + gap)
  const left = selection.right - width
  return {
    left: Math.min(Math.max(left, minLeft), maxLeft),
    top: Math.min(Math.max(top, minTop), maxTop),
  }
}
