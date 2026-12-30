import { describe, expect, it } from 'vitest'
import { isSelectionDrag, selectionAskPosition } from '../src/renderer/ai/selection-ask'

const viewport = { left: 100, top: 50, right: 900, bottom: 650 }

describe('selection Ask AI gesture', () => {
  it('ignores click jitter and accepts a deliberate drag', () => {
    expect(isSelectionDrag({ x: 20, y: 20 }, { x: 22, y: 21 })).toBe(false)
    expect(isSelectionDrag({ x: 20, y: 20 }, { x: 24, y: 20 })).toBe(true)
  })

  it('places the trigger at the top-right of the selected range, above it when there is room', () => {
    expect(
      selectionAskPosition(
        { left: 300, top: 200, right: 500, bottom: 280 },
        viewport,
        92,
        32,
      ),
    ).toEqual({ left: 408, top: 160 })
  })

  it('keeps the bottom-right fill-handle area clear when the range reaches the edges', () => {
    const position = selectionAskPosition(
      { left: 700, top: 520, right: 895, bottom: 645 },
      viewport,
      92,
      32,
    )
    expect(position.left).toBeLessThanOrEqual(804)
    expect(position.top).toBeLessThan(645 - 32)
  })

  it('puts the trigger inside the top-right when the range touches the top edge', () => {
    const position = selectionAskPosition(
      { left: 300, top: 52, right: 500, bottom: 140 },
      viewport,
      92,
      32,
    )
    expect(position.top).toBe(60)
    expect(position.left).toBe(408)
  })

  it('falls back to the viewport top-right without a measured selection', () => {
    expect(selectionAskPosition(null, viewport, 92, 32)).toEqual({ left: 804, top: 54 })
  })

  it('uses the measured localized-label width when clamping', () => {
    const position = selectionAskPosition(
      { left: 300, top: 200, right: 895, bottom: 300 },
      viewport,
      220,
      32,
    )
    expect(position.left).toBe(675)
    expect(position.left + 220).toBeLessThanOrEqual(viewport.right - 4)
  })
})
