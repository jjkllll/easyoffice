import { describe, expect, it } from 'vitest'
import { sizeAfter } from '../src/renderer/src/document'
import { ribbonGroups, type RibbonContext } from '../src/renderer/src/ribbon'
import {
  baseSizeAfterTurn,
  formatFromFileName,
  heightForWidth,
  scaledSize,
  sizeOpsForResult,
  widthForHeight,
} from '../src/renderer/src/size-dialog'

const size = { width: 400, height: 200 }

describe('image size dialog geometry', () => {
  it('swaps axes for odd quarter turns and keeps them for even turns', () => {
    expect(baseSizeAfterTurn(size, 0)).toEqual(size)
    expect(baseSizeAfterTurn(size, 1)).toEqual({ width: 200, height: 400 })
    expect(baseSizeAfterTurn(size, 2)).toEqual(size)
    expect(baseSizeAfterTurn(size, 3)).toEqual({ width: 200, height: 400 })
  })

  it('scales with the slider and clamps the percentage', () => {
    expect(scaledSize(size, 50)).toEqual({ width: 200, height: 100 })
    expect(scaledSize(size, 1)).toEqual({ width: 20, height: 10 })
    expect(scaledSize(size, 999)).toEqual({ width: 1600, height: 800 })
  })

  it('locks the other side proportionally, and leaves it free when unlocked', () => {
    expect(heightForWidth(size, 800)).toBe(400)
    expect(widthForHeight(size, 50)).toBe(100)
  })

  it('builds rotate-then-resize ops and lets resize stretch independently', () => {
    expect(sizeOpsForResult({ width: 300, height: 160, turn: 0 })).toEqual([
      { kind: 'resize', width: 300, height: 160 },
    ])
    expect(sizeOpsForResult({ width: 300, height: 160, turn: 1 })).toEqual([
      { kind: 'rotate', turns: 1 },
      { kind: 'resize', width: 300, height: 160 },
    ])
    expect(sizeAfter(size, sizeOpsForResult({ width: 300, height: 160, turn: 1 }))).toEqual({
      width: 300,
      height: 160,
    })
  })

  it('guesses the initial format from the file name', () => {
    expect(formatFromFileName('photo.PNG', 'jpeg')).toBe('png')
    expect(formatFromFileName('photo.jpg', 'png')).toBe('jpeg')
    expect(formatFromFileName('photo.webp', 'jpeg')).toBe('webp')
    expect(formatFromFileName('unknown', 'webp')).toBe('webp')
  })
})

describe('image ribbon edit group', () => {
  const ctx = {
    hasImage: true,
    adjust: () => {},
    showFilters: () => {},
    showMark: () => {},
    showImagePanel: () => {},
    batch: () => {},
    showShortcuts: () => {},
    signature: () => {},
    toggleAi: () => {},
    aiPreset: () => () => {},
    undoStroke: () => {},
    clearStrokes: () => {},
    hasStrokes: false,
    resetFilter: () => {},
    hasFilter: false,
    autoEnhance: () => {},
    resetAdjust: () => {},
    compare: () => {},
    hasAdjust: false,
    newCanvas: () => {},
    properties: () => {},
    layer: () => {},
    open: () => {},
    exportAs: () => {},
    undo: () => {},
    redo: () => {},
    canUndo: false,
    canRedo: false,
    crop: () => {},
    rotate: () => {},
    flip: () => {},
    imageSize: () => {},
    actualSize: () => {},
    fit: () => {},
    zoomIn: () => {},
    zoomOut: () => {},
  } satisfies RibbonContext

  it('merges 编辑 and 编辑面板 into one group without the old panel doors', () => {
    const groups = ribbonGroups('开始', ctx)
    const labels = groups.map((g) => g.label)
    expect(labels).not.toContain('编辑面板')
    const edit = groups.find((g) => g.label === '编辑')
    expect(edit).toBeDefined()
    const items = edit!.items.map((item) => item.label)
    expect(items).toContain('撤销')
    expect(items).toContain('重做')
    expect(items).toContain('签名…')
    // the size controls moved into the 操作 panel; the dialog button is gone
    expect(items).not.toContain('图片尺寸…')
    expect(items).not.toContain('调整…')
    expect(items).not.toContain('滤镜…')
    expect(items).not.toContain('操作…')
    // 拉框生图 moved from the ribbon into the layers panel
    const ai = groups.find((g) => g.label === 'EasyOffice AI')
    expect(ai).toBeDefined()
    expect(ai!.items.map((item) => item.label)).not.toContain('选区生图')
    expect(ai!.items.map((item) => item.label)).not.toContain('拉框生图')
  })
})
