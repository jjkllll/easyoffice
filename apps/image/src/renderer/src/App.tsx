import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  MIN_CROP_SIDE,
  applyRatio,
  clampCrop,
  describeOp,
  formatBytes,
  sizeAfter,
  type Op,
  type Rect,
  type Size,
} from './document'
import { blankCanvas, DEFAULT_DPI, resolveCanvasSize } from './units'
import { autoEnhance, isNeutral, NEUTRAL, type AdjustParams } from './adjust'
import { AdjustPanel } from './AdjustPanel'
import { FilterPanel } from './FilterPanel'
import type { PixelImage } from './adjust'
import { MarkPanel, type SectionId } from './MarkPanel'
import { ImagePanel } from './ImagePanel'
import { readExif, type ExifSummary } from './exif'
import { explainRunError, segmentOnCpu } from './ai-cutout'
import { DEFAULT_MODEL_ID, MODELS, type ModelId } from '../../shared/ai-model'
import { BatchDialog } from './BatchDialog'
import { ShortcutsDialog } from './ShortcutsDialog'
import { SignatureDialog } from './SignatureDialog'
import { placeSignature } from './signature'
import { FileTabMenu } from '@easyoffice/ui'
import { ImageAiPanel } from './AiPanel'
import { GenerateDialog, normalizeGenerateSize, readGenerateSize } from './GenerateDialog'
import { RegionGenerateDialog, type RegionGeneratedImage } from './RegionGenerateDialog'
import type { ImageSkillHost } from './ai-skill'
import {
  drawStroke,
  hitsText,
  isShapePath,
  type MarkPaint,
  type MarkPoint,
  type MarkShape,
  type MarkTool,
  type StickerId,
  type Stroke,
} from './mark'
import { renderOps } from './render'
import {
  addNode,
  cloneNode,
  countLayers,
  findNode,
  groupLayer,
  moveIntoGroup,
  moveNode,
  moveOutOfGroup,
  rasterLayer,
  removeNode,
  renderDocument,
  splitOps,
  editAllowed,
  isCanvasOp,
  maskAlphaFromCoverage,
  blendToComposite,
  clampOpacity,
  flattenLayers,
  updateNode,
  withMask,
  withoutMask,
  type LayerDoc,
  type LayerNode,
  type RasterLayer,
} from './layers'
import { LayersPanel } from './LayersPanel'
import { ExportDialog, NewCanvasDialog, PropertiesDialog, type ExportChoice } from './dialogs'
import {
  CROP_CURSOR,
  paintCropBox,
  pickCropHandle,
  resizeCrop,
  type CropHandle,
} from './crop-frame'
import {
  REGION_MIN_SIDE,
  dragRegionRect,
  finalizeRegion,
  paintRegionBox,
  type RegionRectReason,
} from './region-frame'
import { regionImageMatrix } from './region-map'
import { Icon } from './icons'
import { TABS, ribbonGroups, type RibbonContext, type TabName } from './ribbon'
import { IMAGE_COMMANDS, IMAGE_COMMAND_IDS } from './ai/commands'
import { clampZoom, fitScale, zoomPercent, zoomStep } from './viewport'
import { defaultQuality, extensionFor, suggestName, type ExportFormat } from './export'
import { formatFromFileName } from './size-dialog'

interface Opened {
  path: string
  name: string
  dataUrl: string
  size: number
}

/** Decode the base64 payload of a data URL back to bytes (no fetch: CSP blocks it). */
function dataUrlBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const binary = atob(comma >= 0 ? dataUrl.slice(comma + 1) : '')
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** One undoable state of the document (parameters only, never pixels). */
export interface DocSnapshot {
  ops: Op[]
  adjust: AdjustParams
  filterPreset: string
  filterStrength: number
  strokes: Stroke[]
  /** the stack as it was: adding, deleting or merging a layer is undoable too */
  layers: LayerNode[]
  activeLayerId: string | null
  /** canvas-level ops (crop / rotate / canvas size …) */
  docOps: Op[]
}

/** What the timeline shows: the source first, then one row per applied op. */
interface HistoryRow {
  id: number
  label: string
  at: string
}

/**
 * The screen never paints more than this many pixels on a side; a 12 MP phone
 * photo renders at 2400×1800 for display (0.4 s per slider step instead of 2.5 s
 * per filter) and export renders the full document once, at full size.
 */
const PREVIEW_MAX_SIDE = 2400
/** while a slider is moving the preview drops to this, so dragging stays fluid */
const DRAG_MAX_SIDE = 1200

export function App(): React.JSX.Element {
  const [tab, setTab] = useState<TabName>('开始')
  /** the expanded 操作 section: app state, so leaving and returning keeps it */
  const [markSection, setMarkSection] = useState<SectionId | null>('mark')
  /**
   * 拉框生图: the layers panel arms a marquee on the canvas; releasing it snaps the
   * rectangle to the model grid and opens the small generation dialog. While
   * queued or generating, regionRequest holds the frozen rect + target layer.
   */
  const [regionTool, setRegionTool] = useState(false)
  const [regionRect, setRegionRect] = useState<Rect | null>(null)
  const [regionRequest, setRegionRequest] = useState<{ rect: Rect; layerId: string } | null>(null)
  const regionDragRef = useRef<{ start: MarkPoint; rect: Rect } | null>(null)

  /**
   * Tools are exclusive. Only the 标记/文字/贴纸 sections draw on the canvas;
   * opening 裁剪 or 去背景 disarms the brush (it used to keep painting through a
   * cutout, and the 标记 header then still read as "in use").
   */
  const openMarkSection = useCallback((section: SectionId | null) => {
    regionDragRef.current = null
    setRegionTool(false)
    setRegionRect(null)
    setRegionRequest(null)
    setMarkSection(section)
    if (section === 'mark') setMarkTool((current) => (current === 'none' ? 'paint' : current))
    else if (section === 'text' || section === 'sticker') setMarkTool(section)
    else setMarkTool('none')
  }, [])
  const [autoSave, setAutoSave] = useState(false)
  const [file, setFile] = useState<Opened | null>(null)
  const [source, setSource] = useState<HTMLCanvasElement | null>(null)
  const [sourceSize, setSourceSize] = useState<Size>({ width: 0, height: 0 })
  const [ops, setOps] = useState<Op[]>([])
  /**
   * Canvas-level ops (crop / rotate / flip / canvas size / straighten / resize).
   * They are the document's own geometry, not a layer's: keeping them apart means a
   * crop survives switching layers and applies to every layer at once.
   */
  const [docOps, setDocOps] = useState<Op[]>([])
  /**
   * The document's layer stack. The layer named by `activeLayerId` is "live": its
   * picture and ops are the editor state above, so every existing tool keeps
   * working untouched. Switching layers bakes the live content back into the
   * stack first (see switchLayer).
   */
  const [layers, setLayers] = useState<LayerNode[]>([])
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null)
  /**
   * Undo covers the whole document, not only the geometry ops: adjustments,
   * filters and marks live in their own state, and a slider drag the user just
   * made must come back like any other edit. A snapshot is small — ops are
   * parameters and marks are point lists, never pixels.
   */
  const [undoStack, setUndoStack] = useState<DocSnapshot[]>([])
  const [redoStack, setRedoStack] = useState<DocSnapshot[]>([])
  /** the state as of the last commit, i.e. what a new edit should undo back to */
  const committedRef = useRef<DocSnapshot>({
    ops: [],
    adjust: { ...NEUTRAL },
    filterPreset: 'original',
    filterStrength: 100,
    strokes: [],
    layers: [],
    activeLayerId: null,
    docOps: [],
  })
  /**
   * Sliders apply live, so by the time the drag ends the state already carries
   * the new value. These hold the values from before the drag started, which is
   * what the undo step has to restore (capturing "current - before commit"
   * would record the new value as its own undo target on a second commit).
   */
  const preAdjustRef = useRef<AdjustParams | null>(null)
  const preFilterRef = useRef<{ preset: string; strength: number } | null>(null)
  /** baseline docOps / live docOps of an in-flight 图片尺寸 resize preview */
  const preSizeOpsRef = useRef<Op[] | null>(null)
  const liveSizeOpsRef = useRef<Op[] | null>(null)
  const [zoom, setZoom] = useState(1)
  const [dialog, setDialog] = useState<
    'export' | 'batch' | 'shortcuts' | 'signature' | 'newCanvas' | 'properties' | 'generate' | null
  >(null)
  /** the live slider values; merged into the render as one op */
  const [adjust, setAdjust] = useState<AdjustParams>({ ...NEUTRAL })
  /**
   * The crop frame, in document pixels; null = not cropping. Cropping happens on
   * the picture itself (drag the frame), not in a dialog: the outside is dimmed
   * and 应用裁剪 commits the rectangle as one crop op.
   */
  const [cropRect, setCropRect] = useState<Rect | null>(null)
  /** the ratio the crop frame is locked to, if any */
  const [cropRatio, setCropRatio] = useState<number | null>(null)
  /** which side-panel page is showing */
  const [sideTab, setSideTab] = useState<
    'layers' | 'history' | 'adjust' | 'filters' | 'mark' | 'image'
  >('layers')
  /** the chosen preset and how strongly it applies */
  const [filterPreset, setFilterPreset] = useState('original')
  const [filterStrength, setFilterStrength] = useState(100)
  /** marking: the strokes live in the op stack, these are the pen settings */
  const [markShape, setMarkShape] = useState<MarkShape>('free')
  const [markPaint, setMarkPaint] = useState<MarkPaint>('color')
  /** text and sticker are placed objects, not painted paths */
  const [markTool, setMarkTool] = useState<MarkTool>('paint')
  const [markColor, setMarkColor] = useState('#e53935')
  const [markSize, setMarkSize] = useState(8)
  const [markOpacity, setMarkOpacity] = useState(0.9)
  const [markText, setMarkText] = useState('')
  /** text and stickers are placed objects: each carries its own styling */
  const [textStyle, setTextStyle] = useState({ color: '#e53935', size: 8, opacity: 1 })
  const [stickerStyle, setStickerStyle] = useState({ color: '#e53935', size: 8, opacity: 1 })
  const [markSticker, setMarkSticker] = useState<StickerId>('star')
  const [strokes, setStrokes] = useState<Stroke[]>([])
  /** the stroke being drawn right now (preview layer only) */
  const [draftStroke, setDraftStroke] = useState<Stroke | null>(null)
  /** the crop handle being dragged, the frame it started from, and the press */
  const cropDragRef = useRef<{ handle: CropHandle; start: Rect; from: MarkPoint } | null>(null)
  /** the eyedropper is armed: the next press on the picture picks a colour */
  const [picking, setPicking] = useState(false)
  /** which weight the AI cutout uses; the light one is the default */
  const [modelId, setModelId] = useState<ModelId>(DEFAULT_MODEL_ID)
  /** every model's presence on disk, keyed by id */
  const [modelStates, setModelStates] = useState<
    Record<string, { downloaded: boolean; size: string; bundled?: boolean }>
  >({})
  const [modelProgress, setModelProgress] = useState<{ received: number; total: number } | null>(
    null,
  )
  /** an AI cutout is running (the model takes seconds) */
  const [aiBusy, setAiBusy] = useState(false)
  /** seconds the current run has been going: proves a long CPU pass is alive */
  const [aiElapsed, setAiElapsed] = useState(0)
  /** the colour the eyedropper took, shown in the 去背景 section */
  const [pickedColor, setPickedColor] = useState<[number, number, number] | null>(null)
  /**
   * The same draft in a ref: the pointer moves that build a stroke arrive faster
   * than React re-renders, and a move handler reading state would append to the
   * stroke from the previous render (or to nothing at all on the first move).
   */
  const draftRef = useRef<Stroke | null>(null)
  /**
   * A placed text being dragged. The move is previewed straight onto the overlay
   * canvas — writing document state on every pointermove re-ran the whole render
   * pipeline and crashed the renderer, so nothing here touches `strokes` until
   * the button comes up.
   */
  const movingTextRef = useRef<{
    index: number
    start: MarkPoint
    origin: Stroke
  } | null>(null)
  /** index of the text stroke left out of the base render while it is dragged */
  const [movingTextIndex, setMovingTextIndex] = useState<number | null>(null)
  /** where the dragged text currently previews, relative to where it was picked up */
  const movingPreviewRef = useRef({ dx: 0, dy: 0 })
  const markLayerRef = useRef<HTMLCanvasElement | null>(null)
  /** hold to see the picture as opened */
  const [comparing, setComparing] = useState(false)
  /** what the file itself says (JPEG only; browsers already apply orientation) */
  const [exif, setExif] = useState<ExifSummary | null>(null)
  /** the AI panel, on by default like the other editors */
  const [aiOpen, setAiOpen] = useState(true)
  /** a canned instruction pushed from the ribbon; the panel sends it */
  const [aiPreset, setAiPreset] = useState<string | null>(null)
  const [exportChoice, setExportChoice] = useState<ExportChoice>({
    format: 'jpeg',
    quality: defaultQuality('jpeg'),
    maxSide: undefined,
    targetBytes: undefined,
    background: '#ffffff',
  })
  /** the transient message shown in the status bar (errors, "model ready", …) */
  const [status, setStatus] = useState('')

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const historyId = useRef(1)

  const docSize = useMemo(() => sizeAfter(sourceSize, docOps), [sourceSize, docOps])

  /** a slider is being dragged right now (the preview is cheaper until it stops) */
  const [interacting, setInteracting] = useState(false)
  const displayScale = useMemo(() => {
    const longest = Math.max(docSize.width, docSize.height)
    const cap = interacting ? DRAG_MAX_SIDE : PREVIEW_MAX_SIDE
    return longest > cap ? cap / longest : 1
  }, [docSize, interacting])
  /** geometry ops plus the current adjustments, which are not separate history rows */
  const effectiveOps = useMemo<Op[]>(() => {
    const list = [...ops]
    if (!isNeutral(adjust)) list.push({ kind: 'adjust', params: adjust })
    if (filterPreset !== 'original') {
      list.push({ kind: 'filter', preset: filterPreset, strength: filterStrength })
    }
    // the stroke in flight is rendered by the same pipeline as the committed
    // ones, so erasing and mosaicking show their real result while dragging
    // mask strokes edit the layer's mask, not the picture op stack: keep them
    // out of the render op preview (the overlay shows their effect instead)
    const live =
      draftStroke && draftStroke.tool === 'paint' && draftStroke.paint !== 'mask'
        ? [...strokes, draftStroke]
        : strokes
    if (live.length > 0) {
      // the stroke being dragged must not also appear at its old place
      const shown =
        movingTextIndex === null ? live : live.filter((_, index) => index !== movingTextIndex)
      if (shown.length > 0) list.push({ kind: 'mark', strokes: shown })
    }
    return list
  }, [ops, adjust, filterPreset, filterStrength, strokes, movingTextIndex, draftStroke])

  /**
   * The document as the new layer tree sees it: today exactly one raster layer
   * holding every effective op. Rendering through the tree keeps one pipeline for
   * preview, export and the layers panel that comes next — with a single layer
   * the result is pixel-identical to the old direct `renderOps` call.
   */
  const layerDoc = useMemo<LayerDoc | null>(() => {
    if (!source) return null
    // geometry ops belong to the canvas, pixel ops to the layer: with one layer the
    // picture is identical, and the split is what a second layer will rely on
    const split = splitOps(comparing ? ops : effectiveOps)
    const nodes = layers.map((node) =>
      node.id === activeLayerId && node.kind === 'raster'
        ? { ...node, source, sourceSize, ops: split.layerOps }
        : node,
    )
    return {
      size: sourceSize,
      dpi: 72,
      nodes,
      activeId: activeLayerId ?? '',
      docOps,
      selection: regionRequest ? { ...regionRequest.rect } : null,
    }
  }, [
    source,
    sourceSize,
    layers,
    activeLayerId,
    comparing,
    ops,
    effectiveOps,
    docOps,
    regionRequest,
  ])
  /** a small copy of the geometry-only picture, for the filter thumbnails */
  const thumbnail = useMemo<PixelImage | null>(() => {
    if (!source) return null
    const small = renderOps(source, sourceSize, ops, {
      scale: Math.min(1, 96 / Math.max(sourceSize.width, sourceSize.height)),
    })
    const ctx = small.getContext('2d')
    if (!ctx) return null
    const data = ctx.getImageData(0, 0, small.width, small.height)
    return { data: data.data, width: small.width, height: small.height }
  }, [ops, source, sourceSize])
  /** the fully processed image, used by export and the crop dialog */
  const processed = useMemo(
    () => (layerDoc ? renderDocument(layerDoc, { scale: displayScale }) : null),
    [layerDoc, displayScale],
  )

  /** the crop frame in overlay-canvas pixels (the overlay is the preview size) */
  const cropBox = useMemo(() => {
    if (!cropRect || !processed) return null
    const sx = processed.width / Math.max(1, docSize.width)
    const sy = processed.height / Math.max(1, docSize.height)
    return {
      x: cropRect.x * sx,
      y: cropRect.y * sy,
      width: cropRect.width * sx,
      height: cropRect.height * sy,
    }
  }, [cropRect, docSize, processed])

  const [history, setHistory] = useState<HistoryRow[]>([])

  const pushHistory = useCallback((label: string) => {
    setHistory((rows) => [
      { id: historyId.current++, label, at: new Date().toLocaleTimeString() },
      ...rows,
    ])
  }, [])

  // The preview layer shows the stroke in flight; committed strokes arrive
  // through the op stack on the main canvas. While a crop frame is up it paints
  // the crop chrome instead (dimmed outside, frame, handles).
  useEffect(() => {
    const layer = markLayerRef.current
    if (!layer || !processed) return
    const ctx = layer.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, layer.width, layer.height)
    if (regionRect) {
      paintRegionBox(ctx, layer, regionRect, docSize)
      return
    }
    if (cropBox) {
      paintCropBox(ctx, layer, cropBox, processed, docSize)
      return
    }
    if (draftStroke && draftStroke.tool === 'paint' && draftStroke.paint === 'mask') {
      // a mask stroke hides the layer where it paints: preview it as a dark veil
      drawStroke(
        ctx,
        { ...draftStroke, paint: 'color', color: 'rgba(0, 0, 0, 0.55)', opacity: 1 },
        processed ?? undefined,
      )
      return
    }
    // paint drafts are rendered by the main pipeline (see effectiveOps), so the
    // overlay only ever carries the crop chrome here
    if (draftStroke && draftStroke.tool !== 'paint') drawStroke(ctx, draftStroke, processed)
  }, [cropBox, draftStroke, docSize, processed, regionRect])

  // Test hook: the e2e probes read the mark stack to tell "placed twice" from
  // "moved"; it exposes no editing path the UI does not already have.
  useEffect(() => {
    ;(window as unknown as { __imageStrokes?: Stroke[] }).__imageStrokes = strokes
  }, [strokes])

  // Paint the processed image into the visible canvas whenever it changes.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !processed) return
    canvas.width = processed.width
    canvas.height = processed.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(processed, 0, 0)
  }, [processed])

  /** everything an undo must bring back */
  /** the latest baker, for snapshot(): the helper is declared further down */
  const bakeActiveLayerRef = useRef<(() => LayerNode[]) | null>(null)
  const snapshot = useCallback(
    (): DocSnapshot => ({
      ops,
      adjust,
      filterPreset,
      filterStrength,
      strokes,
      // the live layer's pixels live in the editor state: write them into a copy
      // of the tree so an undo can put the stack back exactly as it was
      layers: bakeActiveLayerRef.current?.() ?? layers,
      activeLayerId,
      docOps,
    }),
    [activeLayerId, adjust, docOps, filterPreset, filterStrength, layers, ops, strokes],
  )

  const restore = useCallback((state: DocSnapshot) => {
    setLayers(state.layers)
    setActiveLayerId(state.activeLayerId)
    setOps(state.ops)
    setAdjust(state.adjust)
    setFilterPreset(state.filterPreset)
    setFilterStrength(state.filterStrength)
    setStrokes(state.strokes)
    setDocOps(state.docOps)
    // the active row's picture may be a different one after the undo
    const active = state.activeLayerId ? findNode(state.layers, state.activeLayerId) : null
    if (active && active.kind === 'raster') {
      setSource(active.source as HTMLCanvasElement)
      setSourceSize({ ...active.sourceSize })
    }
  }, [])

  /**
   * Record one undo step: the state as of the last commit goes on the stack,
   * then `next` becomes the document. Callers pass only what they change.
   */
  const pushUndo = useCallback((state: DocSnapshot) => {
    // The state object is built *before* the functional update runs: reading
    // committedRef inside the updater would see the value the commit is about to
    // write, and undo would restore the edit it is supposed to take back.
    setUndoStack((stack) => [...stack, state])
  }, [])

  const commit = useCallback(
    (next: Partial<DocSnapshot>, label: string) => {
      const before = committedRef.current
      pushUndo(before)
      setRedoStack([])
      committedRef.current = { ...before, ...next }
      if (next.ops) setOps(next.ops)
      if (next.adjust) setAdjust(next.adjust)
      if (next.filterPreset !== undefined) setFilterPreset(next.filterPreset)
      if (next.filterStrength !== undefined) setFilterStrength(next.filterStrength)
      if (next.strokes) setStrokes(next.strokes)
      if (next.docOps) setDocOps(next.docOps)
      pushHistory(label)
    },
    [pushHistory],
  )

  /**
   * The active layer's lock, enforced. editAllowed() existed but nothing called
   * it, so a locked layer still accepted every edit — the lock only changed the
   * icon. 'alpha' edits change existing pixels, 'paint' adds new ones.
   */
  const activeLayerEditable = useCallback(
    (kind: 'paint' | 'alpha' = 'paint'): boolean => {
      const node = activeLayerId ? findNode(layers, activeLayerId) : null
      if (!node) {
        setStatus('先在「图层」里选一个图层')
        return false
      }
      if (node.kind !== 'raster') {
        setStatus('选中的是图层组，请选一个图像图层')
        return false
      }
      if (editAllowed(node, kind)) return true
      setStatus(
        node.locked === 'position'
          ? `「${node.name}」锁定了位置，不能移动`
          : `「${node.name}」已锁定，先在图层面板点锁图标解锁`,
      )
      return false
    },
    [activeLayerId, layers],
  )

  const applyOp = useCallback(
    (op: Op, label = describeOp(op)) => {
      // geometry is the document's, everything else belongs to the active layer
      if (isCanvasOp(op)) {
        const next = [...committedRef.current.docOps, op]
        setDocOps(next)
        commit({ docOps: next }, label)
        return
      }
      // paint/mark adds pixels (alpha lock permits it); every other pixel op
      // rewrites existing ones
      if (!activeLayerEditable(op.kind === 'mark' ? 'paint' : 'alpha')) return
      commit({ ops: [...committedRef.current.ops, op] }, label)
    },
    [activeLayerEditable, commit],
  )

  /** bake the live editor state into the stack row it belongs to */
  const bakeActiveLayer = useCallback((): LayerNode[] => {
    if (!source || !activeLayerId) return layers
    const split = splitOps(effectiveOps)
    return layers.map((node) =>
      node.id === activeLayerId && node.kind === 'raster'
        ? { ...node, source, sourceSize, ops: split.layerOps }
        : node,
    )
  }, [activeLayerId, effectiveOps, layers, source, sourceSize])

  bakeActiveLayerRef.current = bakeActiveLayer

  /** make `id` the layer being edited; the one being left is written back first */
  const switchLayer = useCallback(
    (id: string) => {
      if (id === activeLayerId) return
      const baked = bakeActiveLayer()
      const target = findNode(baked, id)
      if (!target || target.kind !== 'raster') {
        // a group row: only select it, the panel shows its properties
        setLayers(baked)
        setActiveLayerId(id)
        return
      }
      setLayers(baked)
      setActiveLayerId(id)
      setSource(target.source as HTMLCanvasElement)
      setSourceSize({ ...target.sourceSize })
      setOps(target.ops)
      // adjustments and marks live in the baked ops now, so the sliders start neutral
      setAdjust({ ...NEUTRAL })
      setFilterPreset('original')
      setFilterStrength(100)
      setStrokes([])
      committedRef.current = {
        ops: target.ops,
        adjust: { ...NEUTRAL },
        filterPreset: 'original',
        filterStrength: 100,
        strokes: [],
        layers: baked,
        activeLayerId: id,
        docOps,
      }
      setUndoStack([])
      setRedoStack([])
    },
    [activeLayerId, bakeActiveLayer],
  )

  /**
   * Run one layer-stack change as an undoable step: the stack as it is goes on
   * the undo list, the new stack and its active row become the document. When the
   * active row changes, its picture is loaded into the editor state.
   */
  const commitLayers = useCallback(
    (next: LayerNode[], nextActiveId: string | null, label: string) => {
      pushUndo(snapshot())
      setRedoStack([])
      setLayers(next)
      setActiveLayerId(nextActiveId)
      const active = nextActiveId ? findNode(next, nextActiveId) : null
      if (active && active.kind === 'raster' && active.id !== activeLayerId) {
        setSource(active.source as HTMLCanvasElement)
        setSourceSize({ ...active.sourceSize })
        setOps(active.ops)
        setAdjust({ ...NEUTRAL })
        setFilterPreset('original')
        setFilterStrength(100)
        setStrokes([])
      }
      committedRef.current = {
        ops: active && active.kind === 'raster' ? active.ops : committedRef.current.ops,
        adjust: { ...NEUTRAL },
        filterPreset: 'original',
        filterStrength: 100,
        strokes: [],
        layers: next,
        activeLayerId: nextActiveId,
        docOps,
      }
      pushHistory(label)
    },
    [activeLayerId, pushHistory, pushUndo, snapshot],
  )
  /** add a blank layer above the active one and edit it */
  const addLayer = useCallback(() => {
    const baked = bakeActiveLayer()
    const blank = blankCanvas(Math.max(1, sourceSize.width), Math.max(1, sourceSize.height), '')
    const layer = rasterLayer(blank, sourceSize, `图层 ${countLayers(baked) + 1}`)
    const at = baked.findIndex((node) => node.id === activeLayerId)
    commitLayers(addNode(baked, layer, at < 0 ? undefined : at + 1), layer.id, '新建图层')
  }, [activeLayerId, bakeActiveLayer, commitLayers, sourceSize])

  /**
   * 拉框生图 result: paint the generated picture back through the document
   * geometry into a fresh transparent layer above the layer the marquee was
   * drawn on, so the object keeps its alpha and stays independently editable.
   */
  const applyRegionGeneration = useCallback(
    async (image: RegionGeneratedImage): Promise<{ ok: boolean; error?: string }> => {
      const request = regionRequest
      if (!request) return { ok: false, error: '选区已失效，请重新拉框' }
      const { rect, layerId } = request
      const matrix = regionImageMatrix(sourceSize, docOps, rect)
      if (!matrix) {
        return { ok: false, error: '当前文档变换后的选区不在原图层范围内，请重新拉框' }
      }
      const baked = bakeActiveLayer()
      const target = findNode(baked, layerId)
      if (!target || target.kind !== 'raster') {
        return { ok: false, error: '目标图层已不存在，请重新选择图层并拉框' }
      }
      if (target.locked !== 'none') {
        return { ok: false, error: '「' + target.name + '」已锁定，无法放置生成物体' }
      }
      try {
        const img = new Image()
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve()
          img.onerror = () => reject(new Error('生成图片无法解码'))
          img.src = image.dataUrl
        })
        const canvas = blankCanvas(
          Math.max(1, sourceSize.width),
          Math.max(1, sourceSize.height),
          '',
        )
        const ctx = canvas.getContext('2d')
        if (!ctx) return { ok: false, error: '画布不可用' }
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.setTransform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5])
        ctx.drawImage(img, 0, 0, rect.width, rect.height)
        const snippet = image.prompt.replace(/\s+/g, ' ').trim().slice(0, 14) || '物品'
        const layer = rasterLayer(canvas, sourceSize, 'AI物品 - ' + snippet, [
          {
            kind: 'generated',
            prompt: image.prompt,
            modelId: image.modelId,
            rect: { ...rect },
          },
        ])
        const at = baked.findIndex((node) => node.id === layerId)
        commitLayers(
          addNode(baked, layer, at < 0 ? undefined : at + 1),
          layer.id,
          image.matted ? '拉框生图（含抠图）' : '拉框生图',
        )
        regionDragRef.current = null
        setRegionRequest(null)
        setRegionRect(null)
        setRegionTool(false)
        setStatus(image.matted ? '已生成并抠图，已添加到新图层' : '已生成物品，已添加到新图层')
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    [bakeActiveLayer, commitLayers, docOps, regionRequest, sourceSize],
  )

  const addGroup = useCallback(() => {
    const baked = bakeActiveLayer()
    const group = groupLayer(`组 ${countLayers(baked) + 1}`)
    commitLayers(addNode(baked, group), group.id, '新建图层组')
  }, [bakeActiveLayer, commitLayers])

  const duplicateLayer = useCallback(() => {
    const baked = bakeActiveLayer()
    const active = layers.find((node) => node.id === activeLayerId)
    if (!active) return
    const copy = cloneNode(active)
    const at = baked.findIndex((node) => node.id === active.id)
    commitLayers(addNode(baked, copy, at + 1), copy.id, '复制图层')
  }, [activeLayerId, bakeActiveLayer, commitLayers, layers])

  const deleteLayer = useCallback(() => {
    const baked = bakeActiveLayer()
    if (countLayers(baked) <= 1) {
      setStatus('至少保留一个图层')
      return
    }
    const without = removeNode(baked, activeLayerId ?? '')
    const next = flattenLayers(without)[0] ?? null
    commitLayers(without, next?.id ?? null, '删除图层')
  }, [activeLayerId, bakeActiveLayer, commitLayers])

  /** drop the active layer's mask (offered from 操作 → 标记 → 内容 → 蒙版) */
  const removeMask = useCallback(() => {
    const baked = bakeActiveLayer()
    const active = baked.find((node) => node.id === activeLayerId)
    if (!active || active.kind !== 'raster' || !active.mask) return
    const next = withoutMask(active)
    commitLayers(
      updateNode(baked, active.id, { mask: next.mask, editTarget: next.editTarget }),
      active.id,
      '删除蒙版',
    )
  }, [activeLayerId, bakeActiveLayer, commitLayers])

  /** visible / locked / opacity / blend / name on any row, without touching the picture */
  const patchLayer = useCallback((id: string, patch: Partial<RasterLayer>) => {
    setLayers((current) => updateNode(current, id, patch))
  }, [])

  /** add a white mask to the active layer (and edit it), or drop the one it has */
  const toggleMask = useCallback(() => {
    const baked = bakeActiveLayer()
    const active = baked.find((node) => node.id === activeLayerId)
    if (!active || active.kind !== 'raster') return
    const next = active.mask ? withoutMask(active) : withMask(active)
    commitLayers(
      updateNode(baked, active.id, { mask: next.mask, editTarget: next.editTarget }),
      active.id,
      next.mask ? '添加蒙版' : '删除蒙版',
    )
  }, [activeLayerId, bakeActiveLayer, commitLayers])

  /** every visible layer flattened into one, hidden ones kept as they are */
  const mergeVisible = useCallback(() => {
    const baked = bakeActiveLayer()
    const visible = flattenLayers(baked).filter((layer) => layer.visible)
    if (visible.length < 2) {
      setStatus('至少要有两个可见图层')
      return
    }
    const size = { width: Math.max(1, sourceSize.width), height: Math.max(1, sourceSize.height) }
    const merged = blankCanvas(size.width, size.height, '')
    const ctx = merged.getContext('2d')
    if (!ctx) return
    for (const layer of visible) {
      const paint = renderOps(layer.source, layer.sourceSize, layer.ops)
      ctx.globalAlpha = layer.opacity
      ctx.globalCompositeOperation = blendToComposite(layer.blend)
      ctx.drawImage(paint, 0, 0)
    }
    const layer = rasterLayer(merged, size, '合并')
    const hidden = baked.filter((node) => !visible.some((each) => each.id === node.id))
    const next = [...hidden, layer]
    commitLayers(next, layer.id, '合并可见')
  }, [bakeActiveLayer, commitLayers, sourceSize])
  /** flatten: every layer, hidden included, becomes one — the layers are gone */
  const flattenImage = useCallback(() => {
    const baked = bakeActiveLayer()
    if (baked.length < 2) {
      setStatus('只有一个图层，无需拼合')
      return
    }
    const size = { width: Math.max(1, sourceSize.width), height: Math.max(1, sourceSize.height) }
    const merged = blankCanvas(size.width, size.height, '')
    const ctx = merged.getContext('2d')
    if (!ctx) return
    for (const layer of flattenLayers(baked)) {
      if (!layer.visible) continue
      const paint = renderOps(layer.source, layer.sourceSize, layer.ops)
      ctx.globalAlpha = layer.opacity
      ctx.globalCompositeOperation = blendToComposite(layer.blend)
      ctx.drawImage(paint, 0, 0)
    }
    const layer = rasterLayer(merged, size, '拼合')
    commitLayers([layer], layer.id, '拼合图像')
  }, [bakeActiveLayer, commitLayers, sourceSize])

  /** merge the active layer down into the one below it, baking both into one picture */
  const mergeDown = useCallback(() => {
    const baked = bakeActiveLayer()
    const index = baked.findIndex((node) => node.id === activeLayerId)
    const above = baked[index]
    const below = baked[index - 1]
    if (!above || !below || above.kind !== 'raster' || below.kind !== 'raster') {
      setStatus('下面没有可合并的图层')
      return
    }
    const size = { width: Math.max(1, sourceSize.width), height: Math.max(1, sourceSize.height) }
    const lower = renderOps(below.source, below.sourceSize, below.ops)
    const upper = renderOps(above.source, above.sourceSize, above.ops)
    const merged = blankCanvas(size.width, size.height, '')
    const ctx = merged.getContext('2d')
    if (!ctx) return
    ctx.drawImage(lower, 0, 0)
    ctx.globalAlpha = above.opacity
    ctx.drawImage(upper, 0, 0)
    const layer = rasterLayer(merged, size, below.name)
    const next = baked.filter((node) => node.id !== above.id && node.id !== below.id)
    next.splice(Math.max(0, index - 1), 0, layer)
    commitLayers(next, layer.id, '向下合并')
  }, [activeLayerId, bakeActiveLayer, commitLayers, sourceSize])

  // The stacks are read from state and updated with plain values: calling
  // setState from inside an updater is an error (React 19 crashes the renderer
  // with "cannot update a component while rendering another").
  const undo = useCallback(() => {
    const previous = undoStack[undoStack.length - 1]
    if (!previous) return
    const current = committedRef.current
    committedRef.current = previous
    restore(previous)
    setUndoStack(undoStack.slice(0, -1))
    setRedoStack([...redoStack, current])
    pushHistory('撤销')
  }, [pushHistory, redoStack, restore, undoStack])

  const redo = useCallback(() => {
    const next = redoStack[redoStack.length - 1]
    if (!next) return
    const current = committedRef.current
    committedRef.current = next
    restore(next)
    setRedoStack(redoStack.slice(0, -1))
    setUndoStack([...undoStack, current])
    pushHistory('重做')
  }, [pushHistory, redoStack, restore, undoStack])

  /** Decode the data URL into a canvas we can draw from for the whole session. */
  /**
   * A blank document: no file behind it, so export offers a default name. Sizes
   * arrive as pixels — the dialog converts from whatever unit was typed.
   */
  const createCanvasDoc = useCallback((size: Size, dpi: number, background: string) => {
    const canvas = blankCanvas(size.width, size.height, background)
    const backgroundLayer = rasterLayer(
      canvas,
      { width: canvas.width, height: canvas.height },
      background ? '背景' : '图层 1',
    )
    setLayers([backgroundLayer])
    setActiveLayerId(backgroundLayer.id)
    setSource(canvas)
    setSourceSize({ width: canvas.width, height: canvas.height })
    setFile(null)
    setExif(null)
    setOps([])
    setDocOps([])
    setAdjust({ ...NEUTRAL })
    setFilterPreset('original')
    setFilterStrength(100)
    setStrokes([])
    setUndoStack([])
    setRedoStack([])
    committedRef.current = {
      ops: [],
      adjust: { ...NEUTRAL },
      filterPreset: 'original',
      filterStrength: 100,
      strokes: [],
      layers,
      activeLayerId,
      docOps,
    }
    setHistory([
      {
        id: historyId.current++,
        label: `新建 ${canvas.width} × ${canvas.height}${dpi !== 72 ? ` @${dpi}dpi` : ''}`,
        at: new Date().toLocaleTimeString(),
      },
    ])
    setStatus('')
    // a fresh canvas starts on the layers panel: that is where a document begins
    setSideTab('layers')
    setZoom(fitScale({ width: canvas.width, height: canvas.height }, measureStage(), 48))
    regionDragRef.current = null
    setRegionTool(false)
    setRegionRect(null)
    setRegionRequest(null)
  }, [])

  const load = useCallback(async (opened: Opened | null) => {
    if (!opened) return
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('decode failed'))
      image.src = opened.dataUrl
    })
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(image, 0, 0)
    const backgroundLayer = rasterLayer(
      canvas,
      { width: canvas.width, height: canvas.height },
      opened.name,
    )
    setLayers([backgroundLayer])
    setActiveLayerId(backgroundLayer.id)
    setSource(canvas)
    setSourceSize({ width: canvas.width, height: canvas.height })
    setOps([])
    setDocOps([])
    setAdjust({ ...NEUTRAL })
    setFilterPreset('original')
    setFilterStrength(100)
    setStrokes([])
    setUndoStack([])
    setRedoStack([])
    committedRef.current = {
      ops: [],
      adjust: { ...NEUTRAL },
      filterPreset: 'original',
      filterStrength: 100,
      strokes: [],
      layers: [backgroundLayer],
      activeLayerId: backgroundLayer.id,
      docOps: [],
    }
    setHistory([
      {
        id: historyId.current++,
        label: `打开 ${opened.name}`,
        at: new Date().toLocaleTimeString(),
      },
    ])
    setFile(opened)
    setStatus('')
    setExif(readExif(dataUrlBytes(opened.dataUrl)))
    setZoom(fitScale({ width: canvas.width, height: canvas.height }, measureStage(), 48))
    regionDragRef.current = null
    setRegionTool(false)
    setRegionRect(null)
    setRegionRequest(null)
  }, [])

  const measureStage = (): Size => {
    const stage = stageRef.current
    if (!stage) return { width: 900, height: 600 }
    const box = stage.getBoundingClientRect()
    return { width: box.width, height: box.height }
  }

  const openFile = useCallback(async () => {
    await load(await window.imageApi?.openDialog())
  }, [load])

  const openPath = useCallback(
    async (path: string) => {
      const opened = await window.imageApi.read(path)
      if (!opened) return
      await load(opened)
      // a crash (or a force-quit) left edits behind: offer them back
      const recovery = await window.imageApi?.readRecovery?.()
      if (!recovery || recovery.ops.length === 0) return
      const restore = window.confirm(
        `上次关闭时，这张图还有未导出的处理（${recovery.ops.length} 步）。要恢复吗？\n\n选"取消"则丢弃这些处理。`,
      )
      if (!restore) {
        void window.imageApi?.clearRecovery?.()
        return
      }
      setOps(recovery.ops as Op[])
      pushHistory('恢复未导出的处理')
    },
    [load, pushHistory],
  )

  const fit = useCallback(() => {
    if (!sourceSize.width) return
    setZoom(fitScale(docSize, measureStage(), 48))
  }, [docSize, sourceSize])

  /**
   * Export renders the document once at full size: the screen canvas is capped
   * for responsiveness, so encoding that would silently save a 2400 px copy of a
   * 12 MP picture.
   */
  const [exportCanvas, setExportCanvas] = useState<HTMLCanvasElement | null>(null)
  const exportAs = useCallback(async () => {
    // a new canvas has no file behind it: it still exports
    if (!source) return
    setExportCanvas(null)
    setDialog('export')
    await new Promise((resolve) => setTimeout(resolve, 0))
    setExportCanvas(
      layerDoc
        ? renderDocument(layerDoc, { scale: 1 })
        : renderOps(source, sourceSize, effectiveOps),
    )
  }, [effectiveOps, layerDoc, source, sourceSize])

  /** one-tap enhance, expressed as slider values so the user can keep tuning */
  const runAutoEnhance = useCallback(() => {
    if (!source) return
    const image = renderOps(source, sourceSize, ops, { scale: displayScale })
    const context = image.getContext('2d')
    if (!context) return
    const data = context.getImageData(0, 0, image.width, image.height)
    const enhanced = autoEnhance({ data: data.data, width: image.width, height: image.height })
    commit({ adjust: enhanced }, '自动增强')
    setSideTab('adjust')
  }, [displayScale, ops, pushHistory, source, sourceSize])

  const resetAdjust = useCallback(() => {
    if (isNeutral(adjust)) return
    commit({ adjust: { ...NEUTRAL } }, '重置调整')
  }, [adjust, commit])

  /** one live slider step: remember where the drag started */
  const changeAdjust = useCallback(
    (next: AdjustParams) => {
      if (!preAdjustRef.current) preAdjustRef.current = adjust
      setInteracting(true)
      setAdjust(next)
    },
    [adjust],
  )

  const commitAdjust = useCallback(() => {
    setInteracting(false)
    const preDrag = preAdjustRef.current
    preAdjustRef.current = null
    if (isNeutral(adjust) && (!preDrag || isNeutral(preDrag))) return
    const before: DocSnapshot = { ...committedRef.current, adjust: preDrag ?? adjust }
    pushUndo(before)
    setRedoStack([])
    committedRef.current = { ...committedRef.current, adjust }
    pushHistory('调整颜色')
  }, [adjust, pushHistory, pushUndo])

  /** the current pen as a stroke starting at `point`: shape × content */
  const newStroke = useCallback(
    (point: MarkPoint): Stroke => ({
      tool: markTool,
      // a placed object paints with its own colour/size/opacity, not the pen's
      color:
        markTool === 'text'
          ? textStyle.color
          : markTool === 'sticker'
            ? stickerStyle.color
            : markColor,
      size:
        markTool === 'text'
          ? textStyle.size
          : markTool === 'sticker'
            ? stickerStyle.size
            : markSize,
      opacity:
        markTool === 'text'
          ? textStyle.opacity
          : markTool === 'sticker'
            ? stickerStyle.opacity
            : markOpacity,
      points: [point],
      ...(markTool === 'text' ? { text: markText } : {}),
      ...(markTool === 'sticker' ? { sticker: markSticker } : {}),
      ...(markTool === 'paint' ? { shape: markShape, paint: markPaint } : {}),
      ...(markPaint === 'mosaic' || markPaint === 'spread'
        ? { cell: Math.max(6, markSize * 2) }
        : {}),
    }),
    [
      markColor,
      markOpacity,
      markPaint,
      markShape,
      markSize,
      markSticker,
      markText,
      markTool,
      stickerStyle,
      textStyle,
    ],
  )

  /** document pixel under the pointer (the layer is scaled by the zoom) */
  const markPoint = useCallback((event: React.PointerEvent<HTMLCanvasElement>): MarkPoint => {
    const layer = markLayerRef.current
    if (!layer) return { x: 0, y: 0 }
    const box = layer.getBoundingClientRect()
    return {
      x: ((event.clientX - box.left) / box.width) * layer.width,
      y: ((event.clientY - box.top) / box.height) * layer.height,
    }
  }, [])

  const commitStroke = useCallback(
    (stroke: Stroke) => {
      // 操作 → 标记 → 内容 → 蒙版: paint into the active layer's mask (black/hide
      // where the brush covers). It never enters the picture op stack, and the
      // mask keeps its own undo snapshot.
      if (stroke.tool === 'paint' && stroke.paint === 'mask') {
        const active = layers.find((node) => node.id === activeLayerId)
        if (!active || active.kind !== 'raster') {
          setDraftStroke(null)
          return
        }
        const baked = bakeActiveLayer()
        const target = baked.find((node) => node.id === active.id)
        if (!target || target.kind !== 'raster') {
          setDraftStroke(null)
          return
        }
        const mask = target.mask ?? withMask(target).mask!
        const canvas = document.createElement('canvas')
        canvas.width = mask.width
        canvas.height = mask.height
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        drawStroke(ctx, stroke, target.source)
        const pixels = ctx.getImageData(0, 0, mask.width, mask.height).data
        const alpha = maskAlphaFromCoverage(
          mask.width,
          mask.height,
          (x, y) => pixels[(y * mask.width + x) * 4 + 3]! > 0,
          mask.alpha,
          0,
        )
        const nextLayers = updateNode(baked, target.id, {
          mask: { ...mask, alpha, enabled: true },
          editTarget: 'mask',
        })
        pushUndo(snapshot())
        setRedoStack([])
        setLayers(nextLayers)
        committedRef.current = { ...committedRef.current, layers: nextLayers }
        pushHistory('蒙版标记')
        setDraftStroke(null)
        return
      }
      commit(
        { strokes: [...committedRef.current.strokes, stroke] },
        stroke.tool === 'text' ? '添加文字' : '标记',
      )
      setDraftStroke(null)
    },
    [activeLayerId, bakeActiveLayer, commit, layers, pushHistory, pushUndo, snapshot],
  )

  /** text metrics from a scratch context, for hit-testing placed text */
  const measureText = useCallback((value: string, font: string) => {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return { width: 0, height: 0 }
    ctx.font = font
    const metrics = ctx.measureText(value)
    return {
      width: metrics.width,
      height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent || 16,
    }
  }, [])

  /** draw the dragged text at its preview position, straight onto the overlay */
  const drawMovingPreview = useCallback(
    (dx: number, dy: number) => {
      const moving = movingTextRef.current
      const layer = markLayerRef.current
      if (!moving || !layer) return
      const ctx = layer.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, layer.width, layer.height)
      const anchor = moving.origin.points[0] ?? { x: 0, y: 0 }
      drawStroke(
        ctx,
        {
          ...moving.origin,
          points: [{ x: anchor.x + dx, y: anchor.y + dy }],
        },
        processed ?? undefined,
      )
    },
    [processed],
  )

  /** pointer position in document pixels */
  const cropPoint = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const layer = markLayerRef.current
      if (!layer) return { x: 0, y: 0 }
      const box = layer.getBoundingClientRect()
      return {
        x: ((event.clientX - box.left) / box.width) * docSize.width,
        y: ((event.clientY - box.top) / box.height) * docSize.height,
      }
    },
    [docSize],
  )

  /** drop the marquee, any drag in flight and the pending request */
  const clearRegionSelection = useCallback(() => {
    regionDragRef.current = null
    setRegionTool(false)
    setRegionRect(null)
    setRegionRequest(null)
  }, [])

  /** layers-panel 「拉框生图」: arm the marquee, or disarm it when pressed again */
  const startRegionTool = useCallback(() => {
    if (!source) return
    if (regionTool) {
      clearRegionSelection()
      setStatus('已取消拉框生图')
      return
    }
    const node = activeLayerId ? findNode(layers, activeLayerId) : null
    if (!node || node.kind !== 'raster') {
      setStatus('先在「图层」里选一个可编辑的栅格图层')
      return
    }
    if (node.locked !== 'none') {
      setStatus('「' + node.name + '」已锁定，请先解锁再使用拉框生图')
      return
    }
    if (docSize.width < REGION_MIN_SIDE || docSize.height < REGION_MIN_SIDE) {
      setStatus('画布至少需要 ' + REGION_MIN_SIDE + '×' + REGION_MIN_SIDE + ' 像素')
      return
    }
    clearRegionSelection()
    setCropRect(null)
    cropDragRef.current = null
    setCropRatio(null)
    setPicking(false)
    setMarkTool('none')
    draftRef.current = null
    setDraftStroke(null)
    setRegionTool(true)
    setStatus('在画布上拖拽框选要生成的物品区域（Esc 取消）')
  }, [
    activeLayerId,
    clearRegionSelection,
    docSize.height,
    docSize.width,
    layers,
    regionTool,
    source,
  ])

  /**
   * 标记 → 内容: choosing 蒙版 adds a white mask to the active layer when it
   * has none and switches the brush to mask painting; other contents keep
   * editing pixels.
   */
  const choosePaint = useCallback(
    (next: MarkPaint): void => {
      clearRegionSelection()
      setMarkTool('paint')
      if (next !== 'mask') {
        setMarkPaint(next)
        return
      }
      const active = activeLayerId ? findNode(layers, activeLayerId) : null
      if (!active || active.kind !== 'raster') {
        setStatus('先在「图层」里选一个图像图层，再画蒙版')
        return
      }
      if (!editAllowed(active, 'alpha')) {
        setStatus('「' + active.name + '」已锁定，请先解锁再画蒙版')
        return
      }
      setMarkPaint('mask')
      if (!active.mask) {
        const baked = bakeActiveLayer()
        const target = baked.find((node) => node.id === active.id)
        if (!target || target.kind !== 'raster') return
        const nextLayer = withMask(target)
        commitLayers(
          updateNode(baked, active.id, {
            mask: nextLayer.mask,
            editTarget: nextLayer.editTarget,
          }),
          active.id,
          '添加蒙版',
        )
      }
      setStatus('在画布上涂抹可以绘制蒙版（涂过的地方隐藏）')
    },
    [activeLayerId, bakeActiveLayer, clearRegionSelection, commitLayers, layers],
  )

  /** 图像 panel → 裁剪: open the frame over the whole picture */
  const startCrop = useCallback(() => {
    if (!source) return
    clearRegionSelection()
    setSideTab('mark')
    setCropRatio(null)
    setCropRect({ x: 0, y: 0, width: docSize.width, height: docSize.height })
  }, [clearRegionSelection, docSize, source])

  const cancelCrop = useCallback(() => {
    setCropRect(null)
    cropDragRef.current = null
  }, [])

  const applyCrop = useCallback(() => {
    const rect = cropRect
    setCropRect(null)
    cropDragRef.current = null
    if (!rect) return
    const clamped = clampCrop(docSize, rect)
    // a full-frame crop would be an empty edit
    if (
      Math.round(clamped.width) >= Math.round(docSize.width) &&
      Math.round(clamped.height) >= Math.round(docSize.height)
    ) {
      return
    }
    applyOp({ kind: 'crop', rect: clamped }, '裁剪')
  }, [applyOp, cropRect, docSize])

  /** the eyedropper took a press: keep the colour that is under it */
  const pickColorAt = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const box = canvas.getBoundingClientRect()
    const x = Math.round(((event.clientX - box.left) / box.width) * canvas.width)
    const y = Math.round(((event.clientY - box.top) / box.height) * canvas.height)
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return
    const [r, g, b] = ctx.getImageData(x, y, 1, 1).data
    setPickedColor([r ?? 0, g ?? 0, b ?? 0])
    setPicking(false)
  }, [])

  // every known model's presence on disk, and any download in flight
  useEffect(() => {
    if (!aiBusy) {
      setAiElapsed(0)
      return
    }
    const started = Date.now()
    const timer = window.setInterval(
      () => setAiElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [aiBusy])

  const refreshModels = useCallback(async () => {
    const list = await window.imageApi.aiModelStatus()
    setModelStates(
      Object.fromEntries(
        list.map((status) => [
          status.id,
          { downloaded: status.downloaded, size: status.size, bundled: status.bundled === true },
        ]),
      ),
    )
  }, [])

  useEffect(() => {
    void refreshModels()
    // a weight deleted from the settings page (or re-downloaded there) changes
    // the file under every cached ONNX session, so both must go
    const offChanged = window.imageApi.onAiModelChanged(() => {
      void refreshModels()
    })
    const offProgress = window.imageApi.onAiModelProgress((progress) => {
      if (progress.done) {
        setModelProgress(null)
        void refreshModels()
        return
      }
      setModelProgress({ received: progress.received, total: progress.total })
    })
    return () => {
      offChanged()
      offProgress()
    }
  }, [refreshModels])

  const downloadModel = useCallback(async () => {
    setModelProgress({ received: 0, total: 0 })
    const result = await window.imageApi.aiModelDownload(modelId)
    setModelProgress(null)
    if (!result.ok) {
      setStatus(result.error ?? '模型下载失败')
      return
    }
    await refreshModels()
    setStatus('去背景模型已就绪')
  }, [modelId, refreshModels])

  const deleteModel = useCallback(async () => {
    await window.imageApi.aiModelDelete(modelId)
    await refreshModels()
    setStatus('模型已删除')
  }, [modelId, refreshModels])

  /**
   * AI 去背景: run the chosen weight locally, commit its mask as one undoable step.
   *
   * The op is layer-local (like every pixel op), so it only shows if the layer
   * being edited actually holds the picture. Selecting a group row, a hidden
   * layer or an empty one used to make the run "succeed" with nothing changing;
   * the guard below moves the edit to the layer that has pixels instead.
   */
  const aiCutout = useCallback(async () => {
    if (!source || aiBusy) return
    // a live brush stroke would land on top of the mask; the cutout owns the canvas
    setMarkTool('none')
    // captured for the nested run (TS drops the outer narrowing inside it)
    const src = source
    if (!modelStates[modelId]?.downloaded) {
      setStatus('先下载去背景模型')
      return
    }
    // where the pixels are: the active raster layer, else the first one that has a source
    const activeNode = findNode(layers, activeLayerId ?? '')
    const target =
      activeNode && activeNode.kind === 'raster' && activeNode.source
        ? activeNode
        : (layers.find((node) => node.kind === 'raster' && node.source) ?? null)
    if (!target) {
      setStatus('没有可去背景的图层')
      return
    }
    if (!editAllowed(target, 'alpha')) {
      setStatus(
        target.locked === 'position'
          ? `「${target.name}」锁定了位置，去掉背景会改变像素，请先解锁`
          : `「${target.name}」已锁定，先在图层面板点锁图标解锁`,
      )
      return
    }
    if (target.id !== activeLayerId) {
      switchLayer(target.id)
      setStatus('已切换到有图的图层，正在去背景…')
      // the ops list swaps with the layer on the next render, so start after it
      window.setTimeout(() => void runCutout(), 0)
      return
    }
    await runCutout()

    async function runCutout(): Promise<void> {
      setAiBusy(true)
      // in scope for the failure line below: a short file is its own diagnosis
      let bytes: Uint8Array | null = null
      try {
        bytes = await window.imageApi.aiModelBytes(modelId)
        if (!bytes) {
          setStatus(`读取模型失败（${modelId} 文件不存在），请重新下载`)
          return
        }
        if (bytes.byteLength < 1024 * 1024) {
          setStatus(`模型文件不完整（${Math.round(bytes.byteLength / 1024)} KB），请重新下载`)
          return
        }
        // the model runs natively in the main-process worker: no renderer ONNX,
        // no GPU dependency, and a 320² CPU pass takes a couple of seconds
        setStatus(`正在识别（${modelId}）…`)
        const mask = await segmentOnCpu(src, modelId)
        // an all-opaque mask means the model produced nothing usable (wrong file,
        // wrong input size): say so instead of reporting success
        let sum = 0
        for (let i = 0; i < mask.data.length; i += 1) sum += mask.data[i] ?? 0
        const coverage = sum / (mask.data.length * 255)
        if (coverage > 0.98) {
          setStatus('模型没有给出有效遮罩（请确认下载的模型文件正确）')
          return
        }
        if (coverage < 0.02) {
          // MODNet is trained on people; a product shot makes it return "no subject",
          // and applying that mask would erase the whole picture
          setStatus(
            `模型没有在画面里找到主体（${modelId} 只识别人像，请改用 BiRefNet lite，或先用「取色去背景」）`,
          )
          return
        }
        applyOp(
          { kind: 'aiCutout', mask: mask.data, width: mask.width, height: mask.height },
          'AI 去背景',
        )
        setStatus(`AI 去背景完成（${modelId} · 保留 ${Math.round((1 - coverage) * 100)}%）`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/已取消|取消/.test(message)) {
          setStatus('已取消 AI 去背景')
          return
        }
        // the status bar truncates; the console keeps the whole reason
        console.error('[ai-cutout]', error)
        if (/protobuf parsing failed|ERROR_CODE: 7|Can't create a session/i.test(String(error))) {
          // the weight on disk is damaged: remove it so a re-download can succeed
          await window.imageApi.aiModelDelete(modelId).catch(() => undefined)
          void refreshModels()
          setStatus(`${modelId} 的模型文件已损坏，已删除，请重新下载`)
          return
        }
        setStatus(
          `AI 去背景失败（${modelId} · ${Math.round((bytes?.byteLength ?? 0) / 1024 / 1024)} MB）：${explainRunError(error)}`,
        )
      } finally {
        setAiBusy(false)
      }
    }
  }, [aiBusy, applyOp, modelId, modelStates, source, layers, activeLayerId, switchLayer])

  /** Stop a running AI cutout (the CPU worker is recycled by the main process). */
  const cancelAiCutout = useCallback(() => {
    void window.imageApi.aiCutoutCancel().catch(() => undefined)
    setStatus('正在取消…')
  }, [])

  /**
   * 抠图: remove everything within `tolerance` of the colour the eyedropper took.
   * The 取色 button is what arms the eyedropper now, so this only ever applies.
   */
  const cutoutByColor = useCallback(
    (tolerance: number) => {
      if (!pickedColor) return
      applyOp({ kind: 'cutout', tolerance, color: pickedColor }, '取色去背景')
    },
    [applyOp, pickedColor],
  )

  const pickCropRatio = useCallback(
    (value: number | null) => {
      const resolved = value === 0 ? docSize.width / docSize.height : value
      setCropRatio(resolved)
      setCropRect((current) => (current ? applyRatio(current, resolved, docSize) : current))
    },
    [docSize],
  )

  const onMarkDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (!source) return
      if (picking) {
        pickColorAt(event)
        return
      }
      if (regionRequest) return
      if (regionTool) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // synthetic pointers cannot be captured; the layer still gets the moves
        }
        const point = cropPoint(event)
        const start = {
          x: Math.min(docSize.width, Math.max(0, point.x)),
          y: Math.min(docSize.height, Math.max(0, point.y)),
        }
        const raw = dragRegionRect(start, start, docSize)
        regionDragRef.current = { start, rect: raw }
        setRegionRect(raw)
        return
      }
      if (cropRect) {
        // cropping: the press grabs a handle, the inside (move), or starts a box
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // synthetic pointers cannot be captured; the layer still gets the moves
        }
        const point = cropPoint(event)
        const handle = pickCropHandle(cropRect, point, docSize, processed)
        if (handle === 'new') {
          const fresh = { x: point.x, y: point.y, width: MIN_CROP_SIDE, height: MIN_CROP_SIDE }
          setCropRect(clampCrop(docSize, fresh))
          cropDragRef.current = { handle: 'se', start: fresh, from: point }
          return
        }
        cropDragRef.current = { handle, start: cropRect, from: point }
        return
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // synthetic pointers (tests, some pens) cannot be captured; the drag
        // still works through the element's own move events
      }
      const point = markPoint(event)
      // a section that owns the canvas elsewhere (crop / cutout) disarms drawing
      if (markTool === 'none') return
      if (!activeLayerEditable(markTool === 'paint' && markPaint !== 'mask' ? 'paint' : 'alpha'))
        return
      if (markTool === 'sticker') {
        commitStroke(newStroke(point))
        return
      }
      if (markTool === 'text') {
        // pressing on text that is already placed moves it; anywhere else places new text
        const index = strokes.findIndex((stroke) => hitsText(stroke, point, measureText))
        const target = strokes[index]
        if (index >= 0 && target) {
          movingTextRef.current = { index, start: point, origin: target }
          setMovingTextIndex(index)
          return
        }
        if (!markText.trim()) return
        commitStroke(newStroke(point))
        return
      }
      const stroke = newStroke(point)
      draftRef.current = stroke
      setDraftStroke(stroke)
    },
    // `strokes` and `measureText` belong here: without them the memoized handler
    // keeps the strokes from the first render, so every press missed the text it
    // was aimed at and placed a second copy instead of moving it. The crop
    // entries are there for the same reason — a stale null `cropRect` sent every
    // crop press down the drawing path.
    [
      commitStroke,
      cropPoint,
      cropRect,
      docSize,
      markPoint,
      markPaint,
      markText,
      markTool,
      measureText,
      newStroke,
      pickColorAt,
      picking,
      processed,
      regionRequest,
      regionTool,
      source,
      strokes,
    ],
  )

  const onMarkMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (regionDragRef.current) {
        const drag = regionDragRef.current
        const point = cropPoint(event)
        const rect = dragRegionRect(drag.start, point, docSize)
        drag.rect = rect
        setRegionRect(rect)
        return
      }
      if (cropRect) {
        const point = cropPoint(event)
        const drag = cropDragRef.current
        if (!drag) {
          // hover only: show what a press here would do
          const handle = pickCropHandle(cropRect, point, docSize, processed)
          event.currentTarget.style.cursor = CROP_CURSOR[handle] ?? 'crosshair'
          return
        }
        setCropRect(
          resizeCrop(
            drag.handle,
            drag.start,
            point.x - drag.from.x,
            point.y - drag.from.y,
            docSize,
            cropRatio,
          ),
        )
        return
      }
      const moving = movingTextRef.current
      if (moving) {
        const point = markPoint(event)
        movingPreviewRef.current = { dx: point.x - moving.start.x, dy: point.y - moving.start.y }
        drawMovingPreview(movingPreviewRef.current.dx, movingPreviewRef.current.dy)
        return
      }
      const current = draftRef.current
      if (!current) return
      const point = markPoint(event)
      // a shape keeps its two ends; the free path accumulates every sample
      const points = isShapePath(current.shape)
        ? [current.points[0] as MarkPoint, point]
        : [...current.points, point]
      const next = { ...current, points }
      draftRef.current = next
      setDraftStroke(next)
    },
    [cropPoint, cropRatio, cropRect, docSize, markPoint, processed],
  )

  const onMarkUp = useCallback(() => {
    if (regionDragRef.current) {
      const drag = regionDragRef.current
      regionDragRef.current = null
      if (!regionTool || regionRequest) return
      const result = finalizeRegion(drag.rect, docSize)
      if (!result.rect) {
        setRegionRect(null)
        const reason: RegionRectReason | null = result.reason
        setStatus(
          reason === 'too-large'
            ? '选区超过 2048×2048，请拉小一些'
            : reason === 'canvas-too-small'
              ? '画布至少需要 ' + REGION_MIN_SIDE + '×' + REGION_MIN_SIDE + ' 像素'
              : '选区太小，请重新拉框',
        )
        return
      }
      const layerId = activeLayerId
      const node = layerId ? findNode(layers, layerId) : null
      if (!layerId || !node || node.kind !== 'raster' || node.locked !== 'none') {
        setRegionRect(null)
        setRegionTool(false)
        setStatus(
          !node || node.kind !== 'raster'
            ? '先在「图层」里选一个可编辑的栅格图层'
            : '「' + node.name + '」已锁定，无法放置生成物体',
        )
        return
      }
      if (!regionImageMatrix(sourceSize, docOps, result.rect)) {
        setRegionRect(null)
        setStatus('当前文档变换后的选区不在原图层范围内，请重新拉框')
        return
      }
      setRegionRect(result.rect)
      setRegionRequest({ rect: result.rect, layerId })
      setRegionTool(false)
      setStatus('调整参数后点击「生成」')
      return
    }
    if (cropRect) {
      cropDragRef.current = null
      return
    }
    const moving = movingTextRef.current
    if (moving) {
      movingTextRef.current = null
      setMovingTextIndex(null)
      const layer = markLayerRef.current
      const ctx = layer?.getContext('2d')
      if (ctx && layer) ctx.clearRect(0, 0, layer.width, layer.height)
      const preview = movingPreviewRef.current
      movingPreviewRef.current = { dx: 0, dy: 0 }
      if (preview.dx === 0 && preview.dy === 0) return
      const anchor = moving.origin.points[0] ?? { x: 0, y: 0 }
      const next = strokes.map((stroke, index) =>
        index === moving.index
          ? { ...stroke, points: [{ x: anchor.x + preview.dx, y: anchor.y + preview.dy }] }
          : stroke,
      )
      pushUndo({ ...committedRef.current })
      committedRef.current = { ...committedRef.current, strokes: next }
      setStrokes(next)
      pushHistory('移动文字')
      return
    }
    const stroke = draftRef.current
    draftRef.current = null
    if (stroke) commitStroke(stroke)
    else setDraftStroke(null)
  }, [
    activeLayerId,
    commitStroke,
    cropRect,
    docOps,
    docSize,
    layers,
    pushHistory,
    pushUndo,
    regionRequest,
    regionTool,
    sourceSize,
    strokes,
  ])

  const undoStroke = useCallback(() => {
    if (strokes.length === 0) return
    commit({ strokes: strokes.slice(0, -1) }, '撤销一笔')
  }, [commit, strokes])

  const clearStrokes = useCallback(() => {
    if (strokes.length === 0) return
    commit({ strokes: [] }, '清除标记')
  }, [commit, strokes.length])

  const chooseFilter = useCallback(
    (id: string) => {
      commit({ filterPreset: id, filterStrength: 100 }, id === 'original' ? '取消滤镜' : '滤镜')
    },
    [commit],
  )

  const resetFilter = useCallback(() => {
    if (filterPreset === 'original') return
    commit({ filterPreset: 'original', filterStrength: 100 }, '取消滤镜')
  }, [commit, filterPreset])

  const changeFilterStrength = useCallback(
    (value: number) => {
      if (!preFilterRef.current) {
        preFilterRef.current = { preset: filterPreset, strength: filterStrength }
      }
      setInteracting(true)
      setFilterStrength(value)
    },
    [filterPreset, filterStrength],
  )

  const commitFilter = useCallback(() => {
    setInteracting(false)
    const preDrag = preFilterRef.current
    preFilterRef.current = null
    if (filterPreset === 'original') return
    const before: DocSnapshot = preDrag
      ? { ...committedRef.current, filterPreset: preDrag.preset, filterStrength: preDrag.strength }
      : committedRef.current
    pushUndo(before)
    setRedoStack([])
    committedRef.current = { ...committedRef.current, filterPreset, filterStrength }
    pushHistory('滤镜强度')
  }, [filterPreset, filterStrength, pushHistory, pushUndo])

  const rotate = useCallback((turns: 1 | 2 | 3) => applyOp({ kind: 'rotate', turns }), [applyOp])
  const flip = useCallback(
    (axis: 'horizontal' | 'vertical') => applyOp({ kind: 'flip', axis }),
    [applyOp],
  )

  // Shell handoff, drag & drop and keyboard.
  useEffect(() => {
    const off = window.imageApi?.onOpenPath((path) => void openPath(path))
    return () => off?.()
  }, [openPath])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      // the region dialog owns all keys while open; Escape is handled inside it
      if (regionRequest) return
      if (regionTool) {
        if (event.key === 'Escape') {
          event.preventDefault()
          regionDragRef.current = null
          setRegionTool(false)
          setRegionRect(null)
          setStatus('已取消拉框生图')
        }
        return
      }
      if (mod && key === 'n') {
        event.preventDefault()
        setDialog('newCanvas')
      }
      if (mod && key === 'o') {
        event.preventDefault()
        void openFile()
      }
      if (mod && key === 'e') {
        event.preventDefault()
        void exportAs()
      }
      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      }
      if (mod && key === '0') {
        event.preventDefault()
        fit()
      }
      if (mod && key === '1') {
        event.preventDefault()
        setZoom(1)
      }
      if (event.key === '\\' && !event.repeat) {
        event.preventDefault()
        setComparing(true)
        return
      }
      if (key === '?' && !mod) {
        event.preventDefault()
        setDialog('shortcuts')
        return
      }
      if (event.key === 'Escape' && dialog) {
        event.preventDefault()
        setDialog(null)
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        // only when the canvas area has focus, so dialogs keep their arrows
        if (document.activeElement?.tagName !== 'CANVAS') return
        event.preventDefault()
        setZoom((current) => zoomStep(current, event.key === 'ArrowRight' ? 1 : -1))
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === '\\') setComparing(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [dialog, exportAs, fit, openFile, redo, regionRequest, regionTool, undo])

  const onWheel = (event: React.WheelEvent): void => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    setZoom((current) => zoomStep(current, event.deltaY < 0 ? 1 : -1))
  }

  const onDrop = async (event: React.DragEvent): Promise<void> => {
    event.preventDefault()
    if (regionRequest) return
    const dropped = event.dataTransfer.files[0]
    if (!dropped) return
    const path = window.imageApi?.pathForFile(dropped)
    if (path) await openPath(path)
  }

  const saveExport = async (choice: ExportChoice, blob: Blob): Promise<void> => {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const saved = await window.imageApi.save({
      data: bytes,
      format: choice.format,
      name: file ? suggestName(file.name, choice.format) : `image.${extensionFor(choice.format)}`,
    })
    setExportChoice(choice)
    setDialog(null)
    if (saved) pushHistory(`导出 ${choice.format.toUpperCase()}（${formatBytes(saved.size)}）`)
  }

  /** Live preview of a whole-canvas resize; no undo row until commitImageSize. */
  const previewImageSize = useCallback(
    (width: number, height: number) => {
      if (!source) return
      const base = preSizeOpsRef.current ?? committedRef.current.docOps
      const baseSize = sizeAfter(sourceSize, base)
      const nextWidth = Math.max(1, Math.round(width))
      const nextHeight = Math.max(1, Math.round(height))
      if (nextWidth === baseSize.width && nextHeight === baseSize.height) {
        // back at the baseline: the gesture is now a no-op until it changes again
        liveSizeOpsRef.current = base
        if (preSizeOpsRef.current) setDocOps(base)
        return
      }
      preSizeOpsRef.current = base
      const next: Op[] = [...base, { kind: 'resize', width: nextWidth, height: nextHeight }]
      liveSizeOpsRef.current = next
      setInteracting(true)
      setDocOps(next)
    },
    [source, sourceSize],
  )

  /** Settle the live 图片尺寸 preview as one undoable whole-canvas step. */
  const commitImageSize = useCallback(() => {
    const base = preSizeOpsRef.current
    if (!base) return
    preSizeOpsRef.current = null
    setInteracting(false)
    const live = liveSizeOpsRef.current ?? base
    liveSizeOpsRef.current = null
    if (live === base) {
      setDocOps(base)
      return
    }
    pushUndo({ ...committedRef.current, docOps: base })
    setRedoStack([])
    committedRef.current = { ...committedRef.current, docOps: live }
    setDocOps(live)
    const settled = sizeAfter(sourceSize, live)
    pushHistory(`图片尺寸 ${settled.width}×${settled.height}`)
  }, [pushHistory, pushUndo, sourceSize])

  /** Quarter-turn the whole canvas right away; a size preview in flight settles first. */
  const rotateImageSize = useCallback(
    (turns: 1 | 2 | 3) => {
      commitImageSize()
      applyOp({ kind: 'rotate', turns })
    },
    [applyOp, commitImageSize],
  )

  /** The output format follows the select live; export inherits it. */
  const chooseImageSizeFormat = useCallback((format: ExportFormat) => {
    setExportChoice({
      format,
      quality: defaultQuality(format),
      maxSide: undefined,
      targetBytes: undefined,
      background: '#ffffff',
    })
  }, [])

  const ribbonCtxRef = useRef<RibbonContext | null>(null)
  /**
   * Unsaved edits: the close prompt needs to know whether anything was done to
   * the picture since it was opened or exported, and a crash must not lose that
   * work. The ops stack is plain JSON, so the recovery copy is the stack itself
   * plus the picture as opened (untitled work has no file to re-read).
   */
  const dirtyNow = Boolean(source) && (ops.length > 0 || strokes.length > 0)
  useEffect(() => {
    void window.imageApi?.setDirty?.(dirtyNow)
  }, [dirtyNow])

  useEffect(() => {
    if (!source) return
    // an export or a fresh open settles the picture: the recovery copy goes away
    if (!dirtyNow) {
      void window.imageApi?.clearRecovery?.()
      return
    }
    const timer = window.setInterval(() => {
      const payload: { ops: unknown[]; sourceDataUrl?: string; name?: string } = { ops: [...ops] }
      // untitled work has no file to re-read, so the opened picture rides along
      if (!file?.path) payload.sourceDataUrl = source.toDataURL('image/png')
      if (file?.name) payload.name = file.name
      void window.imageApi?.writeRecovery?.(payload)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [dirtyNow, ops, source, file])

  /** the close prompt's "Export…" branch: run the export dialog and report the result */
  useEffect(() => {
    const off = window.imageApi?.onCloseExportRequest?.(() => {
      void (async () => {
        try {
          await exportAs()
          await window.imageApi?.closeExportResult?.(true)
        } catch {
          await window.imageApi?.closeExportResult?.(false)
        }
      })()
    })
    return () => off?.()
  }, [exportAs])

  /** the stack as rows, top first — the same shape photo_info reports */
  const layerRows = useCallback(
    () =>
      (() => {
        const rows: Array<{
          name: string
          kind: 'layer' | 'group'
          visible: boolean
          locked: string
          opacity: number
          blend: string
          mask: boolean
        }> = []
        const walk = (nodes: LayerNode[], depth: number) => {
          for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i]!
            rows.push({
              name: `${'  '.repeat(depth)}${node.name}`,
              kind: node.kind === 'group' ? 'group' : 'layer',
              visible: node.visible,
              locked: node.locked,
              opacity: node.opacity,
              blend: node.blend,
              mask: node.kind === 'raster' && Boolean(node.mask),
            })
            if (node.kind === 'group') walk(node.children, depth + 1)
          }
        }
        walk(bakeActiveLayer(), 0)
        return rows
      })(),
    [bakeActiveLayer],
  )

  /** every AI tool lands on an existing command: no second editing path */
  const aiHost: ImageSkillHost = {
    describeDocument: () =>
      JSON.stringify({
        name: file?.name ?? 'untitled',
        width: docSize.width,
        height: docSize.height,
        adjusted: !isNeutral(adjust),
        filter: filterPreset,
        strokes: strokes.length,
      }),
    /**
     * run_command: the ribbon's own callbacks, read through a ref because the
     * context object is rebuilt every render while the skill is built once.
     */
    runCommand: async (id) => {
      const def = IMAGE_COMMANDS[id]
      const ctx = ribbonCtxRef.current
      if (!def || !ctx) return `没有「${id}」这个命令`
      def.run(ctx)
      return def.description
    },
    commandIds: () => IMAGE_COMMAND_IDS,
    /** a blank document from a sentence: the units module converts it to pixels */
    newCanvas: async (request) => {
      const unit = request.unit ?? 'px'
      const dpi = request.dpi ?? DEFAULT_DPI
      const resolved = resolveCanvasSize({
        width: request.width,
        height: request.height,
        unit,
        dpi,
      })
      if (!resolved.ok) return resolved.error
      createCanvasDoc(
        { width: resolved.width, height: resolved.height },
        dpi,
        request.background ?? '',
      )
      return `新建画布 ${resolved.width} × ${resolved.height}（${request.width}×${request.height} ${unit} @${dpi}dpi）`
    },
    generate: async (request) => {
      const fallback = readGenerateSize()
      const width = Number.isFinite(Number(request.width)) ? Number(request.width) : fallback.width
      const height = Number.isFinite(Number(request.height))
        ? Number(request.height)
        : fallback.height
      const size = normalizeGenerateSize(width, height)
      const result = await window.imageApi.localImageGenerate({
        prompt: request.prompt,
        ...(request.negativePrompt ? { negativePrompt: request.negativePrompt } : {}),
        width: size.width,
        height: size.height,
        ...(request.steps !== undefined ? { steps: request.steps } : {}),
      })
      const base64 = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1)
      await load({
        path: '',
        name: `AI生图-${Date.now()}.png`,
        dataUrl: result.dataUrl,
        size: Math.floor((base64.length * 3) / 4),
      })
      return `已用本地模型 ${result.modelId} 生成 ${result.width}×${result.height} 图片并打开`
    },
    layers: () => {
      const rows: Array<{
        name: string
        kind: 'layer' | 'group'
        visible: boolean
        locked: string
        opacity: number
        blend: string
        hasMask: boolean
        active: boolean
      }> = []
      const walk = (nodes: LayerNode[], depth: number) => {
        for (let i = nodes.length - 1; i >= 0; i--) {
          const node = nodes[i]!
          rows.push({
            name: `${'  '.repeat(depth)}${node.name}`,
            kind: node.kind === 'group' ? 'group' : 'layer',
            visible: node.visible,
            locked: node.locked,
            opacity: node.opacity,
            blend: node.blend,
            hasMask: node.kind === 'raster' && Boolean(node.mask),
            active: node.id === activeLayerId,
          })
          if (node.kind === 'group') walk(node.children, depth + 1)
        }
      }
      walk(bakeActiveLayer(), 0)
      return rows
    },
    layerCommand: async (action) => {
      switch (action) {
        case 'new':
          addLayer()
          return '已新建图层'
        case 'duplicate':
          duplicateLayer()
          return '已复制图层'
        case 'delete':
          deleteLayer()
          return '已删除图层'
        case 'up':
        case 'down':
          if (activeLayerId) {
            commitLayers(
              moveNode(bakeActiveLayer(), activeLayerId, action),
              activeLayerId,
              action === 'up' ? '上移图层' : '下移图层',
            )
          }
          return action === 'up' ? '已上移' : '已下移'
        case 'group':
          addGroup()
          return '已新建图层组'
        case 'ungroup':
          if (activeLayerId) {
            commitLayers(moveOutOfGroup(bakeActiveLayer(), activeLayerId), activeLayerId, '移出组')
          }
          return '已移出组'
        case 'mergeDown':
          mergeDown()
          return '已向下合并'
        case 'mergeVisible':
          mergeVisible()
          return '已合并可见图层'
        case 'flatten':
          flattenImage()
          return '已拼合图像'
        case 'maskAdd':
        case 'maskDelete':
        case 'maskToggle': {
          const active = bakeActiveLayer().find((node) => node.id === activeLayerId)
          if (!active || active.kind !== 'raster') return '当前层不是像素图层'
          if (
            action === 'maskToggle' ||
            (action === 'maskAdd' && !active.mask) ||
            (action === 'maskDelete' && active.mask)
          ) {
            toggleMask()
          }
          return active.mask ? '蒙版已处理' : '蒙版已添加'
        }
        default:
          return `未知的图层操作：${action}`
      }
    },
    layerState: async (options) => {
      const stacks = bakeActiveLayer()
      const target = options.name
        ? flattenLayers(stacks).find((layer) => layer.name === options.name)
        : stacks.find((node) => node.id === activeLayerId)
      if (!target) return '找不到这个图层'
      const patch: Partial<RasterLayer> = {}
      if (options.visible !== undefined) patch.visible = options.visible
      if (options.locked !== undefined) patch.locked = options.locked as RasterLayer['locked']
      if (options.opacity !== undefined) patch.opacity = clampOpacity(options.opacity)
      if (options.blend !== undefined) patch.blend = options.blend as RasterLayer['blend']
      if (options.name !== undefined) patch.name = options.name
      setLayers((current) => updateNode(current, target.id, patch))
      return `已更新 ${target.name}`
    },
    info: async () => ({
      width: docSize.width,
      height: docSize.height,
      source: { width: sourceSize.width, height: sourceSize.height },
      format: file?.name.split('.').pop()?.toUpperCase() ?? null,
      bytes: file?.size ?? null,
      adjustments: adjust,
      filter: { preset: filterPreset, strength: filterStrength },
      strokes: strokes.length,
      history: history.length,
      // the stack, so the model knows which layer it is editing and what is locked
      layers: layerRows(),
      activeLayer: bakeActiveLayer().find((node) => node.id === activeLayerId)?.name ?? null,
    }),
    adjust: async (param, value) => {
      setAdjust((current) => ({ ...current, [param]: value }))
      setSideTab('adjust')
      pushHistory(`调整 ${param}`)
      return `${param} = ${value}`
    },
    autoEnhance: async () => {
      runAutoEnhance()
      return '已自动增强'
    },
    filter: async (preset, strength) => {
      setFilterPreset(preset)
      setFilterStrength(strength)
      setSideTab('filters')
      pushHistory(`滤镜 ${preset}`)
      return `滤镜 ${preset}，强度 ${strength}`
    },
    crop: async (rect) => {
      applyOp({ kind: 'crop', rect })
      return `裁剪为 ${rect.width}×${rect.height}`
    },
    rotate: async (degrees) => {
      if (degrees % 90 === 0 && degrees !== 0) {
        const turns = (((degrees / 90) % 4) + 4) % 4
        applyOp({ kind: 'rotate', turns: (turns === 0 ? 3 : turns) as 1 | 2 | 3 })
      } else {
        applyOp({ kind: 'straighten', degrees, fill: '' })
      }
      return `旋转 ${degrees}°`
    },
    flip: async (axis) => {
      applyOp({ kind: 'flip', axis })
      return axis === 'horizontal' ? '水平翻转' : '垂直翻转'
    },
    resize: async (width, height) => {
      applyOp({ kind: 'resize', width, height })
      return `调整为 ${width}×${height}`
    },
    canvas: async (width, height, anchor, fill) => {
      applyOp({ kind: 'canvas', width, height, anchor, fill })
      return `画布 ${width}×${height}`
    },
    cutout: async (tolerance) => {
      applyOp({ kind: 'cutout', tolerance })
      return `按容差 ${tolerance} 去背景`
    },
    exportImage: async (format, quality, maxSide) => {
      setExportChoice({ format, quality, maxSide, targetBytes: undefined, background: '#ffffff' })
      await exportAs()
      return `导出对话框已打开（${format.toUpperCase()}，质量 ${Math.round(quality * 100)}）`
    },
    undo: async () => {
      undo()
      return '已撤销一步'
    },
    redo: async () => {
      redo()
      return '已重做一步'
    },
    reset: async () => {
      // the canvas geometry goes back too, not just the layer's pixels
      setOps([])
      setDocOps([])
      setAdjust({ ...NEUTRAL })
      setFilterPreset('original')
      setStrokes([])
      setUndoStack([])
      setRedoStack([])
      committedRef.current = {
        ...committedRef.current,
        ops: [],
        docOps: [],
        adjust: { ...NEUTRAL },
        filterPreset: 'original',
        filterStrength: 100,
        strokes: [],
      }
      pushHistory('重置')
      return '已回到打开时的状态'
    },
  }

  const context: RibbonContext = {
    hasImage: Boolean(source),
    adjust: () => setSideTab('adjust'),
    showFilters: () => setSideTab('filters'),
    showMark: () => setSideTab('mark'),
    showImagePanel: () => setSideTab('image'),
    newCanvas: () => setDialog('newCanvas'),
    properties: () => setDialog('properties'),
    generateImage: () => setDialog('generate'),

    layer: (action) => {
      switch (action) {
        case 'new':
          return addLayer()
        case 'duplicate':
          return duplicateLayer()
        case 'delete':
          return deleteLayer()
        case 'up':
        case 'down':
          return activeLayerId
            ? commitLayers(
                moveNode(bakeActiveLayer(), activeLayerId, action),
                activeLayerId,
                action === 'up' ? '上移图层' : '下移图层',
              )
            : undefined
        case 'group':
          return addGroup()
        case 'ungroup':
          return activeLayerId
            ? commitLayers(
                moveOutOfGroup(bakeActiveLayer(), activeLayerId),
                activeLayerId,
                '移出组',
              )
            : undefined
        case 'mergeDown':
          return mergeDown()
        case 'mergeVisible':
          return mergeVisible()
        case 'flatten':
          return flattenImage()
        case 'maskToggle':
          return toggleMask()
      }
    },
    batch: () => setDialog('batch'),
    showShortcuts: () => setDialog('shortcuts'),
    signature: () => setDialog('signature'),
    toggleAi: () => setAiOpen((open) => !open),
    aiPreset: (kind) => () => {
      const prompts: Record<typeof kind, string> = {
        美化: '把这张图调得更好看一些：先自动增强，再适度提高对比度和饱和度。',
        风格: '给我一个风格建议并直接应用：比如黑白、复古或清新，说明你选的是哪一种。',
        压缩: '把这张图压缩到 500 KB 以内，长边不超过 1920，用 WebP 导出。',
      }
      setAiOpen(true)
      setAiPreset(prompts[kind])
    },
    undoStroke,
    clearStrokes,
    hasStrokes: strokes.length > 0,
    resetFilter,
    hasFilter: filterPreset !== 'original',
    autoEnhance: runAutoEnhance,
    resetAdjust,
    compare: (on: boolean) => setComparing(on),
    hasAdjust: !isNeutral(adjust),
    open: () => void openFile(),
    exportAs: () => void exportAs(),
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    crop: startCrop,
    rotate,
    flip,
    imageSize: () => {
      setSideTab('mark')
      openMarkSection('size')
    },
    actualSize: () => setZoom(1),
    fit,
    zoomIn: () => setZoom((current) => zoomStep(current, 1)),
    zoomOut: () => setZoom((current) => zoomStep(current, -1)),
  }
  // the agent's run_command reads the same context the ribbon renders from
  ribbonCtxRef.current = context

  /**
   * The overlay layer takes the pointer while the 操作 panel is open (drawing)
   * or a crop frame is up. Tying it to a ribbon tab name meant opening the panel
   * from anywhere else left the picture undrawable.
   */
  const markLayerActive =
    Boolean(source) &&
    (sideTab === 'mark' || cropRect !== null || picking || regionTool || regionRequest !== null)
  const groups = ribbonGroups(tab, context)

  return (
    <div
      className="app image-app"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => void onDrop(event)}
    >
      <div className="ribbon">
        <div className="ribbon-tabs">
          <FileTabMenu
            items={[
              { label: '打开…', shortcut: 'Ctrl+O', run: () => void openFile() },
              { label: '导出…', shortcut: 'Ctrl+E', disabled: !source, run: () => void exportAs() },
              { label: '批量处理…', run: () => setDialog('batch') },
              {
                label: '打印',
                shortcut: 'Ctrl+P',
                disabled: !source,
                separatorBefore: true,
                run: () => void window.imageApi.print(),
              },
            ]}
          />
          <button
            type="button"
            className="qa-btn"
            data-tip="打印"
            aria-label="打印"
            disabled={!source}
            onClick={() => void window.imageApi.print()}
          >
            <Icon name="print" size={16} />
          </button>
          <button
            type="button"
            className="qa-btn"
            data-tip="撤销"
            aria-label="撤销"
            disabled={undoStack.length === 0}
            onClick={undo}
          >
            <Icon name="undo" size={16} />
          </button>
          <button
            type="button"
            className="qa-btn"
            data-tip="重做"
            aria-label="重做"
            disabled={redoStack.length === 0}
            onClick={redo}
          >
            <Icon name="redo" size={16} />
          </button>
          <label className={`autosave-toggle${autoSave ? ' on' : ''}`} data-tip="自动保存">
            <span className="autosave-knob" />
            <span className="autosave-text">自动保存</span>
            <input
              type="checkbox"
              checked={autoSave}
              onChange={(event) => setAutoSave(event.target.checked)}
            />
          </label>
          <button
            type="button"
            className="qa-btn"
            data-tip="导出…"
            aria-label="导出"
            disabled={!source}
            onClick={() => void exportAs()}
          >
            <Icon name="saveDown" size={16} />
          </button>
          <div className="ribbon-tabs-spacer" />
          <button
            type="button"
            className={`qa-btn${aiOpen ? ' active' : ''}`}
            data-tip="EasyOffice AI"
            aria-label="EasyOffice AI"
            aria-pressed={aiOpen}
            onClick={() => setAiOpen((open) => !open)}
          >
            <Icon name="ai" size={16} />
          </button>
          {TABS.map((name) => (
            <button
              key={name}
              type="button"
              className={`ribbon-tab${tab === name ? ' on' : ''}`}
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </div>

        <div className="ribbon-body">
          {groups.map((group) => (
            <div key={group.label} className="ribbon-group">
              <div className="ribbon-group-items">
                {group.items.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className={`rb-big${item.ai ? ' ai-entry' : ''}`}
                    disabled={item.disabled}
                    data-tip={item.tip ?? item.label}
                    onClick={item.run}
                  >
                    {item.ai ? (
                      <span className="rb-big-icon">
                        <span className="ai-feature-icon" aria-hidden="true">
                          <Icon name={item.icon} size={22} />
                        </span>
                      </span>
                    ) : (
                      <Icon name={item.icon} />
                    )}
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
              <div className="ribbon-group-label">{group.label}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="image-main">
        {aiOpen && (
          <div className="ai-dock">
            <ImageAiPanel
              onClose={() => setAiOpen(false)}
              host={aiHost}
              preset={aiPreset}
              onPresetConsumed={() => setAiPreset(null)}
              filePath={file?.path ?? null}
              onGenerateImage={() => setDialog('generate')}
            />
          </div>
        )}
        <div
          className="image-stage"
          ref={stageRef}
          onWheel={onWheel}
          onDoubleClick={() =>
            setZoom((current) =>
              Math.abs(current - 1) < 0.01 ? fitScale(docSize, measureStage(), 48) : 1,
            )
          }
        >
          {source ? (
            <div
              className="image-paper"
              style={{ width: docSize.width * zoom, height: docSize.height * zoom }}
            >
              <div className="image-canvas-stack">
                <canvas
                  ref={canvasRef}
                  className="image-canvas"
                  tabIndex={0}
                  style={{ width: '100%', height: '100%' }}
                />
                {/* mounted only once there is a rendered picture: a 0×0 layer
                    would swallow no clicks at all, which looked like "取色点了没反应" */}
                {markLayerActive && processed && (
                  <canvas
                    ref={markLayerRef}
                    className={`image-mark-layer${picking ? ' picking' : ''}`}
                    width={processed.width}
                    height={processed.height}
                    aria-label="标记绘制层"
                    onPointerDown={onMarkDown}
                    onPointerMove={onMarkMove}
                    onPointerUp={onMarkUp}
                    onPointerCancel={onMarkUp}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="image-empty">
              <Icon name="open" size={40} />
              <strong>打开一张图片开始</strong>
              <span>拖入图片，或点"打开…"（Ctrl+O）</span>
              <button type="button" className="image-empty-btn" onClick={() => void openFile()}>
                打开图片
              </button>
            </div>
          )}
        </div>

        <aside className="image-side">
          <div className="image-side-tabs">
            {(['layers', 'adjust', 'filters', 'mark', 'image', 'history'] as const).map((page) => (
              <button
                key={page}
                type="button"
                className={`image-side-tab${sideTab === page ? ' on' : ''}`}
                onClick={() => setSideTab(page)}
              >
                {page === 'layers'
                  ? '图层'
                  : page === 'history'
                    ? '历史'
                    : page === 'adjust'
                      ? '调整'
                      : page === 'filters'
                        ? '滤镜'
                        : page === 'mark'
                          ? '操作'
                          : page === 'image'
                            ? '图像'
                            : '信息'}
              </button>
            ))}
          </div>
          {sideTab === 'layers' && (
            <LayersPanel
              layers={layers}
              activeId={activeLayerId}
              activeSource={source}
              onSelect={switchLayer}
              onPatch={patchLayer}
              onAdd={addLayer}
              onAddGroup={addGroup}
              onDuplicate={duplicateLayer}
              onDelete={deleteLayer}
              onMergeDown={mergeDown}
              onFlatten={flattenImage}
              onUp={() =>
                activeLayerId && setLayers((current) => moveNode(current, activeLayerId, 'up'))
              }
              onDown={() =>
                activeLayerId && setLayers((current) => moveNode(current, activeLayerId, 'down'))
              }
              onMoveIntoGroup={(id) => {
                const group = layers.find((node) => node.kind === 'group')
                if (!group) {
                  setStatus('先新建一个图层组')
                  return
                }
                setLayers((current) => moveIntoGroup(current, id, group.id))
              }}
              onMoveOutOfGroup={(id) => setLayers((current) => moveOutOfGroup(current, id))}
              onRegionGenerate={startRegionTool}
              onToggleCollapsed={(id) =>
                setLayers((current) =>
                  updateNode(
                    current,
                    id,
                    (findNode(current, id)?.kind === 'group'
                      ? { collapsed: !(findNode(current, id) as { collapsed: boolean }).collapsed }
                      : {}) as never,
                  ),
                )
              }
              onRename={(id, name) => patchLayer(id, { name })}
            />
          )}
          {sideTab === 'adjust' && (
            <AdjustPanel
              params={adjust}
              onChange={changeAdjust}
              onCommit={commitAdjust}
              onReset={resetAdjust}
              onAutoEnhance={runAutoEnhance}
            />
          )}
          {sideTab === 'image' && (
            <ImagePanel
              size={docSize}
              onCanvas={(next) => {
                applyOp({ kind: 'canvas', ...next })
              }}
              onStraighten={(degrees, fill) => {
                applyOp({ kind: 'straighten', degrees, fill })
              }}
            />
          )}
          {sideTab === 'mark' && (
            <MarkPanel
              openSection={markSection}
              onOpenSection={openMarkSection}
              tool={markTool}
              shape={markShape}
              paint={markPaint}
              onShape={(next) => {
                clearRegionSelection()
                setMarkShape(next)
                setMarkTool('paint')
              }}
              onPaint={choosePaint}
              color={markColor}
              size={markSize}
              opacity={markOpacity}
              text={markText}
              strokes={strokes}
              sticker={markSticker}
              onSticker={setMarkSticker}
              onTool={(tool) => {
                clearRegionSelection()
                setMarkTool(tool)
              }}
              onColor={setMarkColor}
              onSize={setMarkSize}
              onOpacity={setMarkOpacity}
              onText={setMarkText}
              textStyle={textStyle}
              onTextStyle={(next) => setTextStyle((current) => ({ ...current, ...next }))}
              stickerStyle={stickerStyle}
              onStickerStyle={(next) => setStickerStyle((current) => ({ ...current, ...next }))}
              onClear={clearStrokes}
              onUndoStroke={undoStroke}
              crop={cropRect}
              docSize={docSize}
              cropRatio={cropRatio}
              onCropStart={startCrop}
              onCropApply={applyCrop}
              onCropCancel={cancelCrop}
              onCropRatio={pickCropRatio}
              onCropSelectAll={() =>
                setCropRect({ x: 0, y: 0, width: docSize.width, height: docSize.height })
              }
              imageSize={{
                size: docSize,
                initialFormat: formatFromFileName(file?.name, exportChoice.format),
                onPreview: previewImageSize,
                onCommit: commitImageSize,
                onRotate: rotateImageSize,
                onFormat: chooseImageSizeFormat,
              }}
              cutout={{
                onCutoutColor: cutoutByColor,
                onPick: () => {
                  clearRegionSelection()
                  setPicking(true)
                },
                pickedColor,
                picking,
                models: MODELS,
                modelId,
                modelStates,
                modelProgress,
                aiBusy,
                aiElapsed,
                onAiCancel: cancelAiCutout,
                onModelPick: setModelId,
                onModelDownload: () => void downloadModel(),
                onModelDelete: () => void deleteModel(),
                onAiCutout: () => void aiCutout(),
              }}
              mask={{
                hasMask:
                  activeLayerId !== null &&
                  findNode(layers, activeLayerId)?.kind === 'raster' &&
                  Boolean((findNode(layers, activeLayerId) as RasterLayer).mask),
                onRemove: removeMask,
              }}
            />
          )}
          {sideTab === 'filters' && (
            <FilterPanel
              thumbnail={thumbnail}
              preset={filterPreset}
              strength={filterStrength}
              onPreset={chooseFilter}
              onStrength={changeFilterStrength}
              onCommit={commitFilter}
              onReset={resetFilter}
            />
          )}
          {sideTab === 'history' && (
            <ol className="image-history">
              {history.map((row) => (
                <li key={row.id}>
                  <span>{row.label}</span>
                  <em>{row.at}</em>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>

      <div className="image-status">
        <span>{file ? file.name : '就绪'}</span>
        {source && (
          <span>
            {docSize.width} × {docSize.height} · {file ? formatBytes(file.size) : ''}
          </span>
        )}
        {displayScale < 1 && (
          <span className="image-status-proxy">预览 {Math.round(displayScale * 100)}%</span>
        )}
        {/* the transient message: download failures, AI errors, "模型已就绪". It
            used to be stored and never rendered, so a failed action looked like a
            no-op — which is exactly how the first AI run was misread. */}
        {status && <span className="image-status-message">{status}</span>}
        <span className="image-status-right">
          <button type="button" className="image-zoom-btn" onClick={fit} disabled={!source}>
            适应窗口
          </button>
          <button
            type="button"
            className="image-zoom-btn"
            onClick={() => setZoom(1)}
            disabled={!source}
          >
            100%
          </button>
          <input
            className="image-zoom-input"
            aria-label="缩放百分比"
            value={zoomPercent(zoom)}
            disabled={!source}
            onChange={(event) => {
              const value = Number(event.target.value.replace('%', ''))
              if (Number.isFinite(value) && value > 0) setZoom(clampZoom(value / 100))
            }}
          />
        </span>
      </div>

      {dialog === 'batch' && <BatchDialog onClose={() => setDialog(null)} />}

      {dialog === 'shortcuts' && <ShortcutsDialog onClose={() => setDialog(null)} />}

      {dialog === 'signature' && (
        <SignatureDialog
          onClose={() => setDialog(null)}
          onInsert={(strokes, box) => {
            // a signature is brush strokes: vector, undoable, re-placeable
            const placed = placeSignature(
              strokes,
              box,
              { x: docSize.width * 0.5, y: docSize.height * 0.82 },
              docSize.width * 0.32,
            )
            if (placed.length === 0) return
            commit({ strokes: [...committedRef.current.strokes, ...placed] }, '添加签名')
          }}
        />
      )}

      {dialog === 'export' && exportCanvas && (
        <ExportDialog
          canvas={exportCanvas}
          size={{ width: exportCanvas.width, height: exportCanvas.height }}
          initial={exportChoice}
          onCancel={() => setDialog(null)}
          onExport={(choice, blob) => void saveExport(choice, blob)}
        />
      )}

      {dialog === 'properties' && (
        <PropertiesDialog
          name={file?.name ?? null}
          size={file?.size ?? null}
          originalSize={sourceSize}
          docSize={docSize}
          exif={exif}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === 'newCanvas' && (
        <NewCanvasDialog
          onCancel={() => setDialog(null)}
          onApply={(size, dpi, background) => {
            setDialog(null)
            createCanvasDoc(size, dpi, background)
          }}
        />
      )}

      {dialog === 'generate' && (
        <GenerateDialog
          onClose={() => setDialog(null)}
          onGenerated={(image) => {
            setDialog(null)
            void load({ path: '', name: image.name, dataUrl: image.dataUrl, size: image.size })
          }}
        />
      )}

      {regionRequest && (
        <RegionGenerateDialog
          rect={regionRequest.rect}
          mattingReady={Boolean(modelStates[modelId]?.downloaded)}
          mattingModelId={modelId}
          onClose={() => {
            regionDragRef.current = null
            setRegionRequest(null)
            setRegionRect(null)
            setRegionTool(false)
            setStatus('已取消拉框生图')
          }}
          onGenerated={applyRegionGeneration}
        />
      )}
    </div>
  )
}
