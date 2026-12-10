/** Zoom and pan maths for the canvas area (pure, unit-tested). */

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 16

/** Zoom presets offered by the status bar and the 视图 tab. */
export const ZOOM_PRESETS = [0.25, 0.5, 1, 2, 4] as const

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/** One wheel notch: 10% steps, kept to two decimals so the label stays short. */
export function zoomStep(zoom: number, direction: 1 | -1): number {
  const next = direction === 1 ? zoom * 1.1 : zoom / 1.1
  return Math.round(clampZoom(next) * 100) / 100
}

/** `0.7345` -> `73%`, so the status bar never jumps width. */
export function zoomPercent(zoom: number): string {
  return `${Math.round(zoom * 100)}%`
}

/** Zoom that fits `size` inside `box` with a small margin. */
export function fitScale(
  size: { width: number; height: number },
  box: { width: number; height: number },
  margin = 32,
): number {
  if (!size.width || !size.height || !box.width || !box.height) return 1
  const available = {
    width: Math.max(1, box.width - margin * 2),
    height: Math.max(1, box.height - margin * 2),
  }
  return clampZoom(Math.min(available.width / size.width, available.height / size.height))
}
